use super::Cursor;
use crate::{
    history::{AccountHistory, HistoryError, StoredPost, posts, read_access},
    rest::is_mattermost_id,
};
use rusqlite::{OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Query {
    team_id: String,
    channel_id: String,
    root_id: String,
    collapsed_threads: bool,
    position: Position,
    limit: u16,
}

#[derive(Debug, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Position {
    Latest,
    Around { post_id: String },
    Unread { last_viewed_at: i64 },
    Before { cursor: Cursor },
    After { cursor: Cursor },
}

#[derive(Serialize, Debug)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum Slice {
    Missing,
    Unavailable {
        reason: Denial,
    },
    Ready {
        root: Box<StoredPost>,
        replies: Vec<StoredPost>,
        up: Edge,
        down: Edge,
    },
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Denial {
    Team,
    Root,
    Reply,
}

#[derive(Serialize, Debug)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum Edge {
    End,
    Restricted,
    Local { cursor: Cursor },
    Remote { cursor: Cursor },
    Time { from_create_at: i64 },
}

struct Window {
    id: i64,
    lower: Cursor,
    upper: Cursor,
    observation: i64,
}

fn window(row: &rusqlite::Row<'_>) -> rusqlite::Result<Window> {
    Ok(Window {
        id: row.get(0)?,
        observation: row.get(5)?,
        lower: Cursor {
            create_at: row.get(1)?,
            id: row.get(2)?,
        },
        upper: Cursor {
            create_at: row.get(3)?,
            id: row.get(4)?,
        },
    })
}

const WINDOWS: &str = "SELECT w.id,lower_time,lower_id,upper_time,upper_id,observation FROM thread_window w WHERE channel_id=?1 AND root_id=?2 AND collapsed=?3";

const BY_MEMBER: &str = "w.id IN (SELECT window_id FROM thread_window_member WHERE post_id=?4)";
const LATEST: &str = "upper_time=9223372036854775807";
const UNREAD: &str = "(lower_time,lower_id)<=(?4,'~') AND (upper_time,upper_id)>=(?4,'~')";

fn select_window(condition: &str) -> String {
    format!("{WINDOWS} AND {condition} ORDER BY observation DESC LIMIT 1")
}

fn select_members(older: bool, inclusive: bool) -> String {
    let (op, order) = match (older, inclusive) {
        (true, _) => ("<", "DESC"),
        (false, true) => (">=", "ASC"),
        (false, false) => (">", "ASC"),
    };
    format!(
        "SELECT created,post_id FROM thread_window_member WHERE window_id=?1
        AND (created,post_id){op}(?2,?3) ORDER BY created {order},post_id {order} LIMIT ?4"
    )
}

fn edge(
    tx: &Transaction,
    channel: &str,
    root: &str,
    bound: Cursor,
    up: bool,
    observation: i64,
) -> rusqlite::Result<Edge> {
    if bound == Cursor::first() || bound == Cursor::last() {
        return Ok(Edge::End);
    }
    if bound.id == "~" {
        return Ok(Edge::Time {
            from_create_at: bound.create_at + i64::from(up),
        });
    }
    if posts::channel_post_revoked(tx, channel, &bound.id, Some(root))?
        || read_access::known_hidden(tx, &bound.id)?
        || read_access::document_cutoff(
            tx,
            channel,
            &bound.id,
            Some(root),
            bound.create_at,
            observation,
        )?
    {
        return Ok(Edge::Restricted);
    }
    Ok(Edge::Remote { cursor: bound })
}

impl Query {
    pub(crate) fn read(self, history: &mut AccountHistory) -> Result<Slice, HistoryError> {
        if !(1..=120).contains(&self.limit)
            || [&self.team_id, &self.channel_id, &self.root_id]
                .iter()
                .any(|id| !is_mattermost_id(id))
            || match &self.position {
                Position::Around { post_id } => !is_mattermost_id(post_id),
                Position::Before { cursor } | Position::After { cursor } => {
                    !is_mattermost_id(&cursor.id) || cursor.create_at <= 0
                }
                Position::Unread { last_viewed_at } => *last_viewed_at < 0,
                Position::Latest => false,
            }
        {
            return Err(HistoryError::InvalidPost);
        }
        history.read(|tx| self.snapshot(tx))
    }

