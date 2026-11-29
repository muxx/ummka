//! Project one working copy per address from a single history snapshot.
use super::{
    AccountHistory, ComposerDraft, HistoryError,
    drafts::{
        draft, empty_revision, read_row, root_key, text_drafts, validate_revision,
        visible_draft_channel, write_draft,
    },
    has_text,
    server_drafts::{self, ServerDraft, ServerDraftState},
};
use crate::rest::is_mattermost_id;
use rusqlite::{OptionalExtension, Transaction};
use serde::Serialize;
use std::{collections::HashMap, fmt::Write};

const VISIBLE_ADDRESS: &str = concat!(
    "SELECT ",
    visible_draft_channel!(),
    " FROM (SELECT ?2 AS channel_id) AS draft"
);

pub(super) const LIST_SERVER_CONTENT: &str = concat!(
    "SELECT json_remove(draft.payload, '$.metadata'),
        local.revision IS NOT NULL, local.discarded_server
     FROM server_draft AS draft LEFT JOIN composer_draft AS local USING (channel_id, root_id)
     WHERE draft.team_id IN (?1,'') AND ",
    visible_draft_channel!()
);

pub(super) const STORED_LOCAL: &str =
    "SELECT message, revision, cleared_by_submission, command_pending, discarded_server
     FROM composer_draft WHERE channel_id=?1 AND root_id=?2";

