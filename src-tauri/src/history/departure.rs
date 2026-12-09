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
    WHERE channel_id=?1 AND team_id=?2 AND pending=?3 AND (observed_member IS NULL OR observed_member=?4) RETURNING departed, departed_team";
const SET_DEPARTED: &str = "UPDATE channel_membership_change
    SET departed=1, departed_team=team_id,
        departed_order=?2, empty_revision=lower(hex(randomblob(16))) WHERE channel_id=?1";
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

/// Retire server operations from before the join. Only a completed local
/// departure has an empty editor revision to renew after purging drafts.
pub(super) fn restore_membership(
    tx: &Transaction<'_>,
    channel: &str,
    observed: Option<i64>,
) -> rusqlite::Result<()> {
    let restricted = tx.execute(
        "DELETE FROM permalink_restriction WHERE channel_id=?1 AND post_id=''",
        [channel],
    )? != 0;
    let restored = tx.execute(
        "UPDATE channel_membership_change SET departed=0,departed_team=NULL,departed_order=NULL,
            empty_revision=CASE WHEN departed=1 THEN lower(hex(randomblob(16))) ELSE empty_revision END
         WHERE channel_id=?1 AND (departed=1 OR departed_order IS NOT NULL)",
        [channel],
    )?;
    if restored != 0 || restricted {
        posts::advance_membership_at(tx, channel, observed)?;
    }
    Ok(())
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

pub(super) fn joined_permalink_team(
    tx: &Transaction<'_>,
    channel: Option<&str>,
    name: &str,
) -> rusqlite::Result<Option<String>> {
    tx.prepare_cached(
        "SELECT team_id FROM joined_team WHERE team_id=coalesce(
            (SELECT team_id FROM channel_team_observation WHERE channel_id=?1),
            (SELECT team_id FROM joined_team WHERE name=?2))",
    )?
    .query_row(params![channel, name], |row| row.get(0))
    .optional()
}

impl AccountHistory {
    pub(crate) fn begin_permalink_rejoin(
        &mut self,
        team_name: &str,
        channel: &str,
    ) -> Result<Option<ChannelMembershipUpdate>, HistoryError> {
        if !is_mattermost_id(channel) {
            return Err(HistoryError::InvalidDirectory);
        }
        let reservation =
            self.database
                .access(&self.owner, TransactionBehavior::Immediate, |tx| {
                    let restricted = tx.prepare_cached(
                "SELECT 1 FROM channel_membership_change WHERE channel_id=?1 AND departed=1
                 UNION ALL SELECT 1 FROM permalink_restriction WHERE channel_id=?1 AND post_id=''"
            )?.exists([channel])?;
                    if !restricted {
                        return Ok(None);
                    }
                    let Some(team) = joined_permalink_team(tx, Some(channel), team_name)? else {
                        return Ok(None);
                    };
                    tx.execute(
                "INSERT OR IGNORE INTO channel_membership_change(channel_id,team_id) VALUES(?1,?2)",
                params![channel, team],
            )?;
                    let attempt = tx
                        .query_row(BEGIN, params![team, channel], |row| row.get(0))
                        .optional()?;
                    Ok(attempt.map(|attempt| (team, attempt)))
                })?;
        Ok(reservation.map(|(team, attempt)| ChannelMembershipUpdate {
            owner: self.owner.clone(),
            channel: channel.to_owned(),
            team,
            attempt,
        }))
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
                    |row| Ok((row.get::<_, bool>(0)?, row.get::<_, Option<String>>(1)?)),
                )
                .optional()?;
            let Some((was_departed, departed_team)) = prior else {
                return Ok(false);
            };
            if member {
                restore_membership(tx, channel, None)?;
                if was_departed {
                    tx.execute(INVALIDATE_SIDEBAR, params![team, false, channel])?;
                }
                return Ok(true);
            }
            if was_departed && departed_team.as_ref() == Some(team) {
                return Ok(true);
            }
            let order = posts::advance_membership_revision(tx, channel)?;
            tx.execute(SET_DEPARTED, params![channel, order])?;
            tx.execute(INVALIDATE_SIDEBAR, params![team, true, channel])?;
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
            Ok(true)
        })
    }
}
