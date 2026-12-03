use super::{WindowEdge, WindowSlice};
use crate::history::{AccountHistory, HistoryError, StoredPost, posts::READ};
use crate::rest::is_mattermost_id;
use rusqlite::{OptionalExtension, Params, Transaction, params};

pub(in crate::history) const LATEST: &str = "SELECT m.post_id FROM history_window_post m CROSS JOIN history_visible_post p ON p.id=m.post_id WHERE m.window_id=?1 ORDER BY created DESC,tie DESC LIMIT ?2";
pub(in crate::history) const OLDER: &str = "SELECT m.post_id FROM history_window_post m CROSS JOIN history_visible_post p ON p.id=m.post_id WHERE m.window_id=?1 AND (created,tie)<(?2,?3) ORDER BY created DESC,tie DESC LIMIT ?4";
pub(in crate::history) const NEWER: &str = "SELECT m.post_id FROM history_window_post m CROSS JOIN history_visible_post p ON p.id=m.post_id WHERE m.window_id=?1 AND (created,tie)>(?2,?3) ORDER BY created,tie LIMIT ?4";
pub(in crate::history) const RECENT_ID: &str =
    "SELECT id FROM history_window WHERE channel_id=?1 AND collapsed=?2 AND recent=1";

pub(in crate::history) const FIRST_AMONG: &str = "SELECT m.post_id,m.window_id,m.created,m.tie
    FROM json_each(?1) c
    CROSS JOIN history_window_post m ON m.post_id=c.value AND m.collapsed=?2
    CROSS JOIN history_window w ON w.id=m.window_id AND w.channel_id=?3
    CROSS JOIN history_visible_post p ON p.id=m.post_id
    ORDER BY m.created,m.tie,m.post_id LIMIT 1";

/// Find at most one candidate per saved block before comparing disconnected blocks.
pub(in crate::history) const FIRST_UNREAD: &str = "SELECT m.post_id,m.window_id,m.created,m.tie
    FROM history_window w
    CROSS JOIN history_window_post m ON m.collapsed=w.collapsed AND m.post_id=(
        SELECT item.post_id FROM history_window_post item
        CROSS JOIN history_visible_post p ON p.id=item.post_id
        WHERE item.window_id=w.id AND item.created>?3 AND p.user_id<>?4
        ORDER BY item.created,item.tie LIMIT 1)
    WHERE w.channel_id=?1 AND w.collapsed=?2
    ORDER BY m.created,m.tie,m.post_id LIMIT 1";

type Anchor = (String, i64, i64, i64);

fn around(
    tx: &Transaction<'_>,
    (post_id, window, stamp, tie): Anchor,
    newer: u16,
    older: u16,
) -> rusqlite::Result<WindowSlice> {
    let mut top = ids(tx, NEWER, params![window, stamp, tie, u32::from(newer) + 1])?;
    let mut bottom = ids(tx, OLDER, params![window, stamp, tie, u32::from(older) + 1])?;
    let newer_edge = continuation(&mut top, newer);
    let older_edge = continuation(&mut bottom, older);
    top.reverse();
    top.push(post_id);
    top.extend(bottom);
    slice(tx, window, top, newer_edge, older_edge)
}

fn ids(tx: &Transaction<'_>, sql: &str, args: impl Params) -> rusqlite::Result<Vec<String>> {
    tx.prepare_cached(sql)?
        .query_map(args, |r| r.get(0))?
        .collect()
}

fn continuation(rows: &mut Vec<String>, limit: u16) -> Option<String> {
    if rows.len() > usize::from(limit) {
        rows.pop()
    } else {
        None
    }
}

