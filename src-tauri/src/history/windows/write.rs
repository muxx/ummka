use super::{ChannelHistoryPage, WindowSource, order, read::RECENT_ID};
use crate::history::{HistoryError, PageWrite};
use rusqlite::{OptionalExtension, Transaction, params};
use std::collections::{BTreeMap, BTreeSet, HashSet};

#[derive(Default)]
struct Bounds {
    newest: Option<String>,
    oldest: Option<String>,
    oldest_at: Option<i64>,
    newer: Option<String>,
    older: Option<String>,
    covered_from: i64,
    recent: bool,
    mode: bool,
    older_pending: i64,
}

const BOUNDS: &str = "SELECT
    (SELECT post_id FROM history_window_post WHERE window_id=w.id ORDER BY created DESC,tie DESC LIMIT 1),
    (SELECT post_id FROM history_window_post WHERE window_id=w.id ORDER BY created,tie LIMIT 1),
    newer,older,covered_from,recent,collapsed,older_pending,
    (SELECT min(created) FROM history_window_post WHERE window_id=w.id) FROM history_window w WHERE id=?1";

fn bounds(tx: &Transaction<'_>, window: i64) -> rusqlite::Result<Bounds> {
    tx.prepare_cached(BOUNDS)?.query_row([window], |r| {
        Ok(Bounds {
            newest: r.get(0)?,
            oldest: r.get(1)?,
            newer: r.get(2)?,
            older: r.get(3)?,
            covered_from: r.get(4)?,
            recent: r.get(5)?,
            mode: r.get(6)?,
            older_pending: r.get(7)?,
            oldest_at: r.get(8)?,
        })
    })
}

fn visible_member(
    tx: &Transaction<'_>,
    page: &ChannelHistoryPage,
    id: &str,
) -> rusqlite::Result<Option<i64>> {
    tx.prepare_cached("SELECT m.window_id FROM history_window_post m JOIN history_window w ON w.id=m.window_id WHERE m.post_id=?1 AND m.collapsed=?2 AND w.channel_id=?3")?
        .query_row(params![id,page.collapsed_threads,page.channel_id],|r|r.get(0)).optional()
}

fn recent_id(tx: &Transaction<'_>, page: &ChannelHistoryPage) -> rusqlite::Result<Option<i64>> {
    tx.prepare_cached(RECENT_ID)?
        .query_row(params![page.channel_id, page.collapsed_threads], |r| {
            r.get(0)
        })
        .optional()
}

fn create(tx: &Transaction<'_>, page: &ChannelHistoryPage) -> rusqlite::Result<i64> {
    tx.prepare_cached(
        "INSERT INTO history_window(channel_id,collapsed) VALUES(?1,?2) RETURNING id",
    )?
    .query_row(params![page.channel_id, page.collapsed_threads], |r| {
        r.get(0)
    })
}

