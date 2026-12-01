use super::{AccountHistory, HistoryError, HistoryOwner, posts::reserve_observation};
use crate::rest::is_mattermost_id;
use rusqlite::{OptionalExtension, Row, Transaction, params};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChannelProfile {
    pub id: String,
    pub username: String,
    pub first_name: String,
    pub last_name: String,
    pub nickname: String,
    pub position: String,
    pub update_at: Option<i64>,
    pub delete_at: Option<i64>,
    pub last_picture_update: Option<i64>,
    pub is_bot: bool,
    pub is_guest: bool,
    pub remote_username: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name_observation: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub time_zone: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bot_description: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ProfileQuery {
    pub ids: Vec<String>,
    pub usernames: Vec<String>,
}

#[derive(Default, Debug, Serialize, PartialEq, Eq)]
pub struct ProfileLookup {
    /// Includes rows explicitly requested by ID and unambiguous rows requested by username.
    pub profiles: BTreeMap<String, ChannelProfile>,
    /// Only requested names with exactly one known owner appear here.
    pub usernames: BTreeMap<String, String>,
}

#[derive(Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProfileCommit {
    pub(crate) profiles: Vec<ChannelProfile>,
    visibility: BTreeMap<String, ProfileVisibility>,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProfileVisibility {
    granted_through: String,
    denied_through: String,
}

impl ProfileCommit {
    fn record_visibility(&mut self, id: &str, granted: i64, denied: i64) {
        self.visibility.insert(
            id.to_owned(),
            ProfileVisibility {
                granted_through: granted.to_string(),
                denied_through: denied.to_string(),
            },
        );
    }
}

pub(crate) struct ProfileLoad {
    owner: HistoryOwner,
    order: i64,
}

const BY_ID: &str = "SELECT id, username, first_name, last_name, nickname, position, update_at,
    delete_at, last_picture_update, is_bot, is_guest, remote_username, name_observation, time_zone, bot_description
    FROM channel_profile WHERE id = ?1";
const BY_NAME: &str = "SELECT id FROM channel_profile WHERE username = ?1 LIMIT 2";
const VISIBILITY: &str =
    "SELECT granted_observation, denied_observation FROM channel_profile_visibility WHERE id = ?1";
const GRANT: &str = "INSERT INTO channel_profile_visibility(id, granted_observation) VALUES (?1, ?2)
    ON CONFLICT(id) DO UPDATE SET granted_observation = max(granted_observation, excluded.granted_observation)";
const DENY: &str = "INSERT INTO channel_profile_visibility(id, denied_observation) VALUES (?1, ?2)
    ON CONFLICT(id) DO UPDATE SET denied_observation = max(denied_observation, excluded.denied_observation)
    RETURNING granted_observation, denied_observation";
const UPSERT: &str = "INSERT INTO channel_profile(id, username, first_name, last_name, nickname, position,
    update_at, delete_at, last_picture_update, is_bot, is_guest, remote_username, name_observation, time_zone, bot_description)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)
    ON CONFLICT(id) DO UPDATE SET username=excluded.username, first_name=excluded.first_name,
    last_name=excluded.last_name, nickname=excluded.nickname, position=excluded.position,
    update_at=excluded.update_at, delete_at=excluded.delete_at, last_picture_update=excluded.last_picture_update,
    is_bot=excluded.is_bot, is_guest=excluded.is_guest, remote_username=excluded.remote_username,
    name_observation=excluded.name_observation, time_zone=excluded.time_zone,
    bot_description=excluded.bot_description
    WHERE excluded.update_at IS NOT NULL
      AND (channel_profile.update_at IS NULL OR excluded.update_at > channel_profile.update_at)";
// Use the established profile observation order for fields that can change within one server revision.
const UPDATE_OBSERVED_FIELDS: &str =
    "UPDATE channel_profile SET first_name=?3,last_name=?4,name_observation=?5,time_zone=?6,bot_description=?7
    WHERE id=?1 AND update_at=?2 AND (name_observation IS NULL OR name_observation < ?5)";

impl ChannelProfile {
    fn valid(&self) -> bool {
        is_mattermost_id(&self.id)
            && !self.username.trim().is_empty()
            && [self.update_at, self.delete_at]
                .into_iter()
                .flatten()
                .all(|n| (0..(1_i64 << 53)).contains(&n))
            && self
                .last_picture_update
                .is_none_or(|n| n.unsigned_abs() < (1_u64 << 53))
            && self
                .time_zone
                .as_ref()
                .is_none_or(|zone| (1..=256).contains(&zone.len()))
    }

    fn from_row(row: &Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            id: row.get(0)?,
            username: row.get(1)?,
            first_name: row.get(2)?,
            last_name: row.get(3)?,
            nickname: row.get(4)?,
            position: row.get(5)?,
            update_at: row.get(6)?,
            delete_at: row.get(7)?,
            last_picture_update: row.get(8)?,
            is_bot: row.get(9)?,
            is_guest: row.get(10)?,
            remote_username: row.get(11)?,
            name_observation: row
                .get::<_, Option<i64>>(12)?
                .map(|order| order.to_string()),
            time_zone: row.get(13)?,
            bot_description: row.get(14)?,
        })
    }
}

fn deny_observation(tx: &Transaction<'_>, id: &str, order: i64) -> rusqlite::Result<ProfileCommit> {
    let (granted, denied): (i64, i64) = tx.query_row(DENY, params![id, order], |row| {
        Ok((row.get(0)?, row.get(1)?))
    })?;
    let mut result = ProfileCommit::default();
    result.record_visibility(id, granted, denied);
    if granted > order {
        result.profiles.extend(
            tx.query_row(BY_ID, [id], ChannelProfile::from_row)
                .optional()?,
        );
    } else {
        tx.execute("DELETE FROM channel_profile WHERE id = ?1", [id])?;
    }
    Ok(result)
}

