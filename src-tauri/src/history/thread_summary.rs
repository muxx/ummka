use super::HistoryError;
use crate::rest::is_mattermost_id;
use rusqlite::{Row, Transaction, params, types::Type};
use serde::{Deserialize, Serialize};

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadSummary {
    pub reply_count: i64,
    pub last_reply_at: i64,
    pub participant_ids: Option<Vec<String>>,
}

impl ThreadSummary {
    pub(super) fn validate(&self) -> Result<(), HistoryError> {
        if self.reply_count < 0
            || self.last_reply_at < 0
            || self
                .participant_ids
                .iter()
                .flatten()
                .any(|id| !is_mattermost_id(id))
        {
            return Err(HistoryError::InvalidPost);
        }
        Ok(())
    }

    pub(super) fn from_row(row: &Row<'_>) -> rusqlite::Result<Option<Self>> {
        let Some(reply_count) = row.get(12)? else {
            return Ok(None);
        };
        let ids: Option<String> = row.get(14)?;
        let participant_ids = ids
            .as_deref()
            .map(serde_json::from_str)
            .transpose()
            .map_err(|error| {
                rusqlite::Error::FromSqlConversionFailure(14, Type::Text, Box::new(error))
            })?;
        Ok(Some(Self {
            reply_count,
            last_reply_at: row.get(13)?,
            participant_ids,
        }))
    }

    pub(super) fn invalidate_event(
        tx: &Transaction<'_>,
        channel: &str,
        root: &str,
    ) -> rusqlite::Result<bool> {
        tx.prepare_cached(
            "DELETE FROM history_thread_summary WHERE post_id=?1 AND EXISTS (
               SELECT 1 FROM history_post WHERE id=?1 AND channel_id=?2
               AND type GLOB 'system_*' AND type<>'system_auto_responder')",
        )?
        .execute(params![root, channel])?;
        tx.prepare_cached(
            "SELECT EXISTS(SELECT 1 FROM history_visible_post WHERE id=?1 AND channel_id=?2
             AND type GLOB 'system_*' AND type<>'system_auto_responder')",
        )?
        .query_row(params![root, channel], |row| row.get(0))
    }

    pub(super) fn store(
        &self,
        tx: &Transaction<'_>,
        post_id: &str,
        root_version: i64,
        dispatch: i64,
        count_only: bool,
    ) -> Result<bool, HistoryError> {
        let participants = self
            .participant_ids
            .as_ref()
            .map(serde_json::to_string)
            .transpose()
            .map_err(|_| HistoryError::InvalidPost)?;
        let values = params![
            post_id,
            root_version,
            self.reply_count,
            self.last_reply_at,
            participants,
            dispatch,
            count_only
        ];
        // Even an identical payload confirms the root at this dispatch. Keep its
        // change observation stable while preventing older responses from undoing it.
        let unchanged = tx.prepare_cached(
            "UPDATE history_thread_summary SET dispatch=?6
             WHERE post_id=?1 AND root_version=?2 AND dispatch<?6 AND reply_count=?3
               AND (?7 OR (last_reply_at=?4 AND participant_ids IS ?5))
               AND EXISTS(SELECT 1 FROM history_post WHERE id=?1 AND root_id IS NULL AND update_at<=?2
                 AND (NOT ?7 OR (type GLOB 'system_*' AND type<>'system_auto_responder')))"
        )?.execute(values)?;
        if unchanged != 0 {
            return Ok(false);
        }
        let written = tx
            .prepare_cached(
                "INSERT OR REPLACE INTO history_thread_summary
                (post_id, root_version, reply_count, last_reply_at, participant_ids, dispatch)
             SELECT ?1, ?2, ?3, ?4, ?5, ?6 FROM history_post
             WHERE id=?1 AND root_id IS NULL AND update_at<=?2
               AND (NOT ?7 OR (type GLOB 'system_*' AND type<>'system_auto_responder'))
               AND NOT EXISTS (
                 SELECT 1 FROM history_thread_summary WHERE post_id=?1
                 AND (root_version>?2 OR (root_version=?2 AND dispatch>=?6)))",
            )?
            .execute(values)?;
        Ok(written != 0)
    }
}
