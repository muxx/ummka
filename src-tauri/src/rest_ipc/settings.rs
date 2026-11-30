use super::{exchange::ExchangeError, session};
use crate::{
    history::{AccountHistory, HistoryError, ServerPolicyLoad, WorkspaceSettings},
    realtime::{ClientEventAddress, EventRoute},
    sessions::AccountSessions,
};
use tauri::{Manager, Resource, ResourceId, Runtime, Webview};

struct PendingPolicy(ServerPolicyLoad);
impl Resource for PendingPolicy {}

#[tauri::command]
pub(crate) async fn read_workspace_settings<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
) -> Result<WorkspaceSettings, ExchangeError> {
    #[cfg(feature = "webview-check")]
    let _timing = crate::cold_command_timing::measure("policy");
    session(&webview, rid)?
        .with_history(
            &webview.state::<AccountSessions>(),
            AccountHistory::read_workspace_settings,
        )
        .await
}

#[tauri::command]
pub(crate) async fn begin_workspace_policy_load<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
) -> Result<ResourceId, ExchangeError> {
    let session = session(&webview, rid)?;
    let load = session
        .with_history(
            &webview.state::<AccountSessions>(),
            AccountHistory::begin_server_policy_load,
        )
        .await?;
    Ok(session.open_resources()?.add(PendingPolicy(load)))
}

#[tauri::command]
pub(crate) async fn store_workspace_policy<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    load: ResourceId,
    server: serde_json::Value,
    event_address: Option<ClientEventAddress>,
) -> Result<Option<EventRoute>, ExchangeError> {
    let account = session(&webview, rid)?;
    let ticket =
        account.take_pending::<PendingPolicy>(load, ExchangeError::UnknownDirectoryLoad)?;
    let route = account.http.event_route(&event_address.unwrap_or_default());
    let owner = account.clone();
    account
        .with_history(&webview.state::<AccountSessions>(), move |view| {
            let policy =
                serde_json::from_value(server).map_err(|_| HistoryError::InvalidDirectory)?;
            if !view.store_server_policy(ticket.0, &policy)? {
                return Ok(None);
            }
            // Publish the route in the same order as the accepted policy writes.
            owner.events.lock().unwrap().set_route(&route);
            Ok(Some(route))
        })
        .await
}

#[tauri::command]
pub(crate) fn cancel_workspace_policy_load<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    load: ResourceId,
) -> Result<(), ExchangeError> {
    session(&webview, rid)?
        .take_pending::<PendingPolicy>(load, ExchangeError::UnknownDirectoryLoad)
        .map(drop)
}