impl AccountHistory {
    pub(crate) fn begin_profile_load(&mut self) -> Result<ProfileLoad, HistoryError> {
        let owner = self.owner.clone();
        self.write(|tx| {
            Ok(ProfileLoad {
                owner,
                order: reserve_observation(tx)?,
            })
        })
    }

    pub(crate) fn deny_profile(
        &mut self,
        load: ProfileLoad,
        id: &str,
    ) -> Result<ProfileCommit, HistoryError> {
        if self.owner != load.owner {
            return Err(HistoryError::StaleOwner);
        }
        if !is_mattermost_id(id) {
            return Err(HistoryError::InvalidDirectory);
        }
        self.write(|tx| deny_observation(tx, id, load.order))
    }

    pub(crate) fn store_profiles(
        &mut self,
        load: ProfileLoad,
        rows: Vec<ChannelProfile>,
    ) -> Result<ProfileCommit, HistoryError> {
        if self.owner != load.owner {
            return Err(HistoryError::StaleOwner);
        }
        let mut seen = HashSet::with_capacity(rows.len());
        if !rows
            .iter()
            .all(|row| row.valid() && seen.insert(row.id.as_str()))
        {
            return Err(HistoryError::InvalidDirectory);
        }
        self.write(|tx| {
            let mut insert = tx.prepare_cached(UPSERT)?;
            let mut update_observed = tx.prepare_cached(UPDATE_OBSERVED_FIELDS)?;
            let mut by_id = tx.prepare_cached(BY_ID)?;
            let mut visibility = tx.prepare_cached(VISIBILITY)?;
            let mut grant = tx.prepare_cached(GRANT)?;
            let mut observed = ProfileCommit {
                profiles: Vec::with_capacity(rows.len()),
                ..ProfileCommit::default()
            };
            for mut profile in rows {
                let order = profile.update_at.map(|_| load.order);
                let (granted, denied): (i64, i64) = visibility
                    .query_row([&profile.id], |row| Ok((row.get(0)?, row.get(1)?)))
                    .optional()?
                    .unwrap_or_default();
                if load.order <= denied || (order.is_none() && denied > granted) {
                    observed.record_visibility(&profile.id, granted, denied);
                    if let Some(current) = by_id
                        .query_row([&profile.id], ChannelProfile::from_row)
                        .optional()?
                    {
                        observed.profiles.push(current);
                    }
                    continue;
                }
                // A signed full observation confirms visibility independently of update_at.
                if let Some(order) = order {
                    grant.execute(params![profile.id, order])?;
                }
                observed.record_visibility(
                    &profile.id,
                    granted.max(order.unwrap_or_default()),
                    denied,
                );
                let inserted = insert.execute(params![
                    profile.id,
                    profile.username,
                    profile.first_name,
                    profile.last_name,
                    profile.nickname,
                    profile.position,
                    profile.update_at,
                    profile.delete_at,
                    profile.last_picture_update,
                    profile.is_bot,
                    profile.is_guest,
                    profile.remote_username,
                    order,
                    profile.time_zone,
                    profile.bot_description,
                ])?;
                profile.name_observation = None;
                if let (Some(revision), Some(order)) = (profile.update_at, order) {
                    if inserted != 0
                        || update_observed.execute(params![
                            profile.id,
                            revision,
                            profile.first_name,
                            profile.last_name,
                            order,
                            profile.time_zone,
                            profile.bot_description,
                        ])? != 0
                    {
                        profile.name_observation = Some(order.to_string());
                    } else {
                        let accepted = by_id.query_row([&profile.id], ChannelProfile::from_row)?;
                        if accepted.update_at == Some(revision) {
                            profile.first_name = accepted.first_name;
                            profile.last_name = accepted.last_name;
                            profile.time_zone = accepted.time_zone;
                            profile.bot_description = accepted.bot_description;
                            profile.name_observation = accepted.name_observation;
                        } else {
                            profile = accepted;
                        }
                    }
                } else if inserted == 0 {
                    // Partial rows still carry their live identity, but cannot replace
                    // a confirmed bot description with an older or absent field.
                    let accepted = by_id.query_row([&profile.id], ChannelProfile::from_row)?;
                    profile.bot_description = accepted.bot_description;
                    if profile.bot_description.is_some() {
                        profile.is_bot = accepted.is_bot;
                    }
                }
                observed.profiles.push(profile);
            }
            Ok(observed)
        })
    }

    pub fn read_profiles(&mut self, query: &ProfileQuery) -> Result<ProfileLookup, HistoryError> {
        if !query.ids.iter().all(|id| is_mattermost_id(id))
            || query.usernames.iter().any(|name| name.trim().is_empty())
        {
            return Err(HistoryError::InvalidDirectory);
        }
        self.read(|tx| {
            let mut result = ProfileLookup::default();
            let mut by_name = tx.prepare_cached(BY_NAME)?;
            for name in query.usernames.iter().collect::<HashSet<_>>() {
                let mut matches = by_name.query([name])?;
                if let Some(first) = matches.next()? {
                    let id: String = first.get(0)?;
                    if matches.next()?.is_none() {
                        result.usernames.insert(name.clone(), id);
                    }
                }
            }
            let mut by_id = tx.prepare_cached(BY_ID)?;
            let ids: HashSet<_> = query.ids.iter().chain(result.usernames.values()).collect();
            for id in ids {
                if let Some(profile) = by_id.query_row([id], ChannelProfile::from_row).optional()? {
                    result.profiles.insert(id.clone(), profile);
                }
            }
            Ok(result)
        })
    }
}

#[cfg(test)]
mod tests;