    fn snapshot(&self, tx: &Transaction<'_>) -> rusqlite::Result<Slice> {
        let channel = &self.channel_id;
        let root = &self.root_id;
        let scope = params![channel, root, self.collapsed_threads];
        let team = &self.team_id;
        if tx
            .prepare_cached(
                "SELECT 1 FROM permalink_team_departure d WHERE team_id=?1
            AND NOT EXISTS(SELECT 1 FROM joined_team t WHERE t.team_id=d.team_id)",
            )?
            .exists([team])?
        {
            return Ok(Slice::Unavailable {
                reason: Denial::Team,
            });
        }
        let joined = tx.prepare_cached("SELECT 1 FROM joined_team t WHERE t.team_id=?1 AND (
            EXISTS(SELECT 1 FROM channel_team_observation o WHERE o.channel_id=?2 AND (o.team_id=?1 OR o.team_id IS NULL))
            OR EXISTS(SELECT 1 FROM sidebar_channel s WHERE s.team_id=?1 AND s.channel_id=?2 AND s.delete_at=0))
            AND NOT EXISTS(SELECT 1 FROM channel_team_observation o WHERE o.channel_id=?2 AND o.team_id<>?1)")?.exists(params![team,channel])?;
        if !joined {
            return Ok(Slice::Missing);
        }
        if posts::channel_post_revoked(tx, channel, root, None)?
            || read_access::known_hidden(tx, root)?
        {
            return Ok(Slice::Unavailable {
                reason: Denial::Root,
            });
        }
        let target = match &self.position {
            Position::Around { post_id } if post_id != root => Some(post_id),
            Position::Before { cursor } | Position::After { cursor } => Some(&cursor.id),
            _ => None,
        };
        if let Some(id) = target
            && (posts::channel_post_revoked(tx, channel, id, Some(root))?
                || read_access::known_hidden(tx, id)?)
        {
            return Ok(Slice::Unavailable {
                reason: Denial::Reply,
            });
        }
        let member = |id: &str| {
            tx.prepare_cached(&select_window(BY_MEMBER))?
                .query_row(params![channel, root, self.collapsed_threads, id], window)
                .optional()
        };
        let latest = || {
            tx.prepare_cached(&select_window(LATEST))?
                .query_row(scope, window)
                .optional()
        };
        let selected = match &self.position {
            Position::Latest => latest()?,
            Position::Around { post_id } if post_id == root => latest()?,
            Position::Around { post_id } => member(post_id)?,
            Position::Before { cursor } | Position::After { cursor } => member(&cursor.id)?,
            Position::Unread { last_viewed_at } => tx
                .prepare_cached(&select_window(UNREAD))?
                .query_row(
                    params![channel, root, self.collapsed_threads, last_viewed_at],
                    window,
                )
                .optional()?,
        };
        let Some(w) = selected else {
            return Ok(Slice::Missing);
        };
        if tx
            .prepare_cached(
                "SELECT 1 FROM permalink_team_departure WHERE team_id=?1 AND observation>=?2",
            )?
            .exists(params![team, w.observation])?
        {
            return Ok(Slice::Missing);
        }
        let origin = match &self.position {
            Position::Around { post_id } if post_id != root => {
                if posts::channel_post_revoked(tx, channel, post_id, Some(root))?
                    || !read_access::visible(tx, post_id)?
                {
                    return Ok(Slice::Unavailable {
                        reason: Denial::Reply,
                    });
                }
                Cursor{create_at:tx.query_row("SELECT created FROM thread_window_member WHERE window_id=?1 AND post_id=?2",params![w.id,post_id],|r|r.get(0))?,id:post_id.clone()}
            }
            Position::Unread { last_viewed_at } => Cursor {
                create_at: *last_viewed_at,
                id: "~".into(),
            },
            Position::Before { cursor } | Position::After { cursor } => {
                if !tx.prepare_cached("SELECT 1 FROM thread_window_member WHERE window_id=?1 AND post_id=?2 AND created=?3")?.exists(params![w.id,cursor.id,cursor.create_at])? {return Ok(Slice::Missing)}
                if !read_access::visible(tx, &cursor.id)?
                    || posts::channel_post_revoked(tx, channel, &cursor.id, Some(root))?
                {
                    return Ok(Slice::Unavailable {
                        reason: Denial::Reply,
                    });
                }
                cursor.clone()
            }
            _ => Cursor::last(),
        };
        let limit = usize::from(self.limit);
        let before = !matches!(self.position, Position::After { .. });
        let after = !matches!(self.position, Position::Before { .. }) && origin != Cursor::last();
        let mut left = Vec::new();
        let mut right = Vec::new();
        for (enabled, older, rows) in [(before, true, &mut left), (after, false, &mut right)] {
            if !enabled {
                continue;
            }
            let sql = select_members(older, matches!(self.position, Position::Around { .. }));
            *rows = tx
                .prepare_cached(&sql)?
                .query_map(
                    params![w.id, origin.create_at, origin.id, self.limit + 1],
                    |r| {
                        Ok(Cursor {
                            create_at: r.get(0)?,
                            id: r.get(1)?,
                        })
                    },
                )?
                .collect::<rusqlite::Result<_>>()?;
        }
        let left_count = left
            .len()
            .min((limit / 2).max(limit.saturating_sub(right.len())));
        let right_count = right.len().min(limit - left_count);
        let left_more = left.len() > left_count;
        let right_more = right.len() > right_count;
        left.truncate(left_count);
        right.truncate(right_count);
        let ids = serde_json::to_string(
            &std::iter::once(root.as_str())
                .chain(left.iter().chain(&right).map(|p| p.id.as_str()))
                .collect::<Vec<_>>(),
        )
        .expect("post IDs serialize");
        // Apply the canonical body projection once to the bounded selection.
        let mut bodies = tx
            .prepare_cached(posts::THREAD_BODIES)?
            .query_map(params![ids, channel, root], StoredPost::from_row)?
            .map(|r| r.map(|p| (p.id.clone(), p)))
            .collect::<rusqlite::Result<HashMap<_, _>>>()?;
        let Some(body) = bodies.remove(root) else {
            return Ok(Slice::Unavailable {
                reason: Denial::Root,
            });
        };
        // A one-row unread slice can allocate every slot to the right of the
        // synthetic time key. Continue before its first visible member.
        let older_origin = if origin.id == "~" {
            right
                .first()
                .filter(|key| bodies.contains_key(&key.id))
                .cloned()
        } else {
            Some(origin.clone())
        };
        let mut up = edge(tx, channel, root, w.lower, true, w.observation)?;
        let mut down = edge(tx, channel, root, w.upper, false, w.observation)?;
        let mut replies = Vec::new();
        for (rows, more, side, older) in [
            (left, left_more, &mut up, true),
            (right, right_more, &mut down, false),
        ] {
            let mut last = None;
            let mut blocked = false;
            for key in rows {
                let Some(post) = bodies.remove(&key.id) else {
                    blocked = true;
                    break;
                };
                last = Some(key);
                replies.push(post);
            }
            if blocked {
                *side = Edge::Restricted
            } else if more || (older && !before) || (!older && !after && origin != Cursor::last()) {
                *side = match last.or_else(|| {
                    if older {
                        older_origin.clone()
                    } else {
                        Some(origin.clone())
                    }
                }) {
                    Some(cursor) => Edge::Local { cursor },
                    None => Edge::Restricted,
                };
            }
            if older {
                replies.reverse()
            }
        }
        Ok(Slice::Ready {
            root: Box::new(body),
            replies,
            up,
            down,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sessions::Account;

    #[test]
    fn bounded_thread_queries_use_indexes_on_populated_history() -> Result<(), HistoryError> {
        let dir = tempfile::tempdir().unwrap();
        let owner = Account::new(
            "https://thread-plan.example.test",
            "aaaaaaaaaaaaaaaaaaaaaaaaaa",
        )
        .unwrap();
        let mut history = AccountHistory::open(dir.path(), &owner)?;
        history.write(|tx| {
            tx.execute_batch("WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<20000)
                INSERT INTO history_post(id,channel_id,user_id,create_at,update_at,edit_at,type,message,hashtags,is_pinned)
                SELECT printf('%026d',i),'channel','author',i,i,0,'','sample','',0 FROM n;
                INSERT INTO thread_window(channel_id,root_id,collapsed,lower_time,lower_id,upper_time,upper_id,observation)
                SELECT channel_id,id,1,0,'',9223372036854775807,'',1 FROM history_post WHERE create_at%100=1;
                INSERT INTO thread_window_member(window_id,post_id,created)
                SELECT w.id,p.id,p.create_at FROM history_post p JOIN thread_window w ON w.root_id=printf('%026d',1+100*((p.create_at-1)/100)) WHERE p.id<>w.root_id;
                ANALYZE;")?;
            for (sql, required) in [
                (select_window(LATEST), "thread_window_upper"),
                (select_window(BY_MEMBER), "thread_member_post"),
                (select_window(UNREAD), "thread_window_"),
                (select_members(false, false), "thread_member_order"),
                (posts::THREAD_BODIES.to_string(), "PRIMARY KEY (id=?)"),
                ("DELETE FROM history_post WHERE id=?1".to_string(),"thread_window_lower (root_id=?)"),
            ] {
                let mut stmt = tx.prepare(&format!("EXPLAIN QUERY PLAN {sql}"))?;
                let mut rows = stmt.raw_query();
                let mut steps = Vec::new();
                while let Some(row) = rows.next()? {steps.push(row.get::<_, String>(3)?);}
                let plan = steps.join(" ");
                assert!(plan.contains(required) && !plan.contains("SCAN thread_window_member") && !plan.contains("SCAN p "), "{plan}");
            }
            Ok(())
        })
    }
}
