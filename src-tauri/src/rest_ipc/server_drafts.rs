use super::{exchange::ExchangeError, session};
use crate::{
    history::{ServerDraftLoad, ServerDraftPublication, StoredServerDrafts},
    sessions::AccountSessions,
};
use serde::Deserialize;
use std::sync::Mutex;
use tauri::{Manager, Resource, ResourceId, Runtime, Webview};
use tokio_util::sync::CancellationToken;

struct PendingServerDrafts {
    load: Mutex<Option<ServerDraftLoad>>,
    lifetime: CancellationToken,
}

impl Resource for PendingServerDrafts {
    fn close(self: std::sync::Arc<Self>) {
        self.lifetime.cancel();
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct DraftAddress {
    pub(super) channel_id: String,
    pub(super) root_id: Option<String>,
}

#[tauri::command]
pub(crate) async fn read_stored_synced_drafts<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    team_id: String,
    address: Option<DraftAddress>,
) -> Result<StoredServerDrafts, ExchangeError> {
    session(&webview, rid)?
        .with_history(&webview.state::<AccountSessions>(), move |view| {
            view.read_server_drafts(
                &team_id,
                address
                    .as_ref()
                    .map(|draft| (draft.channel_id.as_str(), draft.root_id.as_deref())),
            )
        })
        .await
}

#[tauri::command]
pub(crate) async fn begin_server_draft_load<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    team_id: String,
) -> Result<Option<ResourceId>, ExchangeError> {
    let account = session(&webview, rid)?;
    let load = account
        .with_history(&webview.state::<AccountSessions>(), move |view| {
            view.begin_server_draft_load(&team_id)
        })
        .await?;
    load.map(|load| {
        Ok(account.open_resources()?.add(PendingServerDrafts {
            load: Mutex::new(Some(load)),
            lifetime: account.lifetime.child_token(),
        }))
    })
    .transpose()
}

#[tauri::command]
pub(crate) async fn publish_server_drafts<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    load: ResourceId,
    publication: ServerDraftPublication,
) -> Result<bool, ExchangeError> {
    let account = session(&webview, rid)?;
    let pending = account
        .open_resources()?
        .get::<PendingServerDrafts>(load)
        .map_err(|_| ExchangeError::UnknownDirectoryLoad)?;
    let ticket = pending
        .load
        .lock()
        .unwrap()
        .take()
        .ok_or(ExchangeError::UnknownDirectoryLoad)?;
    account
        .with_history(&webview.state::<AccountSessions>(), move |view| {
            view.publish_server_drafts(ticket, publication, || pending.lifetime.is_cancelled())
        })
        .await
}

#[tauri::command]
pub(crate) fn cancel_server_draft_load<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    load: ResourceId,
) -> Result<(), ExchangeError> {
    session(&webview, rid)?
        .open_resources()?
        .take::<PendingServerDrafts>(load)
        .map_err(|_| ExchangeError::UnknownDirectoryLoad)?
        .close();
    Ok(())
}