fn slice(
    tx: &Transaction<'_>,
    window: i64,
    order: Vec<String>,
    newer: Option<String>,
    older: Option<String>,
) -> rusqlite::Result<WindowSlice> {
    let (newer_hint, older_hint, inaccessible): (Option<String>, Option<String>, i64) = tx
        .prepare_cached("SELECT w.newer,
                CASE WHEN a.cutoff>0 AND (
                    w.covered_from BETWEEN 1 AND a.cutoff
                    OR EXISTS(SELECT 1 FROM history_window_post m WHERE m.window_id=w.id AND m.created<=a.cutoff)
                    OR EXISTS(SELECT 1 FROM history_post p WHERE p.id=w.older AND p.create_at<=a.cutoff)
                ) THEN '' ELSE w.older END,
                coalesce(a.cutoff,0)
             FROM history_window w LEFT JOIN history_access a ON a.channel_id=w.channel_id AND a.thread_id='' WHERE w.id=?1")?
        .query_row([window], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
    let mut read = tx.prepare_cached(READ)?;
    let posts = order
        .into_iter()
        .map(|id| read.query_row([id], StoredPost::from_row))
        .collect::<rusqlite::Result<_>>()?;
    Ok(WindowSlice {
        posts,
        newer: WindowEdge::from(newer.or(newer_hint)),
        older: WindowEdge::from(older.or(older_hint)),
        first_inaccessible_post_time: inaccessible,
    })
}

impl AccountHistory {
    pub fn read_latest_window(
        &mut self,
        channel: &str,
        collapsed: bool,
        limit: u16,
    ) -> Result<Option<WindowSlice>, HistoryError> {
        if !is_mattermost_id(channel) || limit == 0 {
            return Err(HistoryError::InvalidPost);
        }
        self.read(|tx| {
            let window: Option<i64> = tx
                .prepare_cached(RECENT_ID)?
                .query_row(params![channel, collapsed], |r| r.get(0))
                .optional()?;
            let Some(window) = window else {
                return Ok(None);
            };
            let mut order = ids(tx, LATEST, params![window, u32::from(limit) + 1])?;
            let older = continuation(&mut order, limit);
            slice(tx, window, order, None, older).map(Some)
        })
    }

    pub fn read_window_around(
        &mut self,
        channel: &str,
        collapsed: bool,
        post_id: &str,
        newer: u16,
        older: u16,
    ) -> Result<Option<WindowSlice>, HistoryError> {
        if !is_mattermost_id(channel) || !is_mattermost_id(post_id) {
            return Err(HistoryError::InvalidPost);
        }
        self.read(|tx| {
            let anchor: Option<Anchor> = tx.prepare_cached(
                "SELECT m.post_id,m.window_id,m.created,m.tie FROM history_window_post m JOIN history_window w ON w.id=m.window_id JOIN history_visible_post p ON p.id=m.post_id WHERE m.post_id=?1 AND m.collapsed=?2 AND w.channel_id=?3")?
                .query_row(params![post_id,collapsed,channel], |r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).optional()?;
            anchor.map(|row| around(tx,row,newer,older)).transpose()
        })
    }

    pub fn read_unread_window(
        &mut self,
        channel: &str,
        collapsed: bool,
        last_viewed_at: i64,
        newer: u16,
        older: u16,
    ) -> Result<Option<WindowSlice>, HistoryError> {
        if !is_mattermost_id(channel) || last_viewed_at < 0 {
            return Err(HistoryError::InvalidPost);
        }
        let owner = self.owner.account.user_id().to_owned();
        self.read(|tx| {
            let anchor: Option<Anchor> = tx
                .prepare_cached(FIRST_UNREAD)?
                .query_row(params![channel, collapsed, last_viewed_at, owner], |r| {
                    Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
                })
                .optional()?;
            let Some(anchor) = anchor else {
                return Ok(None);
            };
            around(tx, anchor, newer, older).map(Some)
        })
    }

    pub fn read_window_around_first(
        &mut self,
        channel: &str,
        collapsed: bool,
        candidates: &[String],
        newer: u16,
        older: u16,
    ) -> Result<Option<WindowSlice>, HistoryError> {
        if !is_mattermost_id(channel) || candidates.iter().any(|id| !is_mattermost_id(id)) {
            return Err(HistoryError::InvalidPost);
        }
        if candidates.is_empty() {
            return Ok(None);
        }
        let encoded = serde_json::to_string(candidates).map_err(|_| HistoryError::InvalidPost)?;
        self.read(|tx| {
            let anchor: Option<Anchor> = tx
                .prepare_cached(FIRST_AMONG)?
                .query_row(params![encoded, collapsed, channel], |r| {
                    Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
                })
                .optional()?;
            anchor.map(|row| around(tx, row, newer, older)).transpose()
        })
    }
}
