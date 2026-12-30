//! Server ordering and membership only. A preview never grants access to a body.
use super::{
    AccountHistory, HistoryError, StoredPost,
    posts::{READ, post_permitted},
};
use crate::rest::is_mattermost_id;
use rusqlite::{OptionalExtension, Transaction, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

pub(super) const CLEAR: &str = "DELETE FROM history_thread_inbox WHERE owner=1 AND team_id=?1";
// A personal thread can be listed under every team. Discard affected
// snapshots and retire all outstanding reservations, including pages that
// did not contain the thread when they were last published.
const INVALIDATE: &str = "UPDATE history_thread_inbox SET pending=NULL,
    rows_json=CASE WHEN ?1 IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM json_each(rows_json) WHERE json_extract(value,'$.id')=?1
    ) THEN rows_json END WHERE owner=1";
const CHANNELS_READ: &str = "UPDATE history_thread_inbox SET pending=NULL,
    rows_json=CASE WHEN NOT EXISTS (
        SELECT 1 FROM json_each(rows_json)
        WHERE json_extract(value,'$.channelId') IN (SELECT value FROM json_each(?1))
    ) THEN rows_json END WHERE owner=1";
const EMPTY_UNREAD: &str =
    "UPDATE history_thread_inbox SET rows_json=NULL, pending=CASE WHEN ?2 THEN pending END
    WHERE owner=1 AND team_id=?1 AND unread=1";
const BEGIN: &str = "INSERT INTO history_thread_inbox(team_id,unread,pending)
    SELECT team_id,?2,lower(hex(randomblob(16))) FROM joined_team WHERE team_id=?1
    ON CONFLICT(owner,team_id,unread) DO UPDATE SET pending=excluded.pending RETURNING pending";
const PUBLISH: &str = "UPDATE history_thread_inbox SET rows_json=?4,pending=NULL
    WHERE owner=1 AND team_id=?1 AND unread=?2 AND pending=?3";
const PAGE: &str = "SELECT i.rows_json,t.name FROM history_thread_inbox i
    JOIN joined_team t ON t.team_id=i.team_id
    WHERE i.owner=1 AND i.team_id=?1 AND i.unread=?2 AND i.rows_json IS NOT NULL";
