use super::{ChannelHistoryPage, PostChange, WindowSource};
use rusqlite::{OptionalExtension, Transaction, params};
use std::collections::HashSet;

pub(super) const CHANNEL_CUTOFF: &str =
    "SELECT cutoff FROM history_access WHERE channel_id=?1 AND thread_id=''";

/// The server's history limit uses creation time. A fresh signed page containing
/// an older visible post proves access from that time onward, including ties.
fn update_scope(
    tx: &Transaction<'_>,
    channel: &str,
    thread: &str,
    observation: i64,
    denied: i64,
    oldest_visible: Option<i64>,
) -> rusqlite::Result<bool> {
    let saved: Option<(i64, i64)> = tx
        .prepare_cached(
            "SELECT cutoff,observation FROM history_access WHERE channel_id=?1 AND thread_id=?2",
        )?
        .query_row(params![channel, thread], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?;
    let (old, stamp) = saved.unwrap_or_default();
    if stamp > observation {
        return Ok(false);
    }
    let accessible_bound = oldest_visible.map_or(old, |time| old.min(time.saturating_sub(1)));
    let cutoff = denied.max(accessible_bound);
    if cutoff != old || denied > 0 {
        tx.prepare_cached(
            "INSERT INTO history_access(channel_id,thread_id,cutoff,observation) VALUES(?1,?2,?3,?4)
             ON CONFLICT(channel_id,thread_id) DO UPDATE SET cutoff=excluded.cutoff,observation=excluded.observation",
        )?.execute(params![channel, thread, cutoff, observation])?;
    }
    Ok(true)
}

pub(super) fn observe(
    tx: &Transaction<'_>,
    page: &ChannelHistoryPage,
    observation: i64,
) -> rusqlite::Result<bool> {
    let thread = match &page.source {
        WindowSource::Thread { root_id } => Some(root_id.as_str()),
        _ => None,
    };
    let ids: HashSet<_> = page.order.iter().collect();
    let oldest_visible = page
        .changes
        .iter()
        .filter_map(|change| match change {
            PostChange::Save(post) if thread.is_some() || ids.contains(&post.id) => {
                Some(post.create_at)
            }
            _ => None,
        })
        .min();
    let denied = page.first_inaccessible_post_time.unwrap_or(0);
    if let Some(root) = thread {
        // Check both scopes before touching either. A denied thread does not restrict its channel.
        let latest: Option<i64> = tx.prepare_cached(
            "SELECT max(observation) FROM history_access WHERE channel_id=?1 AND thread_id IN ('',?2)"
        )?.query_row(params![page.channel_id, root], |r| r.get(0))?;
        if latest.is_some_and(|stamp| stamp > observation) {
            return Ok(false);
        }
        update_scope(
            tx,
            &page.channel_id,
            root,
            observation,
            denied,
            oldest_visible,
        )?;
        return update_scope(tx, &page.channel_id, "", observation, 0, oldest_visible);
    }
    update_scope(
        tx,
        &page.channel_id,
        "",
        observation,
        denied,
        oldest_visible,
    )
}

pub(super) fn visible(tx: &Transaction<'_>, id: &str) -> rusqlite::Result<bool> {
    tx.prepare_cached("SELECT EXISTS(SELECT 1 FROM history_visible_post WHERE id=?1)")?
        .query_row([id], |r| r.get(0))
}
