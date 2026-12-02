use super::{ChannelHistoryPage, PostChange, WindowSource};
use rusqlite::{OptionalExtension, Transaction, params};
use std::collections::HashMap;

pub(super) const CHANNEL_CUTOFF: &str =
    "SELECT cutoff FROM history_access WHERE channel_id=?1 AND thread_id=''";

pub(super) const NEWER_CHANNEL_PROOF: &str = "SELECT EXISTS(SELECT 1 FROM signed_post_access WHERE channel_id=?1 AND observation>?2 AND created<=?3)";

#[derive(Default)]
struct Evidence {
    denied: i64,
    oldest: Option<i64>,
}

impl Evidence {
    fn confirm(&mut self, time: i64) {
        self.oldest = Some(self.oldest.map_or(time, |old| old.min(time)));
    }
}

fn hide_bodies(
    tx: &Transaction<'_>,
    channel: &str,
    thread: &str,
    cutoff: i64,
    observation: i64,
) -> rusqlite::Result<()> {
    tx.prepare_cached(
        "INSERT INTO history_hidden_body(post_id,channel_id,observation,min_version)
         SELECT p.id,p.channel_id,?4,p.update_at FROM history_post p WHERE p.channel_id=?1
           AND ((?2='' AND p.create_at<=?3) OR (p.id=?2 AND p.create_at<=?3)
               OR (p.root_id=?2 AND (p.create_at<=?3 OR NOT EXISTS(
                   SELECT 1 FROM history_post root WHERE root.id=?2 AND root.create_at>?3))))
         ON CONFLICT(post_id) DO UPDATE SET observation=max(observation,excluded.observation),
              min_version=max(min_version,excluded.min_version)",
    )?
    .execute(params![channel, thread, cutoff, observation])?;
    Ok(())
}

// Read every applicable scope before updating any. A superseded response must
// leave the transaction unchanged even if it also names unaffected threads.
fn apply(
    tx: &Transaction<'_>,
    channel: &str,
    observation: i64,
    scopes: &HashMap<&str, Evidence>,
    stores_post_versions: bool,
) -> rusqlite::Result<bool> {
    let mut read = tx.prepare_cached(
        "SELECT cutoff,observation FROM history_access WHERE channel_id=?1 AND thread_id=?2",
    )?;
    let mut writes = Vec::new();
    for (&thread, evidence) in scopes {
        if !thread.is_empty() && tx.prepare_cached(
            "SELECT EXISTS(SELECT 1 FROM history_hidden_body WHERE post_id=?1 AND observation>?2)"
        )?.query_row(params![thread,observation], |row| row.get::<_,bool>(0))? {
            return Ok(false);
        }
        if evidence.denied > 0 {
            let query = if thread.is_empty() {
                NEWER_CHANNEL_PROOF
            } else {
                "SELECT EXISTS(SELECT 1 FROM signed_post_access
                  WHERE channel_id=?1 AND observation>?2 AND created<=?3 AND post_id=?4)"
            };
            let mut proof = tx.prepare_cached(query)?;
            let newer: bool = if thread.is_empty() {
                proof.query_row(params![channel, observation, evidence.denied], |r| r.get(0))?
            } else {
                proof.query_row(
                    params![channel, observation, evidence.denied, thread],
                    |r| r.get(0),
                )?
            };
            if newer {
                return Ok(false);
            }
        }
        let saved: Option<(i64, i64)> = read
            .query_row(params![channel, thread], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()?;
        let (old, stamp) = saved.unwrap_or_default();
        if stamp > observation {
            return Ok(false);
        }
        // Only the writer of a full post version may make retained text visible offline.
        let accessible = evidence
            .oldest
            .filter(|_| stores_post_versions)
            .map_or(old, |time| old.min(time.saturating_sub(1)));
        let cutoff = evidence.denied.max(accessible);
        if cutoff != old || evidence.denied > 0 {
            writes.push((thread, cutoff, evidence.denied, old, stamp));
        }
    }
    for (thread, cutoff, denied, old, stamp) in writes {
        if old > cutoff {
            // A point or event can add a retained row while a boundary is in force.
            // Keep those rows hidden when a full page reopens only one of them.
            hide_bodies(tx, channel, thread, old, stamp)?;
        }
        if denied > 0 {
            hide_bodies(tx, channel, thread, denied, observation)?;
        }
        tx.prepare_cached(
            "INSERT INTO history_access(channel_id,thread_id,cutoff,observation) VALUES(?1,?2,?3,?4)
             ON CONFLICT(channel_id,thread_id) DO UPDATE SET cutoff=excluded.cutoff,observation=excluded.observation",
        )?.execute(params![channel, thread, cutoff, observation])?;
    }
    let mut record = tx.prepare_cached(
        "INSERT INTO signed_post_access(channel_id,post_id,created,observation) VALUES(?1,?2,?3,?4)
         ON CONFLICT(channel_id,post_id) DO UPDATE SET created=excluded.created,observation=excluded.observation
         WHERE excluded.observation>signed_post_access.observation"
    )?;
    for (&id, evidence) in scopes {
        if !id.is_empty()
            && let Some(created) = evidence.oldest
        {
            record.execute(params![channel, id, created, observation])?;
        }
    }
    Ok(true)
}