const VISIBLE_CHANNEL: &str = "SELECT 1 FROM sidebar_channel c
    JOIN sidebar_team t USING(team_id)
    WHERE c.team_id=?1 AND c.channel_id=?2 AND c.delete_at=0 AND t.published=1
    AND NOT EXISTS (SELECT 1 FROM channel_team_observation WHERE channel_id=?2 AND team_id<>?1)";

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Operation {
    Read {
        unread: bool,
    },
    Begin {
        unread: bool,
    },
    Publish {
        unread: bool,
        token: String,
        rows: Vec<Membership>,
    },
    ChannelsRead {
        channels: Vec<String>,
    },
    EmptyUnread {
        keep: bool,
    },
    Clear {
        #[serde(rename = "threadId")]
        thread_id: Option<String>,
    },
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Membership {
    id: String,
    channel_id: String,
    create_at: i64,
    update_at: i64,
    participant_ids: Vec<String>,
    last_viewed_at: i64,
    last_reply_at: i64,
    reply_count: i64,
    unread_replies: i64,
    unread_mentions: i64,
    is_urgent: bool,
}

#[derive(Serialize)]
pub(crate) struct Item {
    #[serde(flatten)]
    membership: Membership,
    post: StoredPost,
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum ResultPage {
    Pending { token: String },
    Saved { items: Vec<Item> },
    Missing,
    Applied,
    Superseded,
}

fn validate(rows: &[Membership]) -> Result<(), HistoryError> {
    const MAX: i64 = (1 << 53) - 1;
    let mut ids = HashSet::new();
    let mut previous = MAX;
    if rows.len() > 25 {
        return Err(HistoryError::InvalidPost);
    }
    for row in rows {
        if !is_mattermost_id(&row.id)
            || !is_mattermost_id(&row.channel_id)
            || !ids.insert(&row.id)
            || !row.participant_ids.iter().all(|id| is_mattermost_id(id))
            || !(1..=MAX).contains(&row.create_at)
            || !(1..=MAX).contains(&row.update_at)
            || !(0..=previous).contains(&row.last_reply_at)
            || [
                row.last_viewed_at,
                row.reply_count,
                row.unread_replies,
                row.unread_mentions,
            ]
            .iter()
            .any(|value| !(0..=MAX).contains(value))
        {
            return Err(HistoryError::InvalidPost);
        }
        previous = row.last_reply_at;
    }
    Ok(())
}

fn read_page(tx: &Transaction<'_>, team: &str, unread: bool) -> Result<ResultPage, HistoryError> {
    let Some((payload, name)) = tx
        .prepare_cached(PAGE)?
        .query_row(params![team, unread], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .optional()?
    else {
        return Ok(ResultPage::Missing);
    };
    let rows: Vec<Membership> =
        serde_json::from_str(&payload).map_err(|_| HistoryError::Storage)?;
    validate(&rows)?;
    let mut items = Vec::new();
    let mut channel = tx.prepare_cached(VISIBLE_CHANNEL)?;
    let mut body = tx.prepare_cached(READ)?;
    for membership in rows {
        let id = &membership.id;
        let room = &membership.channel_id;
        if !channel.exists(params![team, room])?
            || !post_permitted(tx, id, Some(room), Some(&name))?
        {
            continue;
        }
        if let Some(post) = body.query_row([id], StoredPost::from_row).optional()?
            && post.channel_id == *room
            && post.root_id.is_none()
            && post.create_at == membership.create_at
            && post.update_at >= membership.update_at
        {
            items.push(Item { membership, post });
        }
    }
    // A snapshot without accessible bodies cannot establish an empty server list.
    Ok(if items.is_empty() {
        ResultPage::Missing
    } else {
        ResultPage::Saved { items }
    })
}

impl AccountHistory {
    pub(crate) fn inbox_channels_read(
        &mut self,
        channels: &[String],
    ) -> Result<ResultPage, HistoryError> {
        if channels.is_empty() || channels.iter().any(|id| !is_mattermost_id(id)) {
            return Err(HistoryError::InvalidDirectory);
        }
        let ids = serde_json::to_string(channels).map_err(|_| HistoryError::Storage)?;
        self.write(|tx| {
            tx.execute(CHANNELS_READ, [ids])?;
            Ok(ResultPage::Applied)
        })
    }

    pub(crate) fn invalidate_thread_inboxes(
        &mut self,
        thread_id: Option<&str>,
    ) -> Result<ResultPage, HistoryError> {
        if thread_id.is_some_and(|id| !is_mattermost_id(id)) {
            return Err(HistoryError::InvalidDirectory);
        }
        self.write(|tx| {
            tx.execute(INVALIDATE, [thread_id])?;
            Ok(ResultPage::Applied)
        })
    }

    pub(crate) fn thread_inbox_history(
        &mut self,
        team: &str,
        operation: Operation,
    ) -> Result<ResultPage, HistoryError> {
        if !is_mattermost_id(team) {
            return Err(HistoryError::InvalidDirectory);
        }
        let behavior = if matches!(operation, Operation::Read { .. }) {
            TransactionBehavior::Deferred
        } else {
            TransactionBehavior::Immediate
        };
        self.database
            .access(&self.owner, behavior, |tx| match operation {
                Operation::Read { unread } => read_page(tx, team, unread),
                Operation::Begin { unread } => Ok(tx
                    .prepare_cached(BEGIN)?
                    .query_row(params![team, unread], |row| {
                        Ok(ResultPage::Pending { token: row.get(0)? })
                    })
                    .optional()?
                    .unwrap_or(ResultPage::Missing)),
                Operation::Publish {
                    unread,
                    token,
                    rows,
                } => {
                    validate(&rows)?;
                    let payload =
                        serde_json::to_string(&rows).map_err(|_| HistoryError::Storage)?;
                    Ok(
                        if tx.execute(PUBLISH, params![team, unread, token, payload])? == 1 {
                            ResultPage::Applied
                        } else {
                            ResultPage::Superseded
                        },
                    )
                }
                Operation::EmptyUnread { keep } => {
                    tx.execute(EMPTY_UNREAD, params![team, keep])?;
                    Ok(ResultPage::Applied)
                }
                Operation::ChannelsRead { .. } | Operation::Clear { thread_id: Some(_) } => {
                    Err(HistoryError::InvalidDirectory)
                }
                Operation::Clear { thread_id: None } => {
                    tx.execute(CLEAR, [team])?;
                    Ok(ResultPage::Applied)
                }
            })
    }
}

#[cfg(test)]
mod tests;
