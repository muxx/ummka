use super::{exchange::ExchangeError, session};
use crate::{
    history::{CommandCatalogLoad, CommandCatalogRow},
    sessions::AccountSessions,
};
use tauri::{Manager, Resource, ResourceId, Runtime, Webview};

struct PendingCatalog(CommandCatalogLoad);
impl Resource for PendingCatalog {}

#[tauri::command]
pub(crate) async fn read_stored_command_catalog<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    team_id: String,
) -> Result<Option<Vec<CommandCatalogRow>>, ExchangeError> {
    session(&webview, rid)?
        .with_history(&webview.state::<AccountSessions>(), move |view| {
            view.read_command_catalog(&team_id)
        })
        .await
}

#[tauri::command]
pub(crate) async fn begin_command_catalog_load<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    team_id: String,
) -> Result<Option<ResourceId>, ExchangeError> {
    let account = session(&webview, rid)?;
    let load = account
        .with_history(&webview.state::<AccountSessions>(), move |view| {
            view.begin_command_catalog_load(&team_id)
        })
        .await?;
    load.map(|load| Ok(account.open_resources()?.add(PendingCatalog(load))))
        .transpose()
}

#[tauri::command]
pub(crate) async fn publish_command_catalog<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    load: ResourceId,
    rows: Option<Vec<CommandCatalogRow>>,
) -> Result<bool, ExchangeError> {
    let account = session(&webview, rid)?;
    let ticket =
        account.take_pending::<PendingCatalog>(load, ExchangeError::UnknownDirectoryLoad)?;
    account
        .with_history(&webview.state::<AccountSessions>(), move |view| {
            view.publish_command_catalog(ticket.0, rows)
        })
        .await
}

#[tauri::command]
pub(crate) fn cancel_command_catalog_load<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    load: ResourceId,
) -> Result<(), ExchangeError> {
    session(&webview, rid)?
        .take_pending::<PendingCatalog>(load, ExchangeError::UnknownDirectoryLoad)
        .map(drop)
}
