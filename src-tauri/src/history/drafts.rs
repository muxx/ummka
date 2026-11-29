use super::{AccountHistory, HistoryError, server_drafts::matching_fingerprint};
use crate::rest::is_mattermost_id;
use rusqlite::{OptionalExtension, Row, Transaction, params};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ComposerDraft {
    pub message: String,
    pub revision: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cleared_by_submission: Option<bool>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub command_pending: bool,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextDraftListEntry {
    pub channel_id: String,
    pub root_id: Option<String>,
    pub message: String,
    pub edited_at: Option<i64>,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", content = "draft", rename_all = "camelCase")]
pub enum DraftSave {
    Saved(ComposerDraft),
    Conflict(ComposerDraft),
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DraftCommandAction {
    Start,
    Restart,
    Complete,
    Release,
}

const READ: &str = "SELECT message, revision, cleared_by_submission, command_pending FROM composer_draft WHERE channel_id=?1 AND root_id=?2";
macro_rules! visible_draft_channel {
    () => {
        "EXISTS (SELECT 1 FROM joined_team WHERE team_id = ?1)
        AND NOT EXISTS (
            SELECT 1 FROM channel_membership_change AS membership
            WHERE membership.channel_id = draft.channel_id AND membership.departed = 1
        )
        AND (
            EXISTS (
                SELECT 1 FROM sidebar_channel AS channel
                JOIN sidebar_team AS sidebar USING (team_id)
                WHERE channel.team_id = ?1 AND channel.channel_id = draft.channel_id
                    AND channel.kind IN ('O', 'P') AND channel.delete_at = 0 AND sidebar.published = 1
            )
            OR EXISTS (
                SELECT 1 FROM sidebar_channel AS channel
                JOIN sidebar_team AS sidebar USING (team_id)
                JOIN joined_team AS team USING (team_id)
                WHERE channel.channel_id = draft.channel_id
                    AND channel.kind IN ('D', 'G') AND channel.delete_at = 0 AND sidebar.published = 1
            )
        )"
    };
}

pub(super) use visible_draft_channel;

const LIST_TEXT_DRAFTS: &str = concat!(
    "SELECT draft.channel_id, NULLIF(draft.root_id, ''), draft.message, draft.edited_at
     FROM composer_draft AS draft WHERE draft.message <> '' AND ",
    visible_draft_channel!(),
    " ORDER BY draft.edited_at DESC, draft.channel_id, draft.root_id"
);

const FILE_DRAFT_CHANNELS: &str = concat!(
    "SELECT draft.channel_id, membership.departed, membership.empty_revision, ",
    visible_draft_channel!(),
    " FROM (SELECT value AS channel_id FROM json_each(?2)) AS draft
       LEFT JOIN channel_membership_change AS membership USING (channel_id)"
);
const SAVE: &str =
    "INSERT INTO composer_draft(channel_id, root_id, message, revision, cleared_by_submission, command_pending, edited_at, discarded_server)
    VALUES (?1, ?2, ?3, lower(hex(randomblob(16))), ?4, ?5,
        CASE WHEN ?3 <> '' THEN CAST(unixepoch('subsec') * 1000 AS INTEGER) END, ?6)
    ON CONFLICT(channel_id, root_id) DO UPDATE SET message=excluded.message,
        revision=excluded.revision, cleared_by_submission=excluded.cleared_by_submission,
        command_pending=excluded.command_pending,
        discarded_server=coalesce(excluded.discarded_server, composer_draft.discarded_server),
        edited_at=CASE WHEN composer_draft.message=excluded.message
            THEN composer_draft.edited_at ELSE excluded.edited_at END
    RETURNING message, revision, cleared_by_submission, command_pending";

pub(super) fn read_row(row: &Row<'_>) -> rusqlite::Result<ComposerDraft> {
    Ok(ComposerDraft {
        message: row.get(0)?,
        revision: Some(row.get(1)?),
        cleared_by_submission: row.get(2)?,
        command_pending: row.get(3)?,
    })
}

pub(super) fn draft(
    tx: &Transaction<'_>,
    channel: &str,
    root: &str,
) -> rusqlite::Result<ComposerDraft> {
    if let Some(stored) = tx.query_row(READ, [channel, root], read_row).optional()? {
        return Ok(stored);
    }
    Ok(ComposerDraft {
        revision: empty_revision(tx, channel)?,
        ..ComposerDraft::default()
    })
}

pub(super) fn empty_revision(
    tx: &Transaction<'_>,
    channel: &str,
) -> rusqlite::Result<Option<String>> {
    Ok(tx
        .query_row(
            "SELECT empty_revision FROM channel_membership_change WHERE channel_id=?1",
            [channel],
            |row| row.get(0),
        )
        .optional()?
        .flatten())
}

/// The empty text revision rotates on each confirmed membership transition.
#[derive(Debug, Eq, PartialEq)]
pub(crate) enum DraftMembership {
    Active(Option<String>),
    Departed,
}

impl DraftMembership {
    fn from_row(row: &Row<'_>, departed: usize, revision: usize) -> rusqlite::Result<Self> {
        if row.get::<_, Option<bool>>(departed)?.unwrap_or(false) {
            Ok(Self::Departed)
        } else {
            Ok(Self::Active(row.get(revision)?))
        }
    }
}

pub(crate) fn draft_membership(
    tx: &Transaction<'_>,
    channel: &str,
) -> rusqlite::Result<DraftMembership> {
    Ok(tx
        .prepare_cached(
            "SELECT departed, empty_revision FROM channel_membership_change WHERE channel_id=?1",
        )?
        .query_row([channel], |row| DraftMembership::from_row(row, 0, 1))
        .optional()?
        .unwrap_or(DraftMembership::Active(None)))
}

pub(crate) fn file_draft_channels(
    tx: &Transaction<'_>,
    team: &str,
    channels: &str,
) -> rusqlite::Result<HashMap<String, (DraftMembership, bool)>> {
    tx.prepare_cached(FILE_DRAFT_CHANNELS)?
        .query_map([team, channels], |row| {
            Ok((
                row.get(0)?,
                (DraftMembership::from_row(row, 1, 2)?, row.get(3)?),
            ))
        })?
        .collect()
}

pub(crate) fn text_drafts(
    tx: &Transaction<'_>,
    team: &str,
) -> rusqlite::Result<Vec<TextDraftListEntry>> {
    tx.prepare_cached(LIST_TEXT_DRAFTS)?
        .query_map([team], |row| {
            Ok(TextDraftListEntry {
                channel_id: row.get(0)?,
                root_id: row.get(1)?,
                message: row.get(2)?,
                edited_at: row.get(3)?,
            })
        })?
        .collect()
}

pub(super) fn root_key<'a>(channel: &str, root: Option<&'a str>) -> Result<&'a str, HistoryError> {
    if !is_mattermost_id(channel) || root.is_some_and(|id| !is_mattermost_id(id)) {
        return Err(HistoryError::InvalidDraft);
    }
    Ok(root.unwrap_or(""))
}

pub(super) fn validate_revision(revision: &str) -> Result<(), HistoryError> {
    if revision.len() == 32
        && revision
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
    {
        Ok(())
    } else {
        Err(HistoryError::InvalidDraft)
    }
}

pub(super) fn write_draft(
    tx: &Transaction<'_>,
    channel: &str,
    root: &str,
    message: &str,
    cleared_by_submission: Option<bool>,
    command_pending: bool,
    discarded: Option<[u8; 32]>,
) -> rusqlite::Result<ComposerDraft> {
    tx.query_row(
        SAVE,
        params![
            channel,
            root,
            message,
            cleared_by_submission,
            command_pending,
            discarded.as_ref().map(|bytes| bytes.as_slice())
        ],
        read_row,
    )
}

impl AccountHistory {
    /// Read the visible text drafts in one snapshot, with undated drafts after dated ones.
    pub fn read_text_drafts(
        &mut self,
        team: &str,
    ) -> Result<Vec<TextDraftListEntry>, HistoryError> {
        if !is_mattermost_id(team) {
            return Err(HistoryError::InvalidDirectory);
        }
        self.read(|tx| text_drafts(tx, team))
    }

    pub fn read_draft(
        &mut self,
        channel: &str,
        root: Option<&str>,
    ) -> Result<ComposerDraft, HistoryError> {
        let root = root_key(channel, root)?;
        self.read(|tx| draft(tx, channel, root))
    }

    /// Only a successful Start permits a network call. Each transition rotates the revision.
    pub fn transition_draft_command(
        &mut self,
        channel: &str,
        root: Option<&str>,
        revision: &str,
        action: DraftCommandAction,
    ) -> Result<DraftSave, HistoryError> {
        let root = root_key(channel, root)?;
        validate_revision(revision)?;
        self.write(|tx| {
            let current = draft(tx, channel, root)?;
            if current.revision.as_deref() != Some(revision) {
                return Ok(DraftSave::Conflict(current));
            }
            let (message, cleared, pending) = match action {
                DraftCommandAction::Start
                    if !current.command_pending && current.message.starts_with('/') =>
                {
                    (current.message.as_str(), None, true)
                }
                DraftCommandAction::Restart if current.command_pending => {
                    (current.message.as_str(), None, true)
                }
                DraftCommandAction::Complete if current.command_pending => ("", Some(true), false),
                DraftCommandAction::Release if current.command_pending => {
                    (current.message.as_str(), None, false)
                }
                _ => return Ok(DraftSave::Conflict(current)),
            };
            let discarded = if matches!(action, DraftCommandAction::Complete) {
                matching_fingerprint(tx, channel, root, &current.message, [])?
            } else {
                None
            };
            Ok(DraftSave::Saved(write_draft(
                tx, channel, root, message, cleared, pending, discarded,
            )?))
        })
    }

    pub fn save_draft(
        &mut self,
        channel: &str,
        root: Option<&str>,
        expected_revision: Option<&str>,
        message: &str,
    ) -> Result<DraftSave, HistoryError> {
        let root = root_key(channel, root)?;
        if let Some(revision) = expected_revision {
            validate_revision(revision)?;
        }
        // An immediate transaction serializes the comparison and update across app windows.
        self.write(|tx| {
            let current = draft(tx, channel, root)?;
            if super::departure::is_departed(tx, channel)? {
                return Ok(DraftSave::Conflict(current));
            }
            if current.revision.is_some() && current.message == message {
                // This empty revision is the new starting point after rejoining, not a saved edit.
                if message.is_empty()
                    && current.revision.as_deref() != expected_revision
                    && current.revision == empty_revision(tx, channel)?
                {
                    return Ok(DraftSave::Conflict(current));
                }
                return Ok(DraftSave::Saved(current));
            }
            if current.revision.as_deref() != expected_revision {
                return Ok(DraftSave::Conflict(current));
            }
            let discarded = if message.is_empty() && !current.message.is_empty() {
                matching_fingerprint(tx, channel, root, &current.message, [])?
            } else {
                None
            };
            Ok(DraftSave::Saved(write_draft(
                tx,
                channel,
                root,
                message,
                message.is_empty().then_some(false),
                false,
                discarded,
            )?))
        })
    }
}

#[cfg(test)]
mod list_tests;
#[cfg(test)]
mod tests;
