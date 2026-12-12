use super::{DraftAddress, DraftFilesError, EntryState, Session, account, with_workspace};
use crate::{
    history::{
        FileReservation, HistoryError, draft_membership,
        schedule_attempt::{
            ScheduleAttempt, ScheduleConfirmation, ScheduleReceipt, ScheduleReservation,
            ScheduleSource, ScheduleVerification,
        },
    },
    rest_ipc::{exchange::ExchangeError, server_drafts::DraftAddress as ReadAddress},
    sessions::AccountSessions,
};
use serde::Deserialize;
use std::sync::Arc;
use tauri::{Manager, Resource, ResourceId, Runtime, Webview};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ScheduleRequest {
    team_id: String,
    address: ReadAddress,
    expected_revision: Option<String>,
    scheduled_at: i64,
    manual_selected_at: Option<i64>,
    replace_missing_id: Option<String>,
    selected: Vec<Uuid>,
}

struct ScheduleDispatch {
    _file: FileReservation,
    released: CancellationToken,
}

impl Resource for ScheduleDispatch {}

impl Drop for ScheduleDispatch {
    fn drop(&mut self) {
        self.released.cancel();
    }
}

#[tauri::command]
pub(crate) async fn read_schedule_attempt<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    team_id: String,
    address: ReadAddress,
) -> Result<Option<ScheduleAttempt>, DraftFilesError> {
    account(&webview, rid)?
        .with_history(&webview.state::<AccountSessions>(), move |history| {
            history.read_schedule_attempt(&team_id, &address.channel_id, address.root_id.as_deref())
        })
        .await
        .map_err(DraftFilesError::from)
}

#[tauri::command]
pub(crate) async fn reserve_schedule_attempt<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    workspace: ResourceId,
    request: ScheduleRequest,
) -> Result<ScheduleReservation<ResourceId>, DraftFilesError> {
    let connection = account(&webview, rid)?;
    reserve(
        &connection,
        &webview.state::<AccountSessions>(),
        workspace,
        request,
    )
    .await
}

async fn reserve(
    account: &Arc<Session>,
    sessions: &AccountSessions,
    workspace: ResourceId,
    request: ScheduleRequest,
) -> Result<ScheduleReservation<ResourceId>, DraftFilesError> {
    let draft = DraftAddress::new(request.address.channel_id, request.address.root_id)?;
    let connection = account.clone();
    let reservation = account
        .with_history(sessions, move |history| {
            Ok(with_workspace(&connection, workspace, |owner| {
                let mut state = owner.state.lock().unwrap();
                if owner.lifetime.is_cancelled() {
                    return Err(DraftFilesError::Cancelled);
                }
                let membership = history
                    .read(|tx| draft_membership(tx, &draft.channel_id))
                    .map_err(ExchangeError::from)?;
                state.discard_stale_selection(&draft, &membership);
                let entries = state
                    .drafts
                    .get(&draft)
                    .map_or(&[][..], |selection| selection.entries.as_slice());
                if !entries
                    .iter()
                    .map(|entry| entry.id)
                    .eq(request.selected.iter().copied())
                {
                    return Ok(ScheduleReservation::Changed);
                }
                let mut files = Vec::with_capacity(entries.len());
                for entry in entries {
                    let EntryState::Ready(file) = &entry.state else {
                        return Err(DraftFilesError::FilesNotReady);
                    };
                    files.push(file.clone());
                }
                history
                    .reserve_schedule_attempt(
                        ScheduleSource {
                            team: &request.team_id,
                            channel: &draft.channel_id,
                            root: draft.root_id.as_deref(),
                            revision: request.expected_revision.as_deref(),
                            scheduled_at: request.scheduled_at,
                            manual_selected_at: request.manual_selected_at,
                            replace_missing_id: request.replace_missing_id.as_deref(),
                            selected: &request.selected,
                            files: &files,
                        },
                        || {
                            connection
                                .open_resources()
                                .map_err(|_| HistoryError::StaleOwner)
                        },
                    )
                    .map_err(ExchangeError::from)
                    .map_err(DraftFilesError::from)
            }))
        })
        .await
        .map_err(DraftFilesError::from)???;
    Ok(match reservation {
        ScheduleReservation::Ready {
            attempt,
            reservation,
            message,
            file_ids,
            publication,
        } => {
            let released = CancellationToken::new();
            let resource = account.retain_until_retired(
                ScheduleDispatch {
                    _file: reservation,
                    released: released.clone(),
                },
                released,
            )?;
            ScheduleReservation::Ready {
                attempt,
                reservation: resource,
                message,
                file_ids,
                publication,
            }
        }
        ScheduleReservation::Existing { attempt } => ScheduleReservation::Existing { attempt },
        ScheduleReservation::Changed => ScheduleReservation::Changed,
    })
}

