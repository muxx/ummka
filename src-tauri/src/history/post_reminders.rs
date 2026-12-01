use super::HistoryError;
use crate::rest::is_mattermost_id;
use rusqlite::{Row, Transaction, params, types::Type};
use serde::{Deserialize, Serialize};

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum PostReminderTarget {
    Unavailable,
    Target(DeliveredTarget),
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DeliveredTarget {
    post_id: String,
    team_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    username: Option<String>,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredPostReminder {
    pub(super) reminder_target: PostReminderTarget,
    pub(super) reminder_observation: String,
    pub(super) reminder_update_at: i64,
}

fn slug_letter(byte: u8) -> bool {
    byte.is_ascii_lowercase() || byte.is_ascii_digit()
}

fn valid_team(name: &str) -> bool {
    const RESERVED_PREFIXES: [&str; 16] = [
        "admin",
        "api",
        "channel",
        "claim",
        "error",
        "files",
        "help",
        "landing",
        "login",
        "mfa",
        "oauth",
        "plug",
        "post",
        "signup",
        "boards",
        "playbooks",
    ];
    if name.is_empty() {
        return true;
    }
    let [first, .., last] = name.as_bytes() else {
        return false;
    };
    name.len() <= 64
        && name != "preparing-workspace"
        && !RESERVED_PREFIXES
            .iter()
            .any(|&prefix| name.starts_with(prefix))
        && slug_letter(*first)
        && slug_letter(*last)
        && match name.split_once("__") {
            Some((left, right)) => left.bytes().chain(right.bytes()).all(slug_letter),
            None => name.bytes().all(|byte| slug_letter(byte) || byte == b'-'),
        }
}

impl DeliveredTarget {
    fn valid(&self, reminder_id: &str) -> bool {
        is_mattermost_id(&self.post_id)
            && self.post_id != reminder_id
            && valid_team(&self.team_name)
            && self.username.as_ref().is_none_or(|name| {
                (1..=64).contains(&name.len())
                    && name
                        .bytes()
                        .all(|byte| slug_letter(byte) || b".-_:".contains(&byte))
            })
    }
}

pub(super) fn from_row(
    row: &Row<'_>,
    observation: usize,
    payload: usize,
    reminder_id: &str,
) -> rusqlite::Result<Option<StoredPostReminder>> {
    let Some(order) = row.get::<_, Option<i64>>(observation)? else {
        return Ok(None);
    };
    let reminder_target = match row.get::<_, Option<String>>(payload)? {
        None => PostReminderTarget::Unavailable,
        Some(json) => {
            let invalid = |error| {
                rusqlite::Error::FromSqlConversionFailure(payload, Type::Text, Box::new(error))
            };
            let target: DeliveredTarget = serde_json::from_str(&json).map_err(invalid)?;
            if !target.valid(reminder_id) {
                return Err(invalid(serde::de::Error::custom(
                    "Invalid stored post reminder target",
                )));
            }
            PostReminderTarget::Target(target)
        }
    };
    Ok(Some(StoredPostReminder {
        reminder_target,
        reminder_observation: order.to_string(),
        reminder_update_at: row.get("reminder_update_at")?,
    }))
}

pub(super) fn store(
    tx: &Transaction<'_>,
    reminder_id: &str,
    channel_id: &str,
    update_at: i64,
    observation: i64,
    target: &PostReminderTarget,
) -> Result<bool, HistoryError> {
    let payload = match target {
        PostReminderTarget::Unavailable => None,
        PostReminderTarget::Target(target) => {
            if !target.valid(reminder_id) {
                return Err(HistoryError::InvalidPost);
            }
            Some(serde_json::to_string(target).map_err(|_| HistoryError::InvalidPost)?)
        }
    };
    let rows = tx
        .prepare_cached(
            "UPDATE history_post
                SET reminder_target=?5, reminder_observation=?4, reminder_update_at=?3
              WHERE id=?1 AND channel_id=?2 AND type='reminder' AND update_at<=?3
                AND (reminder_update_at IS NULL OR reminder_update_at < ?3
                     OR (reminder_update_at = ?3 AND reminder_observation < ?4))",
        )?
        .execute(params![
            reminder_id,
            channel_id,
            update_at,
            observation,
            payload
        ])?;
    Ok(rows != 0)
}
