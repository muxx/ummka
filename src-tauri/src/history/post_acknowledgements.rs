use super::HistoryError;
use crate::rest::is_mattermost_id;
use rusqlite::{Row, Transaction, params, types::Type};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum PostAcknowledgements {
    NotRequested,
    Requested { participants: Vec<Participant> },
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Participant {
    user_id: String,
    acknowledged_at: i64,
}

fn valid(participants: &[Participant]) -> bool {
    const MAX_SAFE_INTEGER: i64 = (1 << 53) - 1;
    let mut users = HashSet::with_capacity(participants.len());
    participants.iter().all(|row| {
        is_mattermost_id(&row.user_id)
            && (1..=MAX_SAFE_INTEGER).contains(&row.acknowledged_at)
            && users.insert(&row.user_id)
    })
}

pub(super) fn from_row(
    row: &Row<'_>,
    observation: usize,
    payload: usize,
) -> rusqlite::Result<Option<PostAcknowledgements>> {
    // A stored observation with no participant payload explicitly disables the request.
    if row.get::<_, Option<i64>>(observation)?.is_none() {
        return Ok(None);
    }
    let Some(json) = row.get::<_, Option<String>>(payload)? else {
        return Ok(Some(PostAcknowledgements::NotRequested));
    };
    let invalid =
        |error| rusqlite::Error::FromSqlConversionFailure(payload, Type::Text, Box::new(error));
    let participants = serde_json::from_str::<Vec<Participant>>(&json).map_err(invalid)?;
    if !valid(&participants) {
        return Err(invalid(serde::de::Error::custom(
            "Invalid stored post acknowledgement participants",
        )));
    }
    Ok(Some(PostAcknowledgements::Requested { participants }))
}

pub(super) fn store(
    tx: &Transaction<'_>,
    post_id: &str,
    channel_id: &str,
    update_at: i64,
    observation: i64,
    acknowledgements: &PostAcknowledgements,
) -> Result<bool, HistoryError> {
    let payload = match acknowledgements {
        PostAcknowledgements::NotRequested => None,
        PostAcknowledgements::Requested { participants } => {
            if !valid(participants) {
                return Err(HistoryError::InvalidPost);
            }
            Some(serde_json::to_string(participants).map_err(|_| HistoryError::InvalidPost)?)
        }
    };
    let rows = tx
        .prepare_cached(
            "UPDATE history_post
                SET acknowledgements=?5, acknowledgement_observation=?4,
                    acknowledgement_update_at=?3
              WHERE id=?1 AND channel_id=?2 AND update_at<=?3
                AND COALESCE(acknowledgement_update_at,0) <= ?3
                AND COALESCE(acknowledgement_observation,0) < ?4",
        )?
        .execute(params![
            post_id,
            channel_id,
            update_at,
            observation,
            payload
        ])?;
    Ok(rows != 0)
}
