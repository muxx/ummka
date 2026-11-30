use super::{exchange::ExchangeError, session};
use crate::{
    history::{ScheduleLoad, ScheduleSnapshot},
    sessions::AccountSessions,
};
use std::sync::{Arc, Mutex};
use tauri::{Manager, Resource, ResourceId, Runtime, Webview};
use tokio_util::sync::CancellationToken;

struct PendingSchedule {
    load: Mutex<Option<ScheduleLoad>>,
    lifetime: CancellationToken,
}

impl Resource for PendingSchedule {
    fn close(self: Arc<Self>) {
        self.lifetime.cancel();
    }
}

#[tauri::command]
pub(crate) async fn read_stored_scheduled_posts<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    team_id: String,
) -> Result<ScheduleSnapshot, ExchangeError> {
    session(&webview, rid)?
        .with_history(&webview.state::<AccountSessions>(), move |view| {
            view.read_schedule(&team_id)
        })
        .await
}

#[tauri::command]
pub(crate) async fn begin_schedule_load<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    team_id: String,
    include_direct_channels: bool,
) -> Result<ResourceId, ExchangeError> {
    let account = session(&webview, rid)?;
    let load = account
        .with_history(&webview.state::<AccountSessions>(), move |view| {
            view.begin_schedule_load(team_id, include_direct_channels)
        })
        .await?;
    Ok(account.open_resources()?.add(PendingSchedule {
        load: Mutex::new(Some(load)),
        lifetime: account.lifetime.child_token(),
    }))
}

#[tauri::command]
pub(crate) async fn publish_schedule<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    load: ResourceId,
    snapshot: ScheduleSnapshot,
) -> Result<bool, ExchangeError> {
    let account = session(&webview, rid)?;
    let pending = account
        .open_resources()?
        .get::<PendingSchedule>(load)
        .map_err(|_| ExchangeError::UnknownDirectoryLoad)?;
    let ticket = pending
        .load
        .lock()
        .unwrap()
        .take()
        .ok_or(ExchangeError::UnknownDirectoryLoad)?;
    account
        .with_history(&webview.state::<AccountSessions>(), move |view| {
            view.publish_schedule(ticket, snapshot, || pending.lifetime.is_cancelled())
        })
        .await
}

#[tauri::command]
pub(crate) fn cancel_schedule_load<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    load: ResourceId,
) -> Result<(), ExchangeError> {
    session(&webview, rid)?
        .open_resources()?
        .take::<PendingSchedule>(load)
        .map_err(|_| ExchangeError::UnknownDirectoryLoad)?
        .close();
    Ok(())
}
