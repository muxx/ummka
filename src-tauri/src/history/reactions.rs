use super::HistoryError;
use crate::rest::is_mattermost_id;
use rusqlite::{Row, Transaction, params, types::Type};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

const MAX_SAFE_INTEGER: i64 = (1 << 53) - 1;

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct PostReaction {
    user_id: String,
    post_id: String,
    channel_id: String,
    emoji_name: String,
    create_at: i64,
    update_at: i64,
    delete_at: i64,
    remote_id: Option<String>,
}

// The verified parent supplies the post and channel IDs. All stored reactions are active.
type StoredReaction = (String, String, i64, i64, bool, Option<String>);

fn valid(rows: &[PostReaction], post_id: &str, channel_id: &str) -> bool {
    let mut identities = HashSet::with_capacity(rows.len());
    rows.iter().all(|row| {
        row.post_id == post_id
            && (row.channel_id.is_empty() || row.channel_id == channel_id)
            && is_mattermost_id(&row.user_id)
            && (1..=64).contains(&row.emoji_name.len())
            && row
                .emoji_name
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"_+-".contains(&byte))
            && (1..=MAX_SAFE_INTEGER).contains(&row.create_at)
            && (1..=MAX_SAFE_INTEGER).contains(&row.update_at)
            && row.delete_at == 0
            && identities.insert((&row.user_id, &row.emoji_name))
    })
}

pub(super) fn encode(
    rows: &[PostReaction],
    post_id: &str,
    channel_id: &str,
) -> Result<String, HistoryError> {
    if !valid(rows, post_id, channel_id) {
        return Err(HistoryError::InvalidPost);
    }
    let payload: Vec<_> = rows
        .iter()
        .map(|row| {
            (
                &row.user_id,
                &row.emoji_name,
                row.create_at,
                row.update_at,
                !row.channel_id.is_empty(),
                row.remote_id.as_deref(),
            )
        })
        .collect();
    serde_json::to_string(&payload).map_err(|_| HistoryError::InvalidPost)
}

pub(super) fn from_row(
    row: &Row<'_>,
    column: usize,
    post_id: &str,
    channel_id: &str,
) -> rusqlite::Result<Option<Vec<PostReaction>>> {
    let Some(raw) = row.get::<_, Option<String>>(column)? else {
        return Ok(None);
    };
    let invalid =
        |error| rusqlite::Error::FromSqlConversionFailure(column, Type::Text, Box::new(error));
    let rows: Vec<StoredReaction> = serde_json::from_str(&raw).map_err(invalid)?;
    let reactions: Vec<_> = rows
        .into_iter()
        .map(
            |(user_id, emoji_name, create_at, update_at, has_channel, remote_id)| PostReaction {
                user_id,
                post_id: post_id.to_owned(),
                channel_id: if has_channel {
                    channel_id.to_owned()
                } else {
                    String::new()
                },
                emoji_name,
                create_at,
                update_at,
                delete_at: 0,
                remote_id,
            },
        )
        .collect();
    if !valid(&reactions, post_id, channel_id) {
        return Err(invalid(serde::de::Error::custom(
            "invalid stored reactions",
        )));
    }
    Ok(Some(reactions))
}

pub(super) fn store(
    tx: &Transaction<'_>,
    post_id: &str,
    channel_id: &str,
    update_at: i64,
    observation: i64,
    payload: &str,
) -> rusqlite::Result<()> {
    tx.prepare_cached(
        "UPDATE history_post SET reactions=?5, reaction_update_at=?3, reaction_observation=?4
         WHERE id=?1 AND channel_id=?2
           AND (reaction_update_at IS NULL OR (reaction_update_at,reaction_observation)<(?3,?4))",
    )?
    .execute(params![
        post_id,
        channel_id,
        update_at,
        observation,
        payload
    ])?;
    Ok(())
}