fn confirm_post<'a>(
    scopes: &mut HashMap<&'a str, Evidence>,
    id: &'a str,
    root: Option<&'a str>,
    time: i64,
) {
    scopes.entry("").or_default().confirm(time);
    scopes.entry(id).or_default().confirm(time);
    if let Some(root) = root {
        // A visible reply alone gives no proof of the root's creation time.
        scopes.entry(root).or_default();
    }
}

pub(super) fn observe(
    tx: &Transaction<'_>,
    page: &ChannelHistoryPage,
    observation: i64,
) -> rusqlite::Result<bool> {
    let mut scopes = HashMap::<&str, Evidence>::new();
    let boundary = page.first_inaccessible_post_time.unwrap_or(0);
    let known_root: String;
    match &page.source {
        WindowSource::Thread { root_id } => {
            scopes.entry(root_id).or_default().denied = boundary;
        }
        WindowSource::Focused {
            post_id,
            thread_cutoff,
        } if *thread_cutoff > 0 => {
            // A permalink may identify a reply. Resolve its root from the signed
            // page or the retained row, even when that row is currently hidden.
            let signed = page.changes.iter().find_map(|c| match c {
                PostChange::Save(p) if p.id == *post_id => p.root_id.as_deref(),
                _ => None,
            });
            known_root = match signed {
                Some(root) => root.to_owned(),
                None => tx.prepare_cached("SELECT coalesce(root_id,id) FROM history_post WHERE channel_id=?1 AND id=?2")?
                    .query_row(params![page.channel_id,post_id], |r| r.get(0)).optional()?.unwrap_or_else(|| post_id.clone()),
            };
            scopes.entry(&known_root).or_default().denied = *thread_cutoff;
            scopes.entry("").or_default().denied = boundary;
        }
        _ => scopes.entry("").or_default().denied = boundary,
    }
    scopes.entry("").or_default();
    // Mattermost filters the posts map, including roots omitted from the timeline order.
    for change in &page.changes {
        if let PostChange::Save(p) = change {
            confirm_post(&mut scopes, &p.id, p.root_id.as_deref(), p.create_at);
        }
    }
    apply(tx, &page.channel_id, observation, &scopes, true)
}

pub(super) fn confirm_bodies(
    tx: &Transaction<'_>,
    changes: &[PostChange],
    observation: i64,
) -> rusqlite::Result<()> {
    let mut show = tx.prepare_cached(
        "DELETE FROM history_hidden_body WHERE post_id=?1
        AND observation<?2 AND min_version<=?3 AND EXISTS(
            SELECT 1 FROM history_post WHERE id=?1 AND update_at=?3)",
    )?;
    for change in changes {
        if let PostChange::Save(post) = change {
            show.execute(params![post.id, observation, post.update_at])?;
        }
    }
    Ok(())
}

pub(super) fn observe_point(
    tx: &Transaction<'_>,
    channel: &str,
    id: &str,
    root: Option<&str>,
    created: i64,
    observation: i64,
) -> rusqlite::Result<bool> {
    let mut scopes = HashMap::new();
    confirm_post(&mut scopes, id, root, created);
    apply(tx, channel, observation, &scopes, false)
}

pub(super) fn visible(tx: &Transaction<'_>, id: &str) -> rusqlite::Result<bool> {
    tx.prepare_cached("SELECT EXISTS(SELECT 1 FROM history_visible_post WHERE id=?1)")?
        .query_row([id], |r| r.get(0))
}