#[tauri::command]
pub(crate) fn release_schedule_dispatch<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    reservation: ResourceId,
) {
    if let Ok(account) = account(&webview, rid)
        && let Ok(mut resources) = account.open_resources()
    {
        let _ = resources.take::<ScheduleDispatch>(reservation);
    }
}

#[tauri::command]
pub(crate) async fn begin_schedule_verification<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    team_id: String,
    address: ReadAddress,
    id: String,
) -> Result<Option<ScheduleVerification>, DraftFilesError> {
    account(&webview, rid)?
        .with_history(&webview.state::<AccountSessions>(), move |history| {
            history.begin_schedule_verification(
                &team_id,
                &address.channel_id,
                address.root_id.as_deref(),
                &id,
            )
        })
        .await
        .map_err(DraftFilesError::from)
}

#[tauri::command]
pub(crate) async fn record_schedule_attempt_missing<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    team_id: String,
    address: ReadAddress,
    id: String,
    may_record_missing: bool,
) -> Result<Option<ScheduleAttempt>, DraftFilesError> {
    let account = account(&webview, rid)?;
    let connection = account.clone();
    account
        .with_history(&webview.state::<AccountSessions>(), move |history| {
            history.record_schedule_attempt_missing(
                &team_id,
                &address.channel_id,
                address.root_id.as_deref(),
                &id,
                may_record_missing,
                || {
                    connection
                        .open_resources()
                        .map_err(|_| HistoryError::StaleOwner)
                },
            )
        })
        .await
        .map_err(DraftFilesError::from)
}

#[tauri::command]
pub(crate) async fn confirm_schedule_attempt<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    workspace: ResourceId,
    receipt: ScheduleReceipt,
) -> Result<ScheduleConfirmation, DraftFilesError> {
    let connection = account(&webview, rid)?;
    confirm(
        &connection,
        &webview.state::<AccountSessions>(),
        workspace,
        receipt,
    )
    .await
}

async fn confirm(
    account: &Arc<Session>,
    sessions: &AccountSessions,
    workspace: ResourceId,
    receipt: ScheduleReceipt,
) -> Result<ScheduleConfirmation, DraftFilesError> {
    let draft = DraftAddress::new(
        receipt.channel_id.clone(),
        (!receipt.root_id.is_empty()).then(|| receipt.root_id.clone()),
    )?;
    let connection = account.clone();
    account
        .with_history(sessions, move |history| {
            Ok(with_workspace(&connection, workspace, |owner| {
                let mut state = owner.state.lock().unwrap();
                if owner.lifetime.is_cancelled() {
                    return Err(DraftFilesError::Cancelled);
                }
                let confirmation = history
                    .confirm_schedule_attempt(
                        &receipt,
                        |selected| {
                            state
                                .drafts
                                .get(&draft)
                                .into_iter()
                                .flat_map(|selection| {
                                    selection.entries.iter().map(|entry| entry.id)
                                })
                                .eq(selected.iter().copied())
                        },
                        || {
                            connection
                                .open_resources()
                                .map_err(|_| HistoryError::StaleOwner)
                        },
                    )
                    .map_err(ExchangeError::from)?;
                if matches!(
                    confirmation,
                    ScheduleConfirmation::Confirmed { draft: Some(_), .. }
                ) && let Some(selection) = state.drafts.remove(&draft)
                {
                    selection.cancel();
                }
                Ok(confirmation)
            }))
        })
        .await
        .map_err(DraftFilesError::from)??
}

#[tauri::command]
pub(crate) async fn refuse_schedule_attempt<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    id: String,
) -> Result<(), DraftFilesError> {
    let account = account(&webview, rid)?;
    let connection = account.clone();
    account
        .with_history(&webview.state::<AccountSessions>(), move |history| {
            history.refuse_schedule_attempt(&id, || {
                connection
                    .open_resources()
                    .map_err(|_| HistoryError::StaleOwner)
            })
        })
        .await
        .map_err(DraftFilesError::from)
}
