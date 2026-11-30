//! A local, account-scoped view of stored text and the window's file selection.
use super::{
    DraftAddress, DraftFilesError, DraftSelection, SelectedDraftFiles, SelectedFileSummary,
    Session, WorkspaceState, account, with_workspace,
};
use crate::{
    history::{TextDraftListEntry, file_draft_channels, has_text, text_drafts},
    rest::is_mattermost_id,
    sessions::AccountSessions,
};
use rusqlite::Transaction;
use serde::Serialize;
use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
};
use tauri::{Manager, ResourceId, Runtime, Webview};

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DraftCollectionEntry {
    channel_id: String,
    root_id: Option<String>,
    message: String,
    edited_at: Option<i64>,
    files: Vec<CollectionFile>,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
struct CollectionFile {
    name: Option<String>,
    size: Option<String>,
}

impl From<SelectedFileSummary> for CollectionFile {
    fn from(file: SelectedFileSummary) -> Self {
        Self {
            name: Some(file.name),
            size: file.size.map(|size| size.to_string()),
        }
    }
}

#[tauri::command]
pub(crate) async fn read_draft_collection<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    team_id: String,
    workspace: Option<ResourceId>,
) -> Result<Vec<DraftCollectionEntry>, DraftFilesError> {
    let account = account(&webview, rid)?;
    read_collection(
        &account,
        &webview.state::<AccountSessions>(),
        team_id,
        workspace,
    )
    .await
}

pub(super) async fn read_collection(
    account: &Arc<Session>,
    sessions: &AccountSessions,
    team: String,
    workspace: Option<ResourceId>,
) -> Result<Vec<DraftCollectionEntry>, DraftFilesError> {
    if !is_mattermost_id(&team) {
        return Err(DraftFilesError::InvalidDraft);
    }
    read_draft_snapshot(account, sessions, workspace, move |tx, state| {
        let texts = text_drafts(tx, &team)?;
        let files = match state {
            Some(state) => selected(tx, &team, state, |draft, selection| {
                selection.summary(draft)
            })?,
            None => Vec::new(),
        };
        Ok(merge(texts, files))
    })
    .await
}

pub(super) async fn read_draft_snapshot<T: Send + 'static>(
    account: &Arc<Session>,
    sessions: &AccountSessions,
    workspace: Option<ResourceId>,
    read: impl FnOnce(&Transaction<'_>, Option<&mut WorkspaceState>) -> rusqlite::Result<T>
    + Send
    + 'static,
) -> Result<T, DraftFilesError> {
    let connection = account.clone();
    account
        .with_history(sessions, move |history| {
            let Some(workspace) = workspace else {
                return Ok(Ok(history.read(|tx| read(tx, None))?));
            };
            match with_workspace(&connection, workspace, |owner| {
                // Stage takes these locks in the same order. No file changes can
                // interleave while SQLite takes its read snapshot of texts and rights.
                let mut state = owner.state.lock().unwrap();
                Ok(Ok(history.read(|tx| read(tx, Some(&mut state)))?))
            }) {
                Ok(result) => result,
                Err(error) => Ok(Err(error)),
            }
        })
        .await
        .map_err(DraftFilesError::from)?
}

pub(super) fn selected<T>(
    tx: &Transaction<'_>,
    team: &str,
    state: &mut WorkspaceState,
    mut project: impl FnMut(&DraftAddress, &DraftSelection) -> T,
) -> rusqlite::Result<Vec<T>> {
    let candidates: HashSet<&str> = state
        .drafts
        .keys()
        .filter(|draft| draft.edit.is_none())
        .map(|draft| draft.channel_id.as_str())
        .collect();
    if candidates.is_empty() {
        return Ok(Vec::new());
    }
    // All values are validated Mattermost IDs. JSON avoids a SQL variable per address.
    let candidates = serde_json::to_string(&candidates).expect("channel IDs serialize as strings");
    let channels = file_draft_channels(tx, team, &candidates)?;
    let mut files = Vec::new();
    state.drafts.retain(|draft, selection| {
        if draft.edit.is_some() {
            return true;
        }
        let (membership, visible) = &channels[&draft.channel_id];
        if !selection.is_current(membership) {
            selection.cancel();
            return false;
        }
        if *visible {
            files.push(project(draft, selection));
        }
        true
    });
    Ok(files)
}

fn merge(
    texts: Vec<TextDraftListEntry>,
    files: Vec<SelectedDraftFiles>,
) -> Vec<DraftCollectionEntry> {
    let mut by_address: HashMap<_, _> = texts
        .into_iter()
        .map(|text| {
            (
                (text.channel_id, text.root_id),
                (
                    text.message,
                    text.edited_at,
                    text.adopted
                        .into_iter()
                        .flat_map(|adopted| adopted.files)
                        .map(|file| CollectionFile {
                            name: file.name,
                            size: file.size.map(|size| size.to_string()),
                        })
                        .collect::<Vec<_>>(),
                ),
            )
        })
        .collect();
    for selected in files {
        let entry = by_address
            .entry((selected.channel_id, selected.root_id))
            .or_default();
        entry.1 = entry.1.max(Some(selected.edited_at));
        entry
            .2
            .extend(selected.files.into_iter().map(CollectionFile::from));
    }
    let mut rows: Vec<_> = by_address
        .into_iter()
        .filter(|(_, (message, _, files))| has_text(message) || !files.is_empty())
        .map(
            |((channel_id, root_id), (message, edited_at, files))| DraftCollectionEntry {
                channel_id,
                root_id,
                message,
                edited_at,
                files,
            },
        )
        .collect();
    rows.sort_unstable_by(|left, right| {
        right
            .edited_at
            .cmp(&left.edited_at)
            .then_with(|| left.channel_id.cmp(&right.channel_id))
            .then_with(|| left.root_id.cmp(&right.root_id))
    });
    rows
}
