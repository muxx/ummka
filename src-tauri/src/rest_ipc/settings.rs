use super::{exchange::ExchangeError, session};
use crate::{
    history::{
        AccountHistory, HistoryError, SavedDisplayLanguage, ServerPolicyLoad, WorkspaceSettings,
    },
    realtime::{ClientEventAddress, EventRoute},
    sessions::AccountSessions,
};
use tauri::{Manager, Resource, ResourceId, Runtime, Webview};

struct PendingPolicy {
    history: ServerPolicyLoad,
    generation: u32,
}
impl Resource for PendingPolicy {}

#[tauri::command]
pub(crate) async fn read_workspace_settings<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
) -> Result<WorkspaceSettings, ExchangeError> {
    session(&webview, rid)?
        .with_history(
            &webview.state::<AccountSessions>(),
            AccountHistory::read_workspace_settings,
        )
        .await
}

#[tauri::command]
pub(crate) async fn read_account_display_language<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
) -> Result<Option<SavedDisplayLanguage>, ExchangeError> {
    session(&webview, rid)?
        .with_history(
            &webview.state::<AccountSessions>(),
            AccountHistory::read_account_display_language,
        )
        .await
}

#[tauri::command]
pub(crate) async fn store_account_display_language<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    locale: String,
    profile_updated_at: i64,
) -> Result<SavedDisplayLanguage, ExchangeError> {
    session(&webview, rid)?
        .with_history(&webview.state::<AccountSessions>(), move |history| {
            history.store_account_display_language(&locale, profile_updated_at)
        })
        .await
}

#[tauri::command]
pub(crate) async fn begin_workspace_policy_load<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
) -> Result<ResourceId, ExchangeError> {
    let session = session(&webview, rid)?;
    let generation = session.events.lock().unwrap().policy_generation();
    let history = session
        .with_history(
            &webview.state::<AccountSessions>(),
            AccountHistory::begin_server_policy_load,
        )
        .await?;
    Ok(session.open_resources()?.add(PendingPolicy {
        history,
        generation,
    }))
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
            if owner.events.lock().unwrap().policy_generation() != ticket.generation
                || !view.store_server_policy(ticket.history, &policy)?
            {
                return Ok(None);
            }
            // Publish the route in the same order as the accepted policy writes.
            Ok(owner
                .events
                .lock()
                .unwrap()
                .confirm_policy(ticket.generation, &route)
                .then_some(route))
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
