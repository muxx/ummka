use super::{HistoryError, posts::reserve_observation};
use crate::rest::is_mattermost_id;
use rusqlite::{OptionalExtension, Row, Transaction, params, types::Type};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadSummary {
    pub reply_count: i64,
    pub last_reply_at: i64,
    pub participant_ids: Option<Vec<String>>,
}

// The full page owns its count, time and participants together. A newer
// point observation may override the displayed count without changing that page.
struct Observation {
    version: i64,
    full: ThreadSummary,
    count: i64,
    dispatch: i64,
    metadata_dispatch: i64,
    observation: i64,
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

    pub(super) fn from_row(row: &Row<'_>, start: usize) -> rusqlite::Result<Option<Self>> {
        let Some(reply_count) = row.get(start)? else {
            return Ok(None);
        };
        let count = row
            .get::<_, Option<i64>>("point_reply_count")?
            .unwrap_or(reply_count);
        Ok(Some(
            Self::full_from_row(row, start, reply_count)?.project(count),
        ))
    }

    fn project(self, count: i64) -> Self {
        if self.reply_count == count {
            self
        } else {
            Self::count_only(count)
        }
    }

    fn count_only(reply_count: i64) -> Self {
        Self {
            reply_count,
            last_reply_at: 0,
            participant_ids: None,
        }
    }

    fn full_from_row(row: &Row<'_>, start: usize, reply_count: i64) -> rusqlite::Result<Self> {
        let ids: Option<String> = row.get(start + 2)?;
        let participant_ids = ids
            .as_deref()
            .map(serde_json::from_str)
            .transpose()
            .map_err(|error| {
                rusqlite::Error::FromSqlConversionFailure(start + 2, Type::Text, Box::new(error))
            })?;
        Ok(Self {
            reply_count,
            last_reply_at: row.get(start + 1)?,
            participant_ids,
        })
    }

    pub(super) fn invalidate_event(
        tx: &Transaction<'_>,
        channel: &str,
        root: &str,
    ) -> rusqlite::Result<bool> {
        let removed = tx
            .prepare_cached(
                "DELETE FROM history_thread_summary WHERE post_id=?1 AND EXISTS (
               SELECT 1 FROM history_post WHERE id=?1 AND channel_id=?2
               AND type GLOB 'system_*' AND type<>'system_auto_responder')",
            )?
            .execute(params![root, channel])?;
        if removed > 0 {
            reserve_observation(tx)?;
        }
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
        let mut read = tx.prepare_cached(
            "SELECT s.root_version,s.reply_count,s.last_reply_at,s.participant_ids,
                    COALESCE(s.point_reply_count,s.reply_count),s.dispatch,s.metadata_dispatch,s.observation
             FROM history_post p LEFT JOIN history_thread_summary s ON s.post_id=p.id
             WHERE p.id=?1 AND p.root_id IS NULL AND p.update_at<=?2
               AND (NOT ?3 OR (p.type GLOB 'system_*' AND p.type<>'system_auto_responder'))"
        )?;
        let saved = read
            .query_row(params![post_id, root_version, count_only], |row| {
                let Some(version) = row.get(0)? else {
                    return Ok(None);
                };
                Ok(Some(Observation {
                    version,
                    full: Self::full_from_row(row, 1, row.get(1)?)?,
                    count: row.get(4)?,
                    dispatch: row.get(5)?,
                    metadata_dispatch: row.get(6)?,
                    observation: row.get(7)?,
                }))
            })
            .optional()?;
        let Some(saved) = saved else { return Ok(false) };
        if saved.as_ref().is_some_and(|s| s.version > root_version) {
            return Ok(false);
        }
        let previous = saved.filter(|s| s.version == root_version);
        let last_visible = previous.as_ref().map(|s| s.full.clone().project(s.count));
        let mut next = previous.unwrap_or_else(|| Observation {
            version: root_version,
            full: Self::count_only(0),
            count: 0,
            dispatch: 0,
            metadata_dispatch: 0,
            observation: 0,
        });
        let update_count = last_visible.is_none() || dispatch > next.dispatch;
        let update_full =
            !count_only && (last_visible.is_none() || dispatch > next.metadata_dispatch);
        if !update_count && !update_full {
            return Ok(false);
        }
        if update_count {
            next.count = self.reply_count;
            next.dispatch = dispatch;
        }
        if update_full {
            next.full = self.clone();
            next.metadata_dispatch = dispatch;
        }
        let unchanged = last_visible == Some(next.full.clone().project(next.count));
        let participants = next
            .full
            .participant_ids
            .as_ref()
            .map(serde_json::to_string)
            .transpose()
            .map_err(|_| HistoryError::InvalidPost)?;
        tx.prepare_cached(
            "INSERT OR REPLACE INTO history_thread_summary
             (observation,post_id,root_version,reply_count,last_reply_at,participant_ids,dispatch,metadata_dispatch,point_reply_count)
             VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)"
        )?
        .execute(params![
            unchanged.then_some(next.observation),
            post_id,
            root_version,
            next.full.reply_count,
            next.full.last_reply_at,
            participants,
            next.dispatch,
            next.metadata_dispatch,
            (next.count != next.full.reply_count).then_some(next.count),
        ])?;
        // Advance the same SQLite snapshot clock used for a missing summary.
        if !unchanged {
            reserve_observation(tx)?;
        }
        Ok(!unchanged)
    }
}
