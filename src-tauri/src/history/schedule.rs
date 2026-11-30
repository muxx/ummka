//! Complete signed scheduled-post snapshots for the current login.
use super::{AccountHistory, HistoryError, HistoryOwner, posts::reserve_observation};
use crate::rest::is_mattermost_id;
use rusqlite::{Row, Transaction, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::HashSet;

const DIRECT_CHANNELS: &str = "";
const JS_MAX: i64 = (1 << 53) - 1;

#[derive(Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ScheduledPost {
    id: String,
    user_id: String,
    channel_id: String,
    root_id: String,
    message: String,
    create_at: i64,
    update_at: i64,
    delete_at: i64,
    scheduled_at: i64,
    processed_at: i64,
    error_code: String,
    // Props can be explicitly null. Optional draft fields are omitted by one
    // or both server versions and keep that distinction across a cold read.
    props: Option<Map<String, Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    file_ids: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    metadata: Option<Map<String, Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    priority: Option<Map<String, Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    r#type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    repeat_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    repeat_timezone: Option<String>,
}

impl ScheduledPost {
    fn valid(&self, user_id: &str) -> bool {
        self.user_id == user_id
            && is_mattermost_id(&self.id)
            && is_mattermost_id(&self.channel_id)
            && (self.root_id.is_empty() || is_mattermost_id(&self.root_id))
            && [self.create_at, self.update_at, self.scheduled_at]
                .into_iter()
                .all(|time| (1..=JS_MAX).contains(&time))
            && self.delete_at == 0
            && (0..=JS_MAX).contains(&self.processed_at)
            && self
                .file_ids
                .as_ref()
                .is_none_or(|files| files.iter().all(|id| is_mattermost_id(id)))
    }
}

pub(crate) struct ScheduleLoad {
    owner: HistoryOwner,
    team_id: String,
    include_direct_channels: bool,
    observation: i64,
}

// IPC read: null is unloaded, [] is a complete empty group.
// IPC write: the team group and every requested direct group must be present.
#[derive(Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ScheduleSnapshot {
    team: Option<Vec<ScheduledPost>>,
    direct_channels: Option<Vec<ScheduledPost>>,
}

const ORDERED: &str =
    "SELECT payload FROM scheduled_post WHERE scope=?1 ORDER BY scheduled_at, created_at, id";

fn decode(post: &Row<'_>) -> rusqlite::Result<ScheduledPost> {
    serde_json::from_str(&post.get::<_, String>(0)?).map_err(|error| {
        rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(error))
    })
}

fn read_group(tx: &Transaction<'_>, scope: &str) -> rusqlite::Result<Option<Vec<ScheduledPost>>> {
    if !tx
        .prepare_cached("SELECT EXISTS(SELECT 1 FROM schedule_scope WHERE scope=?1)")?
        .query_row([scope], |row| row.get::<_, bool>(0))?
    {
        return Ok(None);
    }
    let posts = tx
        .prepare_cached(ORDERED)?
        .query_map([scope], decode)?
        .collect::<rusqlite::Result<_>>()?;
    Ok(Some(posts))
}

fn replace_group(
    tx: &Transaction<'_>,
    scope: &str,
    observation: i64,
    posts: Vec<ScheduledPost>,
) -> rusqlite::Result<bool> {
    let advanced = tx
        .prepare_cached(
            "INSERT INTO schedule_scope (scope, observation) VALUES (?1, ?2)
             ON CONFLICT(scope) DO UPDATE SET observation=excluded.observation
             WHERE excluded.observation>schedule_scope.observation",
        )?
        .execute(params![scope, observation])?;
    if advanced == 0 {
        return Ok(false);
    }

    tx.prepare_cached("DELETE FROM scheduled_post WHERE scope=?1")?
        .execute([scope])?;
    let mut insert = tx.prepare_cached(
        "INSERT INTO scheduled_post (scope, id, scheduled_at, created_at, payload)
         VALUES (?1, ?2, ?3, ?4, ?5)",
    )?;
    for post in posts {
        let payload = serde_json::to_string(&post)
            .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?;
        insert.execute(params![
            scope,
            post.id,
            post.scheduled_at,
            post.create_at,
            payload
        ])?;
    }
    Ok(true)
}

impl AccountHistory {
    pub(crate) fn begin_schedule_load(
        &mut self,
        team_id: String,
        include_direct_channels: bool,
    ) -> Result<ScheduleLoad, HistoryError> {
        if !is_mattermost_id(&team_id) {
            return Err(HistoryError::InvalidDirectory);
        }
        let observation = self.write(reserve_observation)?;
        Ok(ScheduleLoad {
            owner: self.owner.clone(),
            team_id,
            include_direct_channels,
            observation,
        })
    }

    pub(crate) fn publish_schedule(
        &mut self,
        load: ScheduleLoad,
        snapshot: ScheduleSnapshot,
        mut cancelled: impl FnMut() -> bool,
    ) -> Result<bool, HistoryError> {
        if load.owner != self.owner {
            return Err(HistoryError::StaleOwner);
        }
        let ScheduleSnapshot {
            team,
            direct_channels,
        } = snapshot;
        let team = team.ok_or(HistoryError::InvalidPost)?;
        if direct_channels.is_some() != load.include_direct_channels {
            return Err(HistoryError::InvalidPost);
        }
        let user_id = self.owner.account.user_id();
        let mut ids = HashSet::new();
        if team
            .iter()
            .chain(direct_channels.iter().flatten())
            .any(|post| !post.valid(user_id) || !ids.insert(&post.id))
        {
            return Err(HistoryError::InvalidPost);
        }
        self.database
            .access(&self.owner, TransactionBehavior::Immediate, |tx| {
                if cancelled() {
                    return Ok(false);
                }
                let team = replace_group(tx, &load.team_id, load.observation, team)?;
                // D/G is one account-wide scope. It can be newer than the team group
                // even though both came from the same response.
                let direct = match direct_channels {
                    Some(posts) => replace_group(tx, DIRECT_CHANNELS, load.observation, posts)?,
                    None => false,
                };
                if cancelled() {
                    return Err(HistoryError::Cancelled);
                }
                Ok(team || direct)
            })
    }

    pub(crate) fn read_schedule(
        &mut self,
        team_id: &str,
    ) -> Result<ScheduleSnapshot, HistoryError> {
        if !is_mattermost_id(team_id) {
            return Err(HistoryError::InvalidDirectory);
        }
        self.read(|tx| {
            Ok(ScheduleSnapshot {
                team: read_group(tx, team_id)?,
                direct_channels: read_group(tx, DIRECT_CHANNELS)?,
            })
        })
    }
}

#[cfg(test)]
mod tests;
