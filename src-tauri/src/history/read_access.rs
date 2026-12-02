use super::{ChannelHistoryPage, PostChange, WindowSource};
use rusqlite::{OptionalExtension, Transaction, params};
use std::collections::{HashMap, HashSet};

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

// Read every applicable scope before updating any. A superseded response must
// leave the transaction unchanged even if it also names unaffected threads.
fn apply(
    tx: &Transaction<'_>,
    channel: &str,
    observation: i64,
    scopes: &HashMap<&str, Evidence>,
) -> rusqlite::Result<bool> {
    let mut read = tx.prepare_cached(
        "SELECT cutoff,observation FROM history_access WHERE channel_id=?1 AND thread_id=?2",
    )?;
    let mut writes = Vec::new();
    for (&thread, evidence) in scopes {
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
        let accessible = evidence
            .oldest
            .map_or(old, |time| old.min(time.saturating_sub(1)));
        let cutoff = evidence.denied.max(accessible);
        if cutoff != old || evidence.denied > 0 {
            writes.push((thread, cutoff));
        }
    }
    for (thread, cutoff) in writes {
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
    let order: HashSet<_> = page.order.iter().collect();
    for change in &page.changes {
        if let PostChange::Save(p) = change
            && (order.contains(&p.id)
                || matches!(
                    page.source,
                    WindowSource::Thread { .. } | WindowSource::Focused { .. }
                ))
        {
            confirm_post(&mut scopes, &p.id, p.root_id.as_deref(), p.create_at);
        }
    }
    apply(tx, &page.channel_id, observation, &scopes)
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
    apply(tx, channel, observation, &scopes)
}

pub(super) fn visible(tx: &Transaction<'_>, id: &str) -> rusqlite::Result<bool> {
    tx.prepare_cached("SELECT EXISTS(SELECT 1 FROM history_visible_post WHERE id=?1)")?
        .query_row([id], |r| r.get(0))
}