/// Keep an unresolved cursor with its direction and originating visible post.
fn track_hint(
    tx: &Transaction<'_>,
    window: i64,
    mode: bool,
    anchor: &str,
    older: bool,
    hint: Option<&str>,
) -> rusqlite::Result<()> {
    let Some(id) = hint else { return Ok(()) };
    if id.is_empty() || order::member(tx, id, mode)? == Some(window) {
        tx.prepare_cached(
            "DELETE FROM history_window_neighbor WHERE window_id=?1 AND anchor_id=?2 AND older=?3",
        )?
        .execute(params![window, anchor, older])?;
    } else {
        tx.prepare_cached("INSERT INTO history_window_neighbor(window_id,anchor_id,older,post_id) VALUES(?1,?2,?3,?4)
            ON CONFLICT(window_id,anchor_id,older) DO UPDATE SET post_id=excluded.post_id")?
            .execute(params![window,anchor,older,id])?;
    }
    Ok(())
}

// Signed tail observations share the ordering assigned before HTTP dispatch.
fn accept_recent(
    tx: &Transaction<'_>,
    page: &ChannelHistoryPage,
    observation: i64,
) -> rusqlite::Result<bool> {
    Ok(tx.prepare_cached(
        "INSERT INTO history_recent_observation(channel_id,collapsed,observation) VALUES(?1,?2,?3)
         ON CONFLICT(channel_id,collapsed) DO UPDATE SET observation=excluded.observation
         WHERE excluded.observation>=history_recent_observation.observation",
    )?.execute(params![page.channel_id,page.collapsed_threads,observation])? != 0)
}

fn demote_other_windows(
    tx: &Transaction<'_>,
    page: &ChannelHistoryPage,
    window: i64,
) -> rusqlite::Result<()> {
    tx.prepare_cached("UPDATE history_window SET recent=0,newer=nullif(newer,'') WHERE channel_id=?1 AND collapsed=?2 AND recent=1 AND id<>?3")?
        .execute(params![page.channel_id,page.collapsed_threads,window])?;
    Ok(())
}

fn empty_page(
    tx: &Transaction<'_>,
    page: &ChannelHistoryPage,
    observation: i64,
) -> Result<PageWrite, HistoryError> {
    let cutoff = page.first_inaccessible_post_time;
    match &page.source {
        WindowSource::Focused { .. } | WindowSource::Unread if cutoff.unwrap_or(0) > 0 => {
            return Ok(PageWrite::Inaccessible {
                first_inaccessible_post_time: cutoff.unwrap_or(0),
            });
        }
        WindowSource::Latest => {
            // Empty latest pages supply a visibility bound, but no post that can
            // establish ownership of the tail. A populated signed interval still can.
            let window = match recent_id(tx, page)? {
                Some(id) if bounds(tx, id)?.newest.is_some() => return Ok(PageWrite::Applied),
                Some(id) => id,
                None => create(tx, page)?,
            };
            tx.prepare_cached(
                "UPDATE history_window SET recent=1,newer=?2,older=?3,older_pending=?4 WHERE id=?1",
            )?
            .execute(params![
                window,
                page.next_post_id,
                page.prev_post_id,
                page.older_end_unverified
            ])?;
        }
        WindowSource::Before { post_id } | WindowSource::After { post_id } => {
            if let Some(window) = visible_member(tx, page, post_id)? {
                let before = matches!(page.source, WindowSource::Before { .. });
                let readable_edge = if before {
                    "SELECT m.post_id FROM history_window_post m CROSS JOIN history_visible_post p ON p.id=m.post_id WHERE m.window_id=?1 ORDER BY m.created,m.tie LIMIT ?2"
                } else {
                    super::read::LATEST
                };
                let edge: Option<String> = tx
                    .prepare_cached(readable_edge)?
                    .query_row(params![window, 1], |r| r.get(0))
                    .optional()?;
                if edge.as_ref() != Some(post_id) {
                    return Ok(PageWrite::Applied);
                }
                if before {
                    track_hint(
                        tx,
                        window,
                        page.collapsed_threads,
                        post_id,
                        true,
                        page.prev_post_id.as_deref(),
                    )?;
                    tx.prepare_cached(
                        "UPDATE history_window SET older_pending=CASE
                            WHEN ?2='' AND ?3 AND older IS NOT '' THEN 1 ELSE older_pending END,
                            older=coalesce(?2,older) WHERE id=?1",
                    )?
                    .execute(params![
                        window,
                        page.prev_post_id,
                        page.older_end_unverified
                    ])?;
                } else {
                    if page.next_post_id.as_deref() == Some("") {
                        if !accept_recent(tx, page, observation)? {
                            return Ok(PageWrite::Applied);
                        }
                        demote_other_windows(tx, page, window)?;
                        tx.prepare_cached("UPDATE history_window SET recent=1 WHERE id=?1")?
                            .execute([window])?;
                    }
                    track_hint(
                        tx,
                        window,
                        page.collapsed_threads,
                        post_id,
                        false,
                        page.next_post_id.as_deref(),
                    )?;
                    tx.prepare_cached(
                        "UPDATE history_window SET newer=coalesce(?2,newer) WHERE id=?1",
                    )?
                    .execute(params![window, page.next_post_id])?;
                }
            }
        }
        _ => {}
    }
    Ok(PageWrite::Applied)
}

struct Overlap<'a> {
    windows: BTreeSet<i64>,
    ties: BTreeMap<i64, order::TieGroup<'a>>,
}

