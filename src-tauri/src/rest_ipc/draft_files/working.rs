use super::{
    DraftAddress, DraftFilesError, DraftSelection, EntryState, MAX_FILES, Session, Workspace,
    WorkspaceState, account,
    bridge::FileSnapshot,
    collection::{read_draft_snapshot, selected},
    edit_time, with_workspace,
};
use crate::{
    history::{
        AccountHistory, HistoryError, ServerDraftState, SidebarChannel, draft_membership,
        working_drafts::{
            WorkingDraftChange, WorkingDraftDetail, WorkingDraftFiles, WorkingDraftRevision,
            WorkingDraftSummary, WorkingDraftWrite, working_address_visible, working_draft,
            working_drafts, working_server_state,
        },
    },
    rest::is_mattermost_id,
    rest_ipc::{exchange::ExchangeError, server_drafts::DraftAddress as ReadAddress},
    sessions::AccountSessions,
};
use rusqlite::Transaction;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tauri::{Manager, ResourceId, Runtime, Webview};
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct DraftWriteRequest {
    team_id: String,
    address: ReadAddress,
    expected_local_revision: Option<String>,
    selected: Vec<Uuid>,
    change: DraftChange,
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum DraftChange {
    AdoptServer { server_version: String },
    DiscardLocal,
    RemoveRetainedFile { file_id: String },
}

#[derive(Serialize)]
pub(crate) struct DraftWriteResult {
    #[serde(flatten)]
    pub(super) change: WorkingDraftWrite,
    #[serde(skip_serializing_if = "Option::is_none")]
    files: Option<Vec<FileSnapshot>>,
}

#[tauri::command]
pub(crate) async fn change_working_draft<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    workspace: ResourceId,
    request: DraftWriteRequest,
) -> Result<DraftWriteResult, DraftFilesError> {
    let account = account(&webview, rid)?;
    write_in_workspace(
        &account,
        &webview.state::<AccountSessions>(),
        workspace,
        request,
    )
    .await
}

async fn write_in_workspace(
    account: &Arc<Session>,
    sessions: &AccountSessions,
    workspace: ResourceId,
    request: DraftWriteRequest,
) -> Result<DraftWriteResult, DraftFilesError> {
    let address = DraftAddress::new(
        request.address.channel_id.clone(),
        request.address.root_id.clone(),
    )?;
    if request.selected.len() > MAX_FILES {
        return Err(DraftFilesError::InvalidDraft);
    }
    let connection = account.clone();
    account
        .with_history(sessions, move |history| {
            Ok(with_workspace(&connection, workspace, |owner| {
                write_owned_draft(history, &connection, owner, &address, request)
            }))
        })
        .await
        .map_err(DraftFilesError::from)??
}

