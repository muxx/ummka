use super::{
    AccountHistory, HistoryError, PendingPostFile, pending::PublicationFields,
    server_drafts::matching_fingerprint,
};
use crate::rest::is_mattermost_id;
use rusqlite::{OptionalExtension, Row, Transaction, params};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub adopted: Option<AdoptedDraftContent>,
}

#[derive(Debug, PartialEq, Eq, Deserialize, Serialize)]
pub struct AdoptedDraftContent {
    pub files: Vec<PendingPostFile>,
    #[serde(flatten)]
    pub fields: PublicationFields,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextDraftListEntry {
    pub channel_id: String,
    pub root_id: Option<String>,
    pub message: String,
    pub edited_at: Option<i64>,
    #[serde(skip)]
    pub adopted: Option<AdoptedDraftContent>,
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

const READ: &str =
    "SELECT message, revision, cleared_by_submission, command_pending, adopted_content
    FROM composer_draft WHERE channel_id=?1 AND root_id=?2";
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
    "SELECT draft.channel_id, NULLIF(draft.root_id, ''), draft.message, draft.edited_at, draft.adopted_content
     FROM composer_draft AS draft WHERE (draft.message <> '' OR draft.adopted_content IS NOT NULL) AND ",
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
    "INSERT INTO composer_draft(channel_id, root_id, message, revision, cleared_by_submission, command_pending, edited_at, discarded_server, adopted_content)
    VALUES (?1, ?2, ?3, lower(hex(randomblob(16))), ?4, ?5,
        CASE WHEN ?3 <> '' OR ?7 IS NOT NULL THEN CAST(unixepoch('subsec') * 1000 AS INTEGER) END, ?6, ?7)
    ON CONFLICT(channel_id, root_id) DO UPDATE SET message=excluded.message,
        revision=excluded.revision, cleared_by_submission=excluded.cleared_by_submission,
        command_pending=excluded.command_pending,
        discarded_server=coalesce(excluded.discarded_server, composer_draft.discarded_server),
        adopted_content=CASE WHEN ?8 THEN excluded.adopted_content ELSE composer_draft.adopted_content END,
        edited_at=CASE
            WHEN NOT ?8 AND composer_draft.message=excluded.message THEN composer_draft.edited_at
            WHEN NOT ?8 AND composer_draft.adopted_content IS NOT NULL
                THEN CAST(unixepoch('subsec') * 1000 AS INTEGER)
            ELSE excluded.edited_at END
    RETURNING message, revision, cleared_by_submission, command_pending, adopted_content";

pub(super) fn read_json<T: DeserializeOwned>(
    row: &Row<'_>,
    index: usize,
) -> rusqlite::Result<Option<T>> {
    row.get::<_, Option<String>>(index)?
        .map(|data| {
            serde_json::from_str(&data).map_err(|error| {
                rusqlite::Error::FromSqlConversionFailure(
                    index,
                    rusqlite::types::Type::Text,
                    Box::new(error),
                )
            })
        })
        .transpose()
}

pub(super) fn read_row(row: &Row<'_>) -> rusqlite::Result<ComposerDraft> {
    Ok(ComposerDraft {
        message: row.get(0)?,
        revision: Some(row.get(1)?),
        cleared_by_submission: row.get(2)?,
        command_pending: row.get(3)?,
        adopted: read_json(row, 4)?,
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

pub(crate) fn adopted_file_ids(
    tx: &Transaction<'_>,
    channel: &str,
    root: &str,
) -> rusqlite::Result<Vec<String>> {
    let adopted = tx
        .prepare_cached(
            "SELECT adopted_content FROM composer_draft WHERE channel_id=?1 AND root_id=?2",
        )?
        .query_row([channel, root], |row| {
            read_json::<AdoptedDraftContent>(row, 0)
        })
        .optional()?
        .flatten();
    Ok(adopted
        .into_iter()
        .flat_map(|draft| draft.files.into_iter().map(|file| file.id))
        .collect())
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
                adopted: read_json(row, 4)?,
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

#[derive(Default)]
pub(super) enum DraftContentChange<'a> {
    #[default]
    Keep,
    Adopt(&'a AdoptedDraftContent),
    Clear,
}

#[derive(Default)]
pub(super) struct DraftWrite<'a> {
    pub message: &'a str,
    pub cleared_by_submission: Option<bool>,
    pub command_pending: bool,
    pub discarded: Option<[u8; 32]>,
    pub content: DraftContentChange<'a>,
}

pub(super) fn write_draft(
    tx: &Transaction<'_>,
    channel: &str,
    root: &str,
    write: DraftWrite<'_>,
) -> rusqlite::Result<ComposerDraft> {
    let adopted = match write.content {
        DraftContentChange::Adopt(content) => Some(
            serde_json::to_string(content)
                .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?,
        ),
        _ => None,
    };
    tx.query_row(
        SAVE,
        params![
            channel,
            root,
            write.message,
            write.cleared_by_submission,
            write.command_pending,
            write.discarded.as_ref().map(|bytes| bytes.as_slice()),
            adopted,
            !matches!(write.content, DraftContentChange::Keep),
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
            if current.revision.as_deref() != Some(revision) || current.adopted.is_some() {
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
                matching_fingerprint(tx, channel, root, &current.message, [], None)?
            } else {
                None
            };
            Ok(DraftSave::Saved(write_draft(
                tx,
                channel,
                root,
                DraftWrite {
                    message,
                    cleared_by_submission: cleared,
                    command_pending: pending,
                    discarded,
                    ..DraftWrite::default()
                },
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
                if current.revision.as_deref() != expected_revision
                    && (current.adopted.is_some()
                        || (message.is_empty() && current.revision == empty_revision(tx, channel)?))
                {
                    return Ok(DraftSave::Conflict(current));
                }
                return Ok(DraftSave::Saved(current));
            }
            if current.revision.as_deref() != expected_revision {
                return Ok(DraftSave::Conflict(current));
            }
            let discarded =
                if message.is_empty() && !current.message.is_empty() && current.adopted.is_none() {
                    matching_fingerprint(tx, channel, root, &current.message, [], None)?
                } else {
                    None
                };
            Ok(DraftSave::Saved(write_draft(
                tx,
                channel,
                root,
                DraftWrite {
                    message,
                    cleared_by_submission: (message.is_empty() && current.adopted.is_none())
                        .then_some(false),
                    discarded,
                    ..DraftWrite::default()
                },
            )?))
        })
    }
}

#[cfg(test)]
mod list_tests;
#[cfg(test)]
mod tests;