fn candidates<'a>(
    tx: &Transaction<'_>,
    page: &ChannelHistoryPage,
    visible: &[(&'a str, i64)],
    newer: Option<&'a str>,
    older: Option<&'a str>,
) -> rusqlite::Result<Overlap<'a>> {
    let mut windows = BTreeSet::new();
    let mut ties: BTreeMap<i64, order::TieGroup<'a>> = BTreeMap::new();
    let mut waiting=tx.prepare_cached("SELECT n.window_id,n.anchor_id,n.older,m.created
        FROM history_window_neighbor n JOIN history_window_post m ON m.post_id=n.anchor_id AND m.window_id=n.window_id
        JOIN history_window w ON w.id=n.window_id WHERE n.post_id=?1 AND w.channel_id=?2 AND w.collapsed=?3")?;
    for &(id, stamp) in visible {
        if let Some(window) = visible_member(tx, page, id)? {
            windows.insert(window);
        }
        let group = ties.entry(stamp).or_default();
        group.observed.push(id);
        let rows =
            waiting.query_map(params![id, page.channel_id, page.collapsed_threads], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, bool>(2)?,
                    r.get::<_, i64>(3)?,
                ))
            })?;
        for row in rows {
            let (window, anchor, target_is_older, anchor_stamp) = row?;
            if page.older_end_unverified
                && !target_is_older
                && visible.last().is_some_and(|row| anchor_stamp < row.1)
            {
                continue;
            }
            windows.insert(window);
            if anchor_stamp == stamp {
                let edge = if target_is_older {
                    (anchor, id.to_owned())
                } else {
                    (id.to_owned(), anchor)
                };
                group.resolved.push(edge);
            }
        }
    }
    // A shared missing ID establishes no connection until it actually appears in order.
    for (hint, is_older) in [(newer, false), (older, true)] {
        if let Some(id) = hint.filter(|id| !id.is_empty())
            && let Some(window) = visible_member(tx, page, id)?
        {
            windows.insert(window);
            let stamp: i64 = tx
                .prepare_cached(
                    "SELECT created FROM history_window_post WHERE post_id=?1 AND collapsed=?2",
                )?
                .query_row(params![id, page.collapsed_threads], |r| r.get(0))?;
            let group = ties.entry(stamp).or_default();
            if is_older {
                group.observed.push(id);
            } else {
                group.observed.insert(0, id);
            }
        }
    }
    ties.retain(|_, group| group.observed.len() > 1 || !group.resolved.is_empty());
    for (&stamp, group) in &mut ties {
        for &window in &windows {
            group
                .previous
                .push(order::capture_previous(tx, window, stamp)?);
        }
    }
    Ok(Overlap { windows, ties })
}

fn unite(
    tx: &Transaction<'_>,
    page: &ChannelHistoryPage,
    matches: &BTreeSet<i64>,
) -> rusqlite::Result<i64> {
    let Some(&first) = matches.first() else {
        return create(tx, page);
    };
    if matches.len() == 1 {
        return Ok(first);
    }
    let mut winner = first;
    let mut largest = 0;
    let mut size =
        tx.prepare_cached("SELECT count(*) FROM history_window_post WHERE window_id=?1")?;
    for &id in matches {
        let count: i64 = size.query_row([id], |r| r.get(0))?;
        if count > largest {
            largest = count;
            winner = id;
        }
    }
    // Extending one window never relabels its history; when two meet only move the smaller side.
    for &other in matches.iter().filter(|&&id| id != winner) {
        tx.prepare_cached("UPDATE history_window_post SET window_id=?1 WHERE window_id=?2")?
            .execute(params![winner, other])?;
        tx.prepare_cached("UPDATE history_window_neighbor SET window_id=?1 WHERE window_id=?2")?
            .execute(params![winner, other])?;
        tx.prepare_cached("DELETE FROM history_window WHERE id=?1")?
            .execute([other])?;
    }
    Ok(winner)
}