const PREVIEW_CHARACTERS: usize = 256;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum WorkingDraftOrigin {
    Empty,
    Local,
    Server,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DraftPreview {
    message: String,
    file_count: usize,
    edited_at: Option<i64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkingDraftSummary {
    channel_id: String,
    root_id: Option<String>,
    origin: WorkingDraftOrigin,
    #[serde(flatten)]
    preview: DraftPreview,
    server_alternative: Option<DraftPreview>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkingDraftDetail {
    origin: WorkingDraftOrigin,
    local: ComposerDraft,
    // With a local or empty origin this is a separate version, never part of the local copy.
    server_draft: Option<ServerDraft>,
    server_version: Option<String>,
}

#[derive(Default)]
pub(crate) struct WorkingDraftFiles {
    pub count: usize,
    pub edited_at: Option<i64>,
    // None means at least one selected source has no server ID.
    pub ready_ids: Option<Vec<String>>,
}

impl WorkingDraftFiles {
    fn compare_ids(&self) -> Option<&[String]> {
        if self.count == 0 {
            Some(&[])
        } else {
            self.ready_ids.as_deref()
        }
    }
}

#[derive(Default)]
struct ListDraft {
    written: bool,
    local_message: String,
    local_edited_at: Option<i64>,
    discarded: Option<Vec<u8>>,
    files: WorkingDraftFiles,
    server: Option<ServerDraft>,
}

type Address = (String, Option<String>);

fn choose(
    local: Option<&str>,
    files: &WorkingDraftFiles,
    discarded: Option<&[u8]>,
    server: Option<&ServerDraft>,
) -> (WorkingDraftOrigin, bool) {
    let current_server =
        server.filter(|row| discarded.is_none_or(|previous| row.fingerprint() != previous));
    let origin = if files.count != 0 || local.is_some_and(|message| !message.is_empty()) {
        WorkingDraftOrigin::Local
    } else if local.is_none() && current_server.is_some() {
        WorkingDraftOrigin::Server
    } else {
        WorkingDraftOrigin::Empty
    };
    let include_server = current_server.is_some_and(|row| {
        origin != WorkingDraftOrigin::Local
            || !files.compare_ids().is_some_and(|ids| {
                row.matches_local(local.unwrap_or_default(), ids.iter().map(String::as_str))
            })
    });
    (origin, include_server)
}

fn preview(message: &str, count: usize, edited_at: Option<i64>) -> DraftPreview {
    DraftPreview {
        message: message.chars().take(PREVIEW_CHARACTERS).collect(),
        file_count: count,
        edited_at,
    }
}

fn server_preview(draft: &ServerDraft) -> DraftPreview {
    preview(&draft.message, draft.file_ids.len(), Some(draft.update_at))
}

fn fingerprint_id(bytes: &[u8; 32]) -> String {
    let mut result = String::with_capacity(64);
    for byte in bytes {
        write!(result, "{byte:02x}").expect("hex bytes fit in a string");
    }
    result
}

pub(crate) fn working_server_state(
    tx: &Transaction<'_>,
    team: &str,
) -> rusqlite::Result<ServerDraftState> {
    server_drafts::state(tx, team)
}

pub(crate) fn working_address_visible(
    tx: &Transaction<'_>,
    team: &str,
    channel: &str,
) -> rusqlite::Result<bool> {
    tx.prepare_cached(VISIBLE_ADDRESS)?
        .query_row([team, channel], |row| row.get(0))
}

pub(crate) fn working_draft(
    tx: &Transaction<'_>,
    team: &str,
    channel: &str,
    root: Option<&str>,
    files: &WorkingDraftFiles,
    server_state: ServerDraftState,
) -> rusqlite::Result<WorkingDraftDetail> {
    let root = root.unwrap_or_default();
    let stored = tx
        .prepare_cached(STORED_LOCAL)?
        .query_row([channel, root], |row| {
            Ok((read_row(row)?, row.get::<_, Option<Vec<u8>>>(4)?))
        })
        .optional()?;
    let server = if server_state == ServerDraftState::Available {
        server_drafts::addressed(tx, team, channel, root)?
    } else {
        None
    };
    let (origin, include_server) = choose(
        stored.as_ref().map(|(local, _)| local.message.as_str()),
        files,
        stored
            .as_ref()
            .and_then(|(_, discarded)| discarded.as_deref()),
        server.as_ref(),
    );
    let local = match stored {
        Some((local, _)) => local,
        None => ComposerDraft {
            revision: empty_revision(tx, channel)?,
            ..ComposerDraft::default()
        },
    };
    let server_draft = server.filter(|_| include_server);
    let server_version = server_draft
        .as_ref()
        .map(|row| fingerprint_id(&row.fingerprint()));
    Ok(WorkingDraftDetail {
        local,
        origin,
        server_draft,
        server_version,
    })
}

impl AccountHistory {
    pub(crate) fn clear_working_server_draft(
        &mut self,
        team: &str,
        channel: &str,
        root: Option<&str>,
        expected_local_revision: Option<&str>,
        server_version: &str,
    ) -> Result<bool, HistoryError> {
        let root = root_key(channel, root)?;
        if !is_mattermost_id(team)
            || server_version.len() != 64
            || !server_version
                .bytes()
                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        {
            return Err(HistoryError::InvalidDraft);
        }
        if let Some(revision) = expected_local_revision {
            validate_revision(revision)?;
        }
        self.write(|tx| {
            if server_drafts::state(tx, team)? != ServerDraftState::Available {
                return Ok(false);
            }
            let Some(server) = server_drafts::addressed(tx, team, channel, root)? else {
                return Ok(false);
            };
            let current = draft(tx, channel, root)?;
            let fingerprint = server.fingerprint();
            if current.revision.as_deref() != expected_local_revision
                || !current.message.is_empty()
                || current.command_pending
                || fingerprint_id(&fingerprint) != server_version
            {
                return Ok(false);
            }
            write_draft(tx, channel, root, "", Some(false), false, Some(fingerprint))?;
            Ok(true)
        })
    }
}

pub(crate) fn working_drafts(
    tx: &Transaction<'_>,
    team: &str,
    files: impl IntoIterator<Item = (Address, WorkingDraftFiles)>,
    server_state: ServerDraftState,
) -> rusqlite::Result<Vec<WorkingDraftSummary>> {
    let mut drafts: HashMap<_, _> = text_drafts(tx, team)?
        .into_iter()
        .map(|text| {
            (
                (text.channel_id, text.root_id),
                ListDraft {
                    written: true,
                    local_message: text.message,
                    local_edited_at: text.edited_at,
                    ..ListDraft::default()
                },
            )
        })
        .collect();
    for (address, files) in files {
        drafts.entry(address).or_default().files = files;
    }
    if server_state == ServerDraftState::Available {
        let mut list = tx.prepare_cached(LIST_SERVER_CONTENT)?;
        let mut rows = list.query([team])?;
        while let Some(row) = rows.next()? {
            let server = server_drafts::row_draft(row)?;
            let address = (server.channel_id.clone(), server.root_id.clone());
            let entry = drafts.entry(address).or_default();
            entry.written = row.get(1)?;
            entry.discarded = row.get(2)?;
            entry.server = Some(server);
        }
    }
    let mut summaries: Vec<_> = drafts
        .into_iter()
        .filter_map(|((channel_id, root_id), draft)| {
            let (origin, include_server) = choose(
                draft.written.then_some(draft.local_message.as_str()),
                &draft.files,
                draft.discarded.as_deref(),
                draft.server.as_ref(),
            );
            let server = draft.server.filter(|_| include_server);
            let server_has_content = server
                .as_ref()
                .is_some_and(|row| has_text(&row.message) || !row.file_ids.is_empty());
            if !has_text(&draft.local_message) && draft.files.count == 0 && !server_has_content {
                return None;
            }
            let server_alternative = server
                .as_ref()
                .filter(|_| origin != WorkingDraftOrigin::Server)
                .map(server_preview);
            let preview = match origin {
                WorkingDraftOrigin::Server => server_preview(server.as_ref()?),
                WorkingDraftOrigin::Local => preview(
                    &draft.local_message,
                    draft.files.count,
                    draft.local_edited_at.max(draft.files.edited_at),
                ),
                WorkingDraftOrigin::Empty => preview("", 0, None),
            };
            Some(WorkingDraftSummary {
                channel_id,
                root_id,
                origin,
                preview,
                server_alternative,
            })
        })
        .collect();
    summaries.sort_unstable_by(|left, right| {
        let time = |entry: &WorkingDraftSummary| {
            if entry.origin == WorkingDraftOrigin::Empty {
                entry
                    .server_alternative
                    .as_ref()
                    .and_then(|preview| preview.edited_at)
            } else {
                entry.preview.edited_at
            }
        };
        time(right)
            .cmp(&time(left))
            .then_with(|| left.channel_id.cmp(&right.channel_id))
            .then_with(|| left.root_id.cmp(&right.root_id))
    });
    Ok(summaries)
}