pub(super) fn write_owned_draft(
    history: &mut AccountHistory,
    connection: &Session,
    owner: &Workspace,
    address: &DraftAddress,
    request: DraftWriteRequest,
) -> Result<DraftWriteResult, DraftFilesError> {
    // Close can win after the lookup and leave an empty set that matches the request.
    let mut state = owner.state.lock().unwrap();
    if owner.lifetime.is_cancelled() {
        return Err(DraftFilesError::Cancelled);
    }
    let selection = state.drafts.get(address);
    if !selection
        .into_iter()
        .flat_map(|selection| selection.entries.iter().map(|entry| entry.id))
        .eq(request.selected)
    {
        return Ok(DraftWriteResult {
            change: WorkingDraftWrite::Conflict,
            files: None,
        });
    }
    let files = selection.map(file_summary).unwrap_or_default();
    let change = match &request.change {
        DraftChange::AdoptServer { server_version } => {
            WorkingDraftChange::AdoptServer(server_version)
        }
        DraftChange::DiscardLocal => WorkingDraftChange::DiscardLocal,
        DraftChange::RemoveRetainedFile { file_id } => {
            WorkingDraftChange::RemoveRetainedFile(file_id)
        }
    };
    let result = history
        .change_working_draft(
            WorkingDraftRevision {
                team: &request.team_id,
                channel: &address.channel_id,
                root: address.root_id.as_deref(),
                local_revision: request.expected_local_revision.as_deref(),
            },
            &files,
            change,
            |tx| {
                let membership = draft_membership(tx, &address.channel_id)?;
                if selection.is_some_and(|selection| !selection.is_current(&membership)) {
                    return Ok(None);
                }
                connection
                    .open_resources()
                    .map(Some)
                    .map_err(|_| HistoryError::StaleOwner)
            },
        )
        .map_err(ExchangeError::from)
        .map_err(DraftFilesError::from)?;
    if matches!(result, WorkingDraftWrite::Cleared { .. })
        && let Some(selection) = state.drafts.remove(address)
    {
        selection.cancel();
    }
    let files =
        if let (WorkingDraftWrite::Updated { .. }, DraftChange::RemoveRetainedFile { file_id }) =
            (&result, &request.change)
        {
            // Keep the selection intact unless the SQLite revision committed.
            if let Some(selection) = state.drafts.get_mut(address) {
                let before = selection.entries.len();
                selection.entries.retain(|entry| {
                !matches!(&entry.state, EntryState::Ready(upload) if upload.id == *file_id)
            });
                if selection.entries.is_empty() {
                    state.drafts.remove(address);
                } else if selection.entries.len() != before {
                    selection.edited_at = edit_time();
                }
            }
            Some(
                state
                    .files(address)
                    .into_iter()
                    .map(FileSnapshot::from)
                    .collect(),
            )
        } else {
            None
        };
    Ok(DraftWriteResult {
        change: result,
        files,
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkingPersonalChannel {
    catalog_team_id: String,
    #[serde(flatten)]
    channel: SidebarChannel,
}

#[derive(Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum WorkingDraftRead {
    List {
        server: ServerDraftState,
        drafts: Vec<WorkingDraftSummary>,
    },
    Address {
        server: ServerDraftState,
        draft: Option<Box<WorkingDraftDetail>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        personal_channel: Option<Box<WorkingPersonalChannel>>,
        files: Vec<FileSnapshot>,
    },
}

fn file_summary(selection: &DraftSelection) -> WorkingDraftFiles {
    WorkingDraftFiles {
        edited_at: Some(selection.edited_at),
        selected_ids: selection
            .entries
            .iter()
            .map(|entry| match &entry.state {
                EntryState::Ready(file) => Some(file.id.clone()),
                _ => None,
            })
            .collect(),
    }
}

fn read(
    tx: &Transaction<'_>,
    team: &str,
    address: Option<&DraftAddress>,
    state: Option<&mut WorkspaceState>,
) -> rusqlite::Result<WorkingDraftRead> {
    let server = working_server_state(tx, team)?;
    if let Some(address) = address {
        let channel = &address.channel_id;
        if !working_address_visible(tx, team, channel)? {
            return Ok(WorkingDraftRead::Address {
                server,
                draft: None,
                personal_channel: None,
                files: Vec::new(),
            });
        }
        let (summary, files) = if let Some(state) = state {
            state.discard_stale_selection(address, &draft_membership(tx, channel)?);
            (
                state
                    .drafts
                    .get(address)
                    .map(file_summary)
                    .unwrap_or_default(),
                state
                    .files(address)
                    .into_iter()
                    .map(FileSnapshot::from)
                    .collect(),
            )
        } else {
            (WorkingDraftFiles::default(), Vec::new())
        };
        let draft = working_draft(
            tx,
            team,
            channel,
            address.root_id.as_deref(),
            &summary,
            server,
        )?;
        return Ok(WorkingDraftRead::Address {
            server,
            draft: Some(Box::new(draft)),
            personal_channel: SidebarChannel::read_working_personal(tx, team, channel)?.map(
                |(catalog_team_id, channel)| {
                    Box::new(WorkingPersonalChannel {
                        catalog_team_id,
                        channel,
                    })
                },
            ),
            files,
        });
    }
    let files = match state {
        Some(state) => selected(tx, team, state, |draft, selection| {
            (
                (draft.channel_id.clone(), draft.root_id.clone()),
                file_summary(selection),
            )
        })?,
        None => Vec::new(),
    };
    Ok(WorkingDraftRead::List {
        server,
        drafts: working_drafts(tx, team, files, server)?,
    })
}

#[tauri::command]
pub(crate) async fn read_working_drafts<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    team_id: String,
    address: Option<ReadAddress>,
    workspace: Option<ResourceId>,
) -> Result<WorkingDraftRead, DraftFilesError> {
    if !is_mattermost_id(&team_id) {
        return Err(DraftFilesError::InvalidDraft);
    }
    let address = address
        .map(|address| DraftAddress::new(address.channel_id, address.root_id))
        .transpose()?;
    let account = account(&webview, rid)?;
    read_draft_snapshot(
        &account,
        &webview.state::<AccountSessions>(),
        workspace,
        move |tx, state| read(tx, &team_id, address.as_ref(), state),
    )
    .await
}

#[tauri::command]
pub(crate) async fn clear_working_server_draft<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    team_id: String,
    address: ReadAddress,
    expected_local_revision: Option<String>,
    server_version: String,
) -> Result<bool, DraftFilesError> {
    account(&webview, rid)?
        .with_history(&webview.state::<AccountSessions>(), move |history| {
            history.clear_working_server_draft(
                &team_id,
                &address.channel_id,
                address.root_id.as_deref(),
                expected_local_revision.as_deref(),
                &server_version,
            )
        })
        .await
        .map_err(DraftFilesError::from)
}