fn outside(
    tx: &Transaction<'_>,
    window: i64,
    mode: bool,
    hint: Option<String>,
) -> rusqlite::Result<Option<String>> {
    if let Some(id) = hint.as_deref().filter(|id| !id.is_empty())
        && order::member(tx, id, mode)? == Some(window)
    {
        return Ok(None);
    }
    Ok(hint)
}

/// A newly observed pair replaces both earlier hints pointing out from that pair.
fn clear_replaced_neighbors(
    tx: &Transaction<'_>,
    window: i64,
    visible: &[(&str, i64)],
    newer: Option<&str>,
    older: Option<&str>,
) -> rusqlite::Result<()> {
    let sequence = newer
        .filter(|id| !id.is_empty())
        .into_iter()
        .chain(visible.iter().map(|&(id, _)| id))
        .chain(older.filter(|id| !id.is_empty()));
    let mut clear = tx.prepare_cached(
        "DELETE FROM history_window_neighbor WHERE window_id=?1 AND anchor_id=?2 AND older=?3",
    )?;
    let mut previous = None;
    for id in sequence {
        if let Some(previous) = previous {
            clear.execute(params![window, previous, true])?;
            clear.execute(params![window, id, false])?;
        }
        previous = Some(id);
    }
    Ok(())
}

