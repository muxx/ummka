use std::collections::BTreeMap;

use super::{AccountHistory, HistoryError, posts::reserve_observation};
use crate::rest::is_mattermost_id;
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Address {
    channel_id: String,
    post_id: String,
    root_id: Option<String>,
    kind: Change,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Change {
    Created,
    Edited,
    Deleted,
}
impl Change {
    fn name(&self) -> &'static str {
        match self {
            Self::Created => "created",
            Self::Edited => "edited",
            Self::Deleted => "deleted",
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Work {
    #[serde(flatten)]
    address: Address,
    revision: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Boundary {
    updated: i64,
    ids: Vec<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    threads: BTreeMap<String, i64>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    incomplete: bool,
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum Operation {
    Queue {
        changes: Vec<Address>,
    },
    Pending {
        #[serde(default)]
        except: Vec<String>,
    },
    Members {
        channel_id: String,
        collapsed: bool,
        after: String,
    },
    Finish {
        channel_id: String,
        post_id: String,
        revision: String,
    },
    Retain {
        channels: Vec<String>,
    },
    Forget {
        channel_id: String,
    },
    Checkpoint {
        channel_id: String,
        collapsed: bool,
    },
    Advance {
        channel_id: String,
        collapsed: bool,
        expected: Option<Boundary>,
        next: Boundary,
    },
}
#[derive(Serialize)]
#[serde(untagged)]
pub(crate) enum State {
    Work(Vec<Work>),
    Members(Vec<Member>),
    Checkpoint(Option<Boundary>),
    Changed(bool),
    Revision(String),
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Member {
    id: String,
    create_at: i64,
    root_id: Option<String>,
}
impl Operation {
    pub(crate) fn apply(self, history: &mut AccountHistory) -> Result<State, HistoryError> {
        let validate = |s: &str| {
            if is_mattermost_id(s) {
                Ok(())
            } else {
                Err(HistoryError::InvalidPost)
            }
        };
        match self {
            Self::Queue { changes } => {
                if changes.len() > 32 {
                    return Err(HistoryError::InvalidPost);
                }
                for c in &changes {
                    validate(&c.channel_id)?;
                    validate(&c.post_id)?;
                    if let Some(root) = &c.root_id {
                        validate(root)?;
                        if root == &c.post_id {
                            return Err(HistoryError::InvalidPost);
                        }
                    }
                }
                history.write(|tx|{
                    let revision=reserve_observation(tx)?;
                    let mut insert=tx.prepare_cached("INSERT INTO history_sync_work(channel_id,post_id,root_id,operation,revision)
                        VALUES(?1,?2,?3,?4,?5) ON CONFLICT(channel_id,post_id) DO UPDATE SET
                        root_id=excluded.root_id,operation=CASE WHEN history_sync_work.operation='deleted' THEN 'deleted'
                        WHEN history_sync_work.operation='created' AND excluded.operation='edited' THEN 'created'
                        ELSE excluded.operation END,revision=excluded.revision")?;
                    for c in changes {
                        insert.execute(params![c.channel_id,c.post_id,c.root_id,c.kind.name(),revision])?;
                    }
                    Ok(State::Revision(revision.to_string()))
                })
            }
            Self::Members {
                channel_id,
                collapsed,
                after,
            } => {
                validate(&channel_id)?;
                if !after.is_empty() {
                    validate(&after)?
                }
                history.read(|tx|{
                    let mut q=tx.prepare_cached("SELECT p.id,p.create_at,p.root_id FROM history_window w
                      JOIN history_window_post m ON m.window_id=w.id JOIN history_post p ON p.id=m.post_id
                      WHERE w.channel_id=?1 AND w.collapsed=?2 AND p.id>?3 ORDER BY p.id LIMIT 60")?;
                    let rows=q.query_map(params![channel_id,collapsed,after],|r|Ok(Member{id:r.get(0)?,create_at:r.get(1)?,root_id:r.get(2)?}))?.collect::<rusqlite::Result<_>>()?;
                    Ok(State::Members(rows))
                })
            }
            Self::Pending { except } => {
                for channel in &except {
                    validate(channel)?;
                }
                let excluded =
                    serde_json::to_string(&except).map_err(|_| HistoryError::InvalidPost)?;
                history.read(|tx| {
                    let mut query = tx.prepare_cached(
                        "SELECT channel_id,post_id,root_id,operation,revision
                         FROM history_sync_work
                         WHERE channel_id NOT IN (SELECT value FROM json_each(?1))
                         ORDER BY channel_id,post_id LIMIT 32",
                    )?;
                    let rows = query
                        .query_map([excluded], |row| {
                            let kind = match row.get::<_, String>(3)?.as_str() {
                                "created" => Change::Created,
                                "edited" => Change::Edited,
                                "deleted" => Change::Deleted,
                                _ => return Err(rusqlite::Error::InvalidQuery),
                            };
                            Ok(Work {
                                address: Address {
                                    channel_id: row.get(0)?,
                                    post_id: row.get(1)?,
                                    root_id: row.get(2)?,
                                    kind,
                                },
                                revision: row.get::<_, i64>(4)?.to_string(),
                            })
                        })?
                        .collect::<rusqlite::Result<_>>()?;
                    Ok(State::Work(rows))
                })
            }
            Self::Finish {
                channel_id,
                post_id,
                revision,
            } => {
                validate(&channel_id)?;
                validate(&post_id)?;
                let rev = revision
                    .parse::<i64>()
                    .ok()
                    .filter(|r| *r > 0)
                    .ok_or(HistoryError::InvalidPost)?;
                history.write(|tx| Ok(State::Changed(tx.execute("DELETE FROM history_sync_work WHERE channel_id=?1 AND post_id=?2 AND revision=?3", params![channel_id,post_id,rev])?>0)))
            }
            Self::Retain { channels } => {
                for channel in &channels {
                    validate(channel)?;
                }
                let joined =
                    serde_json::to_string(&channels).map_err(|_| HistoryError::InvalidPost)?;
                history.write(|tx| {
                    tx.execute("DELETE FROM history_sync_work WHERE channel_id NOT IN (SELECT value FROM json_each(?1))", [&joined])?;
                    tx.execute("DELETE FROM history_sync_checkpoint WHERE channel_id NOT IN (SELECT value FROM json_each(?1))", [&joined])?;
                    Ok(State::Changed(true))
                })
            }
            Self::Forget { channel_id } => {
                validate(&channel_id)?;
                history.write(|tx| {
                    tx.execute(
                        "DELETE FROM history_sync_work WHERE channel_id=?1",
                        [&channel_id],
                    )?;
                    tx.execute(
                        "DELETE FROM history_sync_checkpoint WHERE channel_id=?1",
                        [channel_id],
                    )?;
                    Ok(State::Changed(true))
                })
            }
            Self::Checkpoint {
                channel_id,
                collapsed,
            } => {
                validate(&channel_id)?;
                history.read(|tx| {
                    let stored = tx.query_row(
                        "SELECT updated, boundary_ids, incomplete, thread_marks FROM history_sync_checkpoint
                         WHERE channel_id=?1 AND collapsed=?2",
                        params![channel_id, collapsed],
                        |row| {
                            let ids = serde_json::from_str(&row.get::<_, String>(1)?)
                                .map_err(|_| rusqlite::Error::InvalidQuery)?;
                            let threads = serde_json::from_str(&row.get::<_, String>(3)?)
                                .map_err(|_| rusqlite::Error::InvalidQuery)?;
                            Ok(Boundary { updated: row.get(0)?, ids, incomplete: row.get(2)?, threads })
                        },
                    ).optional()?;
                    Ok(State::Checkpoint(stored))
                })
            }
            Self::Advance {
                channel_id,
                collapsed,
                expected,
                next,
            } => {
                validate(&channel_id)?;
                if next.updated < expected.as_ref().map_or(0, |p| p.updated)
                    || !(0..(1 << 53)).contains(&next.updated)
                    || next.ids.iter().any(|id| !is_mattermost_id(id))
                    || next
                        .threads
                        .iter()
                        .any(|(id, mark)| !is_mattermost_id(id) || !(0..(1 << 53)).contains(mark))
                    || next.ids.windows(2).any(|p| p[0] >= p[1])
                {
                    return Err(HistoryError::InvalidPost);
                }
                let encode = |b: &Boundary| -> rusqlite::Result<(String, String)> {
                    let ids =
                        serde_json::to_string(&b.ids).map_err(|_| rusqlite::Error::InvalidQuery)?;
                    let threads = serde_json::to_string(&b.threads)
                        .map_err(|_| rusqlite::Error::InvalidQuery)?;
                    Ok((ids, threads))
                };
                history.write(|tx| {
                    let (ids, threads) = encode(&next)?;
                    let changed = if let Some(old) = expected {
                        let (old_ids, old_threads) = encode(&old)?;
                        tx.execute(
                            "UPDATE history_sync_checkpoint SET updated=?3,boundary_ids=?4,incomplete=?5,thread_marks=?6
                             WHERE channel_id=?1 AND collapsed=?2 AND updated=?7 AND boundary_ids=?8 AND incomplete=?9 AND thread_marks=?10",
                            params![channel_id, collapsed, next.updated, ids, next.incomplete, threads,
                                    old.updated, old_ids, old.incomplete, old_threads],
                        )?
                    } else {
                        tx.execute(
                            "INSERT OR IGNORE INTO history_sync_checkpoint(channel_id,collapsed,updated,boundary_ids,incomplete,thread_marks)
                             VALUES(?1,?2,?3,?4,?5,?6)",
                            params![channel_id, collapsed, next.updated, ids, next.incomplete, threads],
                        )?
                    };
                    Ok(State::Changed(changed > 0))
                })
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sessions::Account;
    use serde_json::{Value, json};

    #[test]
    fn restart_replay_cannot_ack_a_newer_deletion_or_advance_another_accounts_watermark()
    -> Result<(), HistoryError> {
        let path = tempfile::tempdir().unwrap();
        let owner =
            Account::new("https://sync.example.test", "aaaaaaaaaaaaaaaaaaaaaaaaaa").unwrap();
        let peer = Account::new("https://sync.example.test", "bbbbbbbbbbbbbbbbbbbbbbbbbb").unwrap();
        let channel = "cccccccccccccccccccccccccc";
        let post = "pppppppppppppppppppppppppp";
        let run = |history: &mut AccountHistory, op: Value| -> Result<Value, HistoryError> {
            let op: Operation = serde_json::from_value(op).unwrap();
            Ok(serde_json::to_value(op.apply(history)?).unwrap())
        };
        let queue = |kind| json!({"kind":"queue","changes":[{"channelId":channel,"postId":post,"rootId":null,"kind":kind}]});
        let checkpoint = json!({"kind":"checkpoint","channelId":channel,"collapsed":true});
        let advance = |expected: Value, updated| json!({"kind":"advance","channelId":channel,"collapsed":true,"expected":expected,"next":{"updated":updated,"ids":[]}});
        let mut own = AccountHistory::open(path.path(), &owner)?;
        run(&mut own, queue("created"))?;
        let initial = run(&mut own, json!({"kind":"pending"}))?;
        let finish = |r: &Value| json!({"kind":"finish","channelId":channel,"postId":post,"revision":r[0]["revision"]});
        run(&mut own, queue("edited"))?;
        assert_eq!(
            run(&mut own, json!({"kind":"pending"}))?[0]["kind"],
            "created"
        );
        run(&mut own, queue("deleted"))?;
        assert_eq!(run(&mut own, advance(Value::Null, 123))?, true);
        let before_gap = json!({"updated":123,"ids":[]});
        let gap = json!({"updated":123,"ids":[],"incomplete":true});
        let mut keep = advance(before_gap.clone(), 123);
        keep["next"] = gap.clone();
        assert_eq!(run(&mut own, keep)?, true);
        drop(own);
        let mut own = AccountHistory::open(path.path(), &owner)?;
        assert_eq!(run(&mut own, finish(&initial))?, false);
        let pending = run(&mut own, json!({"kind":"pending"}))?;
        assert_eq!(pending[0]["kind"], "deleted");
        assert_eq!(run(&mut own, advance(Value::Null, 999))?, false);
        assert_eq!(run(&mut own, checkpoint.clone())?, gap);
        assert_eq!(run(&mut own, advance(before_gap, 456))?, false);
        let mut reconciled = advance(gap, 456);
        reconciled["next"]["threads"] = json!({post: 400});
        assert_eq!(run(&mut own, reconciled)?, true);
        drop(own);
        let mut own = AccountHistory::open(path.path(), &owner)?;
        let saved = run(&mut own, checkpoint.clone())?;
        assert_eq!(saved["threads"][post], 400);
        let mut stale = saved.clone();
        stale["threads"][post] = json!(399);
        assert_eq!(run(&mut own, advance(stale, 501))?, false);
        assert_eq!(run(&mut own, finish(&pending))?, true);
        assert!(matches!(
            AccountHistory::open(path.path(), &peer),
            Err(HistoryError::OwnerConflict)
        ));
        let other_path = tempfile::tempdir().unwrap();
        let mut other = AccountHistory::open(other_path.path(), &peer)?;
        assert_eq!(run(&mut other, checkpoint)?, Value::Null);
        assert_eq!(run(&mut other, json!({"kind":"pending"}))?, json!([]));
        Ok(())
    }
}
