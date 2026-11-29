use super::{
    DraftAddress, DraftFilesError, DraftSelection, EntryState, WorkspaceState, account,
    bridge::FileSnapshot,
    collection::{read_draft_snapshot, selected},
};
use crate::{
    history::{
        ServerDraftState, draft_membership,
        working_drafts::{
            WorkingDraftDetail, WorkingDraftFiles, WorkingDraftSummary, working_address_visible,
            working_draft, working_drafts, working_server_state,
        },
    },
    rest::is_mattermost_id,
    rest_ipc::server_drafts::DraftAddress as ReadAddress,
    sessions::AccountSessions,
};
use rusqlite::Transaction;
use serde::Serialize;
use tauri::{Manager, ResourceId, Runtime, Webview};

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
        files: Vec<FileSnapshot>,
    },
}

fn file_summary(selection: &DraftSelection) -> WorkingDraftFiles {
    WorkingDraftFiles {
        count: selection.entries.len(),
        edited_at: Some(selection.edited_at),
        ready_ids: selection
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