pub(in crate::history) fn record(
    tx: &Transaction<'_>,
    page: &ChannelHistoryPage,
    removed: &HashSet<String>,
    observation: i64,
    cursors_current: bool,
    retained_order: &mut Vec<String>,
) -> Result<PageWrite, HistoryError> {
    let status = if cursors_current {
        PageWrite::Applied
    } else {
        PageWrite::Superseded
    };
    if matches!(
        page.source,
        WindowSource::Since { .. } | WindowSource::Thread { .. }
    ) {
        return Ok(status);
    }
    // A superseded page still proves continuity between its readable members.
    // The visibility query runs after the accepted bodies have been committed.
    let sql = if cursors_current {
        "SELECT create_at FROM history_post WHERE id=?1"
    } else {
        "SELECT create_at FROM history_visible_post WHERE id=?1"
    };
    let mut stamp = tx.prepare_cached(sql)?;
    let mut visible = Vec::with_capacity(page.order.len());
    let mut clipped = HashSet::new();
    for id in &page.order {
        if removed.contains(id) {
            continue;
        }
        if let Some(created) = stamp.query_row([id], |r| r.get::<_, i64>(0)).optional()? {
            visible.push((id.as_str(), created));
            if !cursors_current {
                retained_order.push(id.clone());
            }
        } else if cursors_current {
            return Err(HistoryError::InvalidPost);
        } else {
            clipped.insert(id.as_str());
        }
    }
    if visible.is_empty() {
        return if page.order.is_empty() && cursors_current {
            empty_page(tx, page, observation)
        } else {
            Ok(status)
        };
    }
    if visible.windows(2).any(|pair| pair[0].1 < pair[1].1) {
        return Err(HistoryError::InvalidPost);
    }
    let tail = matches!(page.source, WindowSource::Latest)
        || (matches!(
            page.source,
            WindowSource::After { .. } | WindowSource::Focused { .. } | WindowSource::Unread
        ) && page.next_post_id.as_deref() == Some(""));
    let newer = if !cursors_current {
        tail.then_some("")
    } else {
        match &page.source {
            WindowSource::Before { post_id } => Some(post_id.as_str()),
            _ => page.next_post_id.as_deref(),
        }
    }
    .filter(|id| !removed.contains(*id));
    let older = if !cursors_current {
        None
    } else {
        match &page.source {
            WindowSource::After { post_id } => Some(post_id.as_str()),
            _ => page.prev_post_id.as_deref(),
        }
    }
    .filter(|id| !removed.contains(*id));
    let adjacent: Vec<_> = [newer, older]
        .into_iter()
        .flatten()
        .filter(|id| !id.is_empty())
        .collect();
    if adjacent
        .iter()
        .any(|id| visible.iter().any(|(post, _)| post == id))
        || (!adjacent.is_empty() && adjacent.len() == 2 && adjacent[0] == adjacent[1])
    {
        return Err(HistoryError::InvalidPost);
    }
    // A strict-time cursor can skip peers of the last returned post.
    // Keep the cursor for paging, but join saved windows only through an
    // observed overlap until this group has been checked.
    let adjacent_older = older.filter(|_| !page.older_end_unverified);
    let mut overlaps = candidates(tx, page, &visible, newer, adjacent_older)?;
    let latest = tail && accept_recent(tx, page, observation)?;
    if latest
        && let Some(id) = recent_id(tx, page)?
        && bounds(tx, id)?.newest.is_none()
    {
        overlaps.windows.insert(id);
    }
    let previous = overlaps
        .windows
        .iter()
        .map(|&id| bounds(tx, id))
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let window = unite(tx, page, &overlaps.windows)?;
    // A clipped page proves how far this interval reached, even when its
    // oldest body and position were never cached. Keep only the time bound.
    let clipped_from = page
        .changes
        .iter()
        .filter_map(|change| match change {
            crate::history::PostChange::Save(post)
                if clipped.contains(post.id.as_str())
                    && !post
                        .root_id
                        .as_ref()
                        .is_some_and(|root| removed.contains(root)) =>
            {
                Some(post.create_at)
            }
            _ => None,
        })
        .min();
    let covered_from = previous
        .iter()
        .map(|bounds| bounds.covered_from)
        .filter(|&time| time > 0)
        .chain(clipped_from)
        .fold(visible[visible.len() - 1].1, i64::min);
    let mut resolve =
        tx.prepare_cached("DELETE FROM history_window_neighbor WHERE window_id=?1 AND post_id=?2")?;
    let mut oldest_inserted = None;
    for &(id, stamp) in &visible {
        if order::add(tx, window, page.collapsed_threads, id, stamp)? {
            oldest_inserted = Some(stamp); // visible is newest first
        }
        resolve.execute(params![window, id])?;
    }
    for (&stamp, group) in &overlaps.ties {
        order::apply_tie_order(tx, window, stamp, group)?;
    }
    let first = visible[0].0;
    let last = visible[visible.len() - 1].0;
    clear_replaced_neighbors(tx, window, &visible, newer, older)?;
    track_hint(tx, window, page.collapsed_threads, first, false, newer)?;
    track_hint(
        tx,
        window,
        page.collapsed_threads,
        last,
        true,
        older.map(|id| if page.older_end_unverified { "" } else { id }),
    )?;
    let full = bounds(tx, window)?;
    let old_top = previous.iter().find(|b| b.newest == full.newest);
    let old_bottom = previous.iter().find(|b| b.oldest == full.oldest);
    let at_top = full.newest.as_deref() == visible.first().map(|item| item.0);
    let at_bottom = full.oldest.as_deref() == visible.last().map(|item| item.0);
    let newer = newer.filter(|hint| !hint.is_empty() || !tail || latest);
    let next = if at_top { newer } else { None }
        .map(str::to_owned)
        .or_else(|| old_top.and_then(|b| b.newer.clone()));
    // Ties can reorder in a replay. Retain the proof if the same window
    // still supplies the whole oldest timestamp group with no new members.
    let mut at_start = previous.iter().filter(|b| b.oldest_at == full.oldest_at);
    let unchanged_start = at_start
        .next()
        .is_some_and(|b| b.older.as_deref() == Some("") && b.older_pending == 0)
        && at_start.next().is_none()
        && oldest_inserted != full.oldest_at;
    let reaches_oldest_group = full.oldest_at == visible.last().map(|row| row.1);
    let observed_start = reaches_oldest_group && older == Some("") && !page.older_end_unverified;
    // A nonempty signed cursor points below the whole timestamp group,
    // including when a replay changes the last member's position.
    let reported_older = reaches_oldest_group && older.is_some_and(|id| !id.is_empty());
    let prev = if at_bottom || reported_older {
        older
    } else {
        None
    }
    .map(str::to_owned)
    .or_else(|| {
        if observed_start || unchanged_start {
            Some(String::new())
        } else {
            old_bottom.and_then(|b| b.older.clone())
        }
    });
    // Only legacy pages lack the original request size. A fresh signed
    // head can settle that distinction even when all its posts share a time.
    let older_pending = if prev.as_deref().is_some_and(|cursor| !cursor.is_empty()) {
        if reported_older {
            i64::from(page.older_end_unverified)
        } else {
            old_bottom.map_or(0, |b| b.older_pending)
        }
    } else if prev.is_none() || unchanged_start || observed_start {
        0
    } else if !(latest && cursors_current && matches!(page.source, WindowSource::Latest))
        && previous
            .iter()
            .any(|b| b.oldest_at == full.oldest_at && b.older_pending == 2)
    {
        2
    } else {
        1
    };
    if latest {
        demote_other_windows(tx, page, window)?;
    }
    let recent = latest || previous.iter().any(|b| b.recent);
    tx.prepare_cached(
        "UPDATE history_window SET recent=?2,newer=?3,older=?4,covered_from=?5,older_pending=?6 WHERE id=?1",
    )?
    .execute(params![
        window,
        recent,
        outside(tx, window, page.collapsed_threads, next)?,
        outside(tx, window, page.collapsed_threads, prev)?,
        covered_from,
        older_pending
    ])?;
    Ok(status)
}

