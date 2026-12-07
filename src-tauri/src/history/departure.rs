use super::{AccountHistory, HistoryError, HistoryOwner, posts};
use crate::rest::is_mattermost_id;
use rusqlite::{OptionalExtension, Transaction, TransactionBehavior, params};

/// Bound to one login, team, channel and attempt. Reusable after a failed SQLite commit.
pub struct ChannelMembershipUpdate {
    owner: HistoryOwner,
    team: String,
    channel: String,
    attempt: [u8; 16],
}

const BEGIN: &str = "INSERT INTO channel_membership_change(channel_id,team_id,pending)
    SELECT ?2,?1,randomblob(16) WHERE
        EXISTS(SELECT 1 FROM sidebar_channel WHERE team_id=?1 AND channel_id=?2 AND kind IN ('O','P'))
        OR EXISTS(SELECT 1 FROM channel_membership_change WHERE team_id=?1 AND channel_id=?2)
    ON CONFLICT(channel_id) DO UPDATE SET pending=excluded.pending, observed_member=NULL
    WHERE team_id=excluded.team_id RETURNING pending";

const TAKE_UPDATE: &str = "UPDATE channel_membership_change SET pending=NULL
    WHERE channel_id=?1 AND team_id=?2 AND pending=?3 AND (observed_member IS NULL OR observed_member=?4) RETURNING departed";
const SET_DEPARTED: &str = "UPDATE channel_membership_change
    SET departed=?2, empty_revision=lower(hex(randomblob(16))) WHERE channel_id=?1";
const INVALIDATE_SIDEBAR: &str = "UPDATE sidebar_team SET pending=NULL,
    selection_version=CASE WHEN ?2 AND selected_channel=?3 THEN lower(hex(randomblob(16))) ELSE selection_version END,
    selected_channel=CASE WHEN ?2 AND selected_channel=?3 THEN NULL ELSE selected_channel END
    WHERE team_id=?1";

pub(super) const REMOVE_POSTS: &str = "DELETE FROM history_post WHERE channel_id=?1";
pub(super) const REMOVE_WINDOWS: &str = "DELETE FROM history_window WHERE channel_id=?1";

pub(super) fn is_departed(tx: &Transaction<'_>, channel: &str) -> rusqlite::Result<bool> {
    tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM channel_membership_change WHERE channel_id=?1 AND departed=1)",
        [channel],
        |row| row.get(0),
    )
}

fn check_channel_team(tx: &Transaction<'_>, team: &str, channel: &str) -> Result<(), HistoryError> {
    if tx
        .prepare_cached(
            "SELECT 1 FROM channel_team_observation WHERE channel_id=?2 AND team_id<>?1",
        )?
        .exists(params![team, channel])?
    {
        return Err(HistoryError::InvalidDirectory);
    }
    Ok(())
}

impl AccountHistory {
    pub(crate) fn begin_permalink_rejoin(
        &mut self,
        team_name: &str,
        channel: &str,
    ) -> Result<Option<ChannelMembershipUpdate>, HistoryError> {
        let team =
            self.database
                .access(&self.owner, TransactionBehavior::Immediate, |tx| {
                    let team: Option<String> = tx
                        .query_row(
                            "SELECT team_id FROM joined_team WHERE name=?1",
                            [team_name],
                            |r| r.get(0),
                        )
                        .optional()?;
                    let Some(team) = team else {
                        return Ok(None);
                    };
                    check_channel_team(tx, &team, channel)?;
                    let restricted = tx.prepare_cached(
                "SELECT 1 FROM channel_membership_change WHERE channel_id=?1 AND departed=1
                 UNION ALL SELECT 1 FROM permalink_restriction WHERE channel_id=?1 AND post_id=''"
            )?.exists([channel])?;
                    if !restricted {
                        return Ok(None);
                    }
                    tx.execute(
                        "INSERT OR IGNORE INTO channel_membership_change(channel_id,team_id)
                        VALUES(?1,?2)",
                        params![channel, team],
                    )?;
                    Ok(Some(team))
                })?;
        match team {
            Some(team) => self.begin_channel_membership_update(&team, channel),
            None => Ok(None),
        }
    }

    /// Reserve a local update before changing or verifying membership in a known O/P channel.
    pub fn begin_channel_membership_update(
        &mut self,
        team: &str,
        channel: &str,
    ) -> Result<Option<ChannelMembershipUpdate>, HistoryError> {
        if !is_mattermost_id(team) || !is_mattermost_id(channel) {
            return Err(HistoryError::InvalidDirectory);
        }
        let attempt = self
            .database
            .access(&self.owner, TransactionBehavior::Immediate, |tx| {
                check_channel_team(tx, team, channel)?;
                Ok(tx
                    .query_row(BEGIN, [team, channel], |r| r.get(0))
                    .optional()?)
            })?;
        Ok(attempt.map(|attempt| ChannelMembershipUpdate {
            owner: self.owner.clone(),
            team: team.to_owned(),
            channel: channel.to_owned(),
            attempt,
        }))
    }

    /// Apply confirmed membership once. A newer attempt or login supersedes this observation.
    pub fn finish_channel_membership_update(
        &mut self,
        update: &ChannelMembershipUpdate,
        member: bool,
    ) -> Result<bool, HistoryError> {
        if self.owner != update.owner {
            return Err(HistoryError::StaleOwner);
        }
        let channel = &update.channel;
        let team = &update.team;
        self.write(|tx| {
            let prior = tx
                .query_row(
                    TAKE_UPDATE,
                    params![channel, team, update.attempt, member],
                    |row| row.get::<_, bool>(0),
                )
                .optional()?;
            let Some(was_departed) = prior else {
                return Ok(false);
            };
            if member {
                tx.execute(
                    "DELETE FROM permalink_restriction WHERE channel_id=?1 AND post_id=''",
                    [channel],
                )?;
            }
            let departed = !member;
            if was_departed == departed {
                return Ok(true);
            }
            tx.execute(SET_DEPARTED, params![channel, departed])?;
            posts::advance_deletion_revision(tx, channel)?;
            tx.execute(INVALIDATE_SIDEBAR, params![team, departed, channel])?;
            if departed {
                tx.execute(
                    "DELETE FROM sidebar_channel WHERE team_id=?1 AND channel_id=?2",
                    [team, channel],
                )?;
                tx.execute(REMOVE_WINDOWS, [channel])?;
                tx.execute(REMOVE_POSTS, [channel])?;
                tx.execute(
                    "DELETE FROM history_body_access WHERE channel_id=?1",
                    [channel],
                )?;
                tx.execute(
                    "DELETE FROM signed_post_access WHERE channel_id=?1",
                    [channel],
                )?;
                tx.execute("DELETE FROM history_access WHERE channel_id=?1", [channel])?;
                tx.execute("DELETE FROM composer_draft WHERE channel_id=?1", [channel])?;
                tx.execute("DELETE FROM server_draft WHERE channel_id=?1", [channel])?;
                tx.execute("DELETE FROM pending_post WHERE channel_id=?1", [channel])?;
            }
            Ok(true)
        })
    }
}
