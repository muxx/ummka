use super::{
    AccountHistory, HistoryError, SidebarPreferences,
    file_reservation::{directory, private_file, try_exclusive},
    hex,
};
use crate::rest::is_mattermost_id;
use rusqlite::{OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, fs::File};

#[derive(Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ConversationVisibility {
    pub direct_shown: BTreeMap<String, bool>,
    pub group_shown: BTreeMap<String, bool>,
    #[serde(default)]
    pub view_times: BTreeMap<String, u64>,
}

impl ConversationVisibility {
    pub fn is_empty(&self) -> bool {
        self.direct_shown.is_empty() && self.group_shown.is_empty() && self.view_times.is_empty()
    }

    pub(super) fn valid(&self) -> bool {
        self.direct_shown
            .keys()
            .chain(self.group_shown.keys())
            .all(|id| is_mattermost_id(id))
            && self.view_times.is_empty()
    }

    fn map(&mut self, kind: &str) -> &mut BTreeMap<String, bool> {
        if kind == "direct" {
            &mut self.direct_shown
        } else {
            &mut self.group_shown
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VisibilityVersion {
    pub(crate) version: String,
    pub(crate) shown: Option<bool>,
    pub(crate) uncertain: Option<String>,
}

pub(crate) struct VisibilityReservation(File);

impl Drop for VisibilityReservation {
    fn drop(&mut self) {
        // A child starting concurrently can still hold a duplicate descriptor.
        // Release ownership now even if that descriptor hasn't closed on exec yet.
        #[cfg(target_os = "android")]
        let _ = rustix::fs::flock(&self.0, rustix::fs::FlockOperation::Unlock);
        #[cfg(not(target_os = "android"))]
        let _ = self.0.unlock();
    }
}

pub(crate) enum VisibilityWrite {
    Busy,
    AlreadyShown,
    Reserved {
        file: VisibilityReservation,
        version: String,
        marker: String,
        needs_verification: bool,
    },
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct VisibilityObservation {
    pub shown: bool,
    pub opened_at: Option<i64>,
    #[serde(default)]
    pub standalone_read: bool,
    #[serde(skip)]
    pub resolve_uncertainty: Option<String>,
}

const EPOCH: &str = "SELECT coalesce(max(version),0) FROM conversation_visibility";
const FACT: &str = "SELECT version,shown,uncertain,opened_at FROM conversation_visibility WHERE kind=?1 AND name=?2";
const UPDATE: &str = "INSERT INTO conversation_visibility(kind,name,version,shown,opened_channel,opened_at,opened_version)
    VALUES(?1,?2,?3,?4,?5,?6,CASE WHEN ?6 IS NOT NULL THEN ?3 END)
    ON CONFLICT(kind,name) DO UPDATE SET version=excluded.version,shown=excluded.shown,
      opened_channel=coalesce(excluded.opened_channel,conversation_visibility.opened_channel),
      opened_at=coalesce(excluded.opened_at,conversation_visibility.opened_at),
      opened_version=coalesce(excluded.opened_version,conversation_visibility.opened_version)";

pub(super) fn visibility_epoch(tx: &Transaction<'_>) -> rusqlite::Result<i64> {
    tx.query_row(EPOCH, [], |row| row.get(0))
}

fn next_version(tx: &Transaction<'_>) -> rusqlite::Result<i64> {
    visibility_epoch(tx)?
        .checked_add(1)
        .ok_or(rusqlite::Error::InvalidQuery)
}

pub(super) fn publish_visibility(
    tx: &Transaction<'_>,
    issued_at: i64,
    fresh: &ConversationVisibility,
) -> rusqlite::Result<()> {
    let revision = next_version(tx)?;
    let mut current =
        tx.prepare_cached("SELECT kind,name,shown,version FROM conversation_visibility")?;
    let saved = current
        .query_map([], |r| {
            Ok((
                (r.get::<_, String>(0)?, r.get::<_, String>(1)?),
                (r.get::<_, Option<bool>>(2)?, r.get::<_, i64>(3)?),
            ))
        })?
        .collect::<rusqlite::Result<BTreeMap<_, _>>>()?;
    let mut next = BTreeMap::new();
    for (kind, rows) in [
        ("direct", &fresh.direct_shown),
        ("group", &fresh.group_shown),
    ] {
        for (name, shown) in rows {
            next.insert((kind.to_owned(), name.clone()), Some(*shown));
        }
    }
    for key in saved.keys() {
        next.entry(key.clone()).or_insert(None);
    }
    let mut update = tx.prepare_cached(UPDATE)?;
    for (key, shown) in next {
        let (prior, version) = saved.get(&key).copied().unwrap_or((None, 0));
        // A fresh signed value orders older reads even when it agrees with the cache.
        if version <= issued_at && (shown.is_some() || prior.is_some()) {
            update.execute(params![
                key.0,
                key.1,
                revision,
                shown,
                Option::<&str>::None,
                Option::<i64>::None
            ])?;
        }
    }
    tx.execute("UPDATE conversation_visibility SET opened_channel=NULL,opened_at=NULL,opened_version=NULL WHERE opened_version<=?1", [issued_at])?;
    Ok(())
}

pub(super) fn read_visibility(
    tx: &Transaction<'_>,
    mut preferences: Option<&mut SidebarPreferences>,
) -> rusqlite::Result<ConversationVisibility> {
    let mut result = ConversationVisibility::default();
    if let Some(value) = preferences.as_ref() {
        result.view_times = value.view_times.clone();
    }
    let mut query = tx.prepare_cached(
        "SELECT kind, name, shown, opened_channel, opened_at, version FROM conversation_visibility",
    )?;
    let mut rows = query.query([])?;
    while let Some(row) = rows.next()? {
        let kind: String = row.get(0)?;
        let name: String = row.get(1)?;
        let shown = row.get::<_, Option<bool>>(2)?;
        if let Some(shown) = shown {
            result.map(&kind).insert(name.clone(), shown);
        }
        // Preserve the historical display on older databases. Its positive bits
        // do not prove a wire value: the old parser also accepted malformed strings.
        let version: i64 = row.get(5)?;
        if let Some(prefs) = preferences.as_mut().filter(|_| version > 0) {
            let map = if kind == "direct" {
                &mut prefs.direct_shown
            } else {
                &mut prefs.group_shown
            };
            if shown == Some(true) {
                map.insert(name, true);
            } else {
                map.remove(&name);
            }
        }
        if let (Some(channel), Some(opened)) = (
            row.get::<_, Option<String>>(3)?,
            row.get::<_, Option<i64>>(4)?,
        ) {
            let old = result.view_times.entry(channel).or_default();
            *old = (*old).max(u64::try_from(opened).map_err(|_| rusqlite::Error::InvalidQuery)?);
        }
    }
    if let Some(prefs) = preferences {
        prefs.view_times = result.view_times.clone();
    }
    Ok(result)
}

fn channel_key(
    tx: &Transaction<'_>,
    team: &str,
    channel: &str,
    user: &str,
) -> rusqlite::Result<Option<(&'static str, String)>> {
    let row = tx.query_row("SELECT kind, name FROM sidebar_channel WHERE team_id=?1 AND channel_id=?2 AND delete_at=0", [team,channel], |r| Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?))).optional()?;
    Ok(
        match row
            .as_ref()
            .map(|(kind, name)| (kind.as_str(), name.as_str()))
        {
            Some(("G", _)) => Some(("group", channel.to_owned())),
            Some(("D", name)) => name.split_once("__").and_then(|(left, right)| {
                let peer = if left == user {
                    right
                } else if right == user {
                    left
                } else {
                    return None;
                };
                is_mattermost_id(peer).then(|| ("direct", peer.to_owned()))
            }),
            _ => None,
        },
    )
}

#[derive(Default)]
struct VisibilityFact {
    version: i64,
    shown: Option<bool>,
    uncertain: Option<String>,
    opened_at: Option<i64>,
}

fn current_fact(tx: &Transaction<'_>, kind: &str, name: &str) -> rusqlite::Result<VisibilityFact> {
    Ok(tx
        .query_row(FACT, [kind, name], |row| {
            Ok(VisibilityFact {
                version: row.get(0)?,
                shown: row.get(1)?,
                uncertain: row.get(2)?,
                opened_at: row.get(3)?,
            })
        })
        .optional()?
        .unwrap_or_default())
}

fn snapshot(tx: &Transaction<'_>, kind: &str, name: &str) -> rusqlite::Result<VisibilityVersion> {
    let fact = current_fact(tx, kind, name)?;
    Ok(VisibilityVersion {
        version: fact.version.to_string(),
        shown: fact.shown,
        uncertain: fact.uncertain,
    })
}

impl AccountHistory {
    pub fn read_visibility_version(
        &mut self,
        team: &str,
        channel: &str,
    ) -> Result<Option<VisibilityVersion>, HistoryError> {
        if !is_mattermost_id(team) || !is_mattermost_id(channel) {
            return Err(HistoryError::InvalidDirectory);
        }
        let user = self.owner.account.user_id().to_owned();
        self.read(|tx| {
            channel_key(tx, team, channel, &user)?
                .map(|(kind, name)| snapshot(tx, kind, &name))
                .transpose()
        })
    }

    pub(crate) fn prepare_visibility_write(
        &mut self,
        team: &str,
        channel: &str,
        desired: bool,
    ) -> Result<Option<VisibilityWrite>, HistoryError> {
        if !is_mattermost_id(team) || !is_mattermost_id(channel) {
            return Err(HistoryError::InvalidDirectory);
        }
        let user = self.owner.account.user_id().to_owned();
        let Some((kind, name)) = self.read(|tx| channel_key(tx, team, channel, &user))? else {
            return Ok(None);
        };
        let reservation_root = self.database.directory.join("visibility-writers");
        directory(&reservation_root).map_err(|_| HistoryError::Storage)?;
        let mut identity = Sha256::new();
        for part in [
            self.owner.account.installation(),
            user.as_str(),
            kind,
            &name,
        ] {
            identity.update(part.as_bytes());
            identity.update([0]);
        }
        // The name is stable across windows and login generations. Keep the empty file
        // so a caller that already opened it always competes for the same inode.
        let file = private_file()
            .create(true)
            .truncate(false)
            .open(reservation_root.join(hex(&identity.finalize())))
            .map_err(|_| HistoryError::Storage)?;
        if !try_exclusive(&file).map_err(|_| HistoryError::Storage)? {
            return Ok(Some(VisibilityWrite::Busy));
        }
        let file = VisibilityReservation(file);
        self.write(|tx| {
            if !channel_key(tx, team, channel, &user)?
                .is_some_and(|(current_kind, current_name)| current_kind == kind && current_name == name)
            {
                return Ok(None);
            }
            let current = snapshot(tx, kind, &name)?;
            let needs_verification = current.uncertain.is_some();
            if desired && current.shown == Some(true) && !needs_verification {
                return Ok(Some(VisibilityWrite::AlreadyShown));
            }
            // Persist uncertainty before allowing a PUT. Process death releases the file,
            // while the marker keeps a later open from trusting the previous true value.
            let marker = tx.query_row(
                "INSERT INTO conversation_visibility(kind,name,version,uncertain) VALUES(?1,?2,0,lower(hex(randomblob(16))))
                 ON CONFLICT(kind,name) DO UPDATE SET uncertain=excluded.uncertain RETURNING uncertain",
                [kind, &name], |row| row.get(0),
            )?;
            Ok(Some(VisibilityWrite::Reserved {
                file, version: current.version, marker, needs_verification,
            }))
        })
    }

    pub fn store_visibility(
        &mut self,
        team: &str,
        channel: &str,
        expected: &str,
        observation: &VisibilityObservation,
    ) -> Result<bool, HistoryError> {
        let version = expected
            .parse::<i64>()
            .ok()
            .filter(|version| *version >= 0 && version.to_string() == expected)
            .ok_or(HistoryError::InvalidDirectory)?;
        // A later GET may report a close after our acknowledged open.
        let closed_with_open_time = !observation.shown && observation.opened_at.is_some();
        if !is_mattermost_id(team)
            || !is_mattermost_id(channel)
            || (observation.standalone_read
                && (observation.opened_at.is_some() || observation.resolve_uncertainty.is_some()))
            || (closed_with_open_time && observation.resolve_uncertainty.is_none())
            || observation
                .opened_at
                .is_some_and(|at| !(0..(1 << 53)).contains(&at))
        {
            return Err(HistoryError::InvalidDirectory);
        }
        let user = self.owner.account.user_id().to_owned();
        self.write(|tx| {
            let Some((kind, name)) = channel_key(tx, team, channel, &user)? else {
                return Ok(false);
            };
            let fact = current_fact(tx, kind, &name)?;
            if fact.version != version {
                // Another signed observation can already confirm the same visibility.
                return Ok(observation.standalone_read
                    && fact.version > version
                    && fact.shown == Some(observation.shown));
            }
            if closed_with_open_time && fact.uncertain != observation.resolve_uncertainty {
                return Ok(false);
            }
            let opened_at = observation.opened_at.filter(|candidate| {
                fact.opened_at.is_none_or(|stored| *candidate >= stored)
            });
            tx.execute(
                UPDATE,
                params![
                    kind,
                    name,
                    next_version(tx)?,
                    observation.shown,
                    opened_at.map(|_| channel),
                    opened_at
                ],
            )?;
            if let Some(marker) = &observation.resolve_uncertainty {
                tx.execute("UPDATE conversation_visibility SET uncertain=NULL WHERE kind=?1 AND name=?2 AND uncertain=?3",params![kind,name,marker])?;
            }
            Ok(true)
        })
    }
}

#[cfg(test)]
mod tests;