pub(in crate::history) fn forget_posts(
    tx: &Transaction<'_>,
    channel: &str,
    removed: &HashSet<String>,
) -> rusqlite::Result<()> {
    let mut touched = BTreeSet::new();
    let mut memberships =
        tx.prepare_cached("SELECT window_id FROM history_window_post WHERE post_id=?1")?;
    for id in removed {
        for window in memberships.query_map([id], |r| r.get::<_, i64>(0))? {
            let window = window?;
            touched.insert(window);
            tx.prepare_cached(
                "DELETE FROM history_window_neighbor WHERE window_id=?1 AND anchor_id=?2",
            )?
            .execute(params![window, id])?;
        }
        tx.prepare_cached("UPDATE history_window SET newer=NULL WHERE channel_id=?1 AND newer=?2")?
            .execute(params![channel, id])?;
        tx.prepare_cached("UPDATE history_window SET older=NULL WHERE channel_id=?1 AND older=?2")?
            .execute(params![channel, id])?;
        tx.prepare_cached("DELETE FROM history_window_neighbor WHERE post_id=?1 AND EXISTS
            (SELECT 1 FROM history_window w WHERE w.id=history_window_neighbor.window_id AND w.channel_id=?2)")?
            .execute(params![id,channel])?;
        tx.prepare_cached("DELETE FROM history_window_post WHERE post_id=?1")?
            .execute([id])?;
    }
    for window in touched {
        let remaining = bounds(tx, window)?;
        if let (Some(first), Some(last)) = (remaining.newest, remaining.oldest) {
            track_hint(
                tx,
                window,
                remaining.mode,
                &first,
                false,
                remaining.newer.as_deref(),
            )?;
            track_hint(
                tx,
                window,
                remaining.mode,
                &last,
                true,
                remaining
                    .older
                    .as_deref()
                    .filter(|_| remaining.older_pending == 0),
            )?;
        } else {
            if remaining.recent {
                tx.prepare_cached("UPDATE history_window SET covered_from=0 WHERE id=?1")?
                    .execute([window])?;
            } else {
                tx.prepare_cached("DELETE FROM history_window WHERE id=?1")?
                    .execute([window])?;
            }
        }
    }
    Ok(())
}
