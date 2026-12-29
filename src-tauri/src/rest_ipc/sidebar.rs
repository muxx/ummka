use super::{exchange::ExchangeError, session};
use crate::{
    history::{
        ChannelMemberCounts, ChannelMemberLoad, HistoryError, SidebarData, SidebarLoad,
        SidebarSelectionDestination, SidebarSelectionMode, SidebarSelectionReceipt,
        SidebarSnapshot, StoredChannelRead,
    },
    sessions::AccountSessions,
};
use tauri::{Manager, Resource, ResourceId, Runtime, Webview};

struct PendingSidebar(SidebarLoad);
impl Resource for PendingSidebar {}

#[tauri::command]
pub(crate) async fn read_state_teams<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    preferred: String,
    channels: Option<Vec<String>>,
) -> Result<std::collections::BTreeMap<String, Vec<String>>, ExchangeError> {
    session(&webview, rid)?
        .with_history(&webview.state::<AccountSessions>(), move |db| {
            db.read_state_teams(&preferred, channels.as_deref())
        })
        .await
}

#[tauri::command]
pub(crate) async fn read_team_sidebar<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    team_id: String,
    require_selected: Option<bool>,
) -> Result<Option<SidebarSnapshot>, ExchangeError> {
    session(&webview, rid)?
        .with_history(&webview.state::<AccountSessions>(), move |db| {
            if require_selected.unwrap_or(false) {
                db.read_sidebar_snapshot(&team_id, true)
            } else {
                db.read_sidebar(&team_id)
            }
        })
        .await
}
#[tauri::command]
pub(crate) async fn select_sidebar_channel<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    team_id: String,
    channel_id: String,
) -> Result<Option<SidebarSelectionReceipt>, ExchangeError> {
    session(&webview, rid)?
        .with_history(&webview.state::<AccountSessions>(), move |db| {
            db.select_sidebar_channel(&team_id, &channel_id)
        })
        .await
}
#[tauri::command]
pub(crate) async fn replace_sidebar_selection<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    team_id: String,
    expected_version: String,
    destination: SidebarSelectionDestination,
    mode: SidebarSelectionMode,
) -> Result<bool, ExchangeError> {
    session(&webview, rid)?
        .with_history(&webview.state::<AccountSessions>(), move |db| {
            db.replace_sidebar_selection(&team_id, &expected_version, &destination, mode)
        })
        .await
}
#[tauri::command]
pub(crate) async fn begin_sidebar_load<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    team_id: String,
) -> Result<Option<ResourceId>, ExchangeError> {
    let account = session(&webview, rid)?;
    let pending = account
        .with_history(&webview.state::<AccountSessions>(), move |db| {
            db.begin_sidebar_load(&team_id)
        })
        .await?;
    let mut resources = account.open_resources()?;
    Ok(pending.map(|load| resources.add(PendingSidebar(load))))
}
#[tauri::command]
pub(crate) async fn store_team_sidebar<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    load: ResourceId,
    data: serde_json::Value,
) -> Result<bool, ExchangeError> {
    let account = session(&webview, rid)?;
    let pending =
        account.take_pending::<PendingSidebar>(load, ExchangeError::UnknownDirectoryLoad)?;
    account
        .with_history(&webview.state::<AccountSessions>(), move |db| {
            let data: SidebarData =
                serde_json::from_value(data).map_err(|_| HistoryError::InvalidDirectory)?;
            db.store_sidebar(pending.0, &data)
        })
        .await
}
#[tauri::command]
pub(crate) fn cancel_sidebar_load<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    load: ResourceId,
) -> Result<(), ExchangeError> {
    session(&webview, rid)?
        .take_pending::<PendingSidebar>(load, ExchangeError::UnknownDirectoryLoad)?;
    Ok(())
}

#[tauri::command]
pub(crate) async fn reserve_channel_read_order<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
) -> Result<String, ExchangeError> {
    session(&webview, rid)?
        .with_history(&webview.state::<AccountSessions>(), |db| {
            db.reserve_channel_read_order()
        })
        .await
}

struct PendingMember(ChannelMemberLoad);
impl Resource for PendingMember {}

#[tauri::command]
pub(crate) async fn begin_channel_member_load<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    team_id: String,
    channel_id: String,
) -> Result<Option<ResourceId>, ExchangeError> {
    let account = session(&webview, rid)?;
    let pending = account
        .with_history(&webview.state::<AccountSessions>(), move |db| {
            db.begin_channel_member_load(team_id, channel_id)
        })
        .await?;
    let mut resources = account.open_resources()?;
    Ok(pending.map(|load| resources.add(PendingMember(load))))
}
#[tauri::command]
pub(crate) async fn store_channel_member_counts<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    load: ResourceId,
    totals_load: Option<ResourceId>,
    data: serde_json::Value,
) -> Result<Option<StoredChannelRead>, ExchangeError> {
    let account = session(&webview, rid)?;
    let pending =
        account.take_pending::<PendingMember>(load, ExchangeError::UnknownDirectoryLoad)?;
    let totals = totals_load
        .map(|rid| account.take_pending::<PendingMember>(rid, ExchangeError::UnknownDirectoryLoad))
        .transpose()?;
    account
        .with_history(&webview.state::<AccountSessions>(), move |db| {
            let data: ChannelMemberCounts =
                serde_json::from_value(data).map_err(|_| HistoryError::InvalidDirectory)?;
            db.store_channel_member_counts(pending.0, totals.map(|load| load.0), data)
        })
        .await
}
#[tauri::command]
pub(crate) fn cancel_channel_member_load<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    load: ResourceId,
) -> Result<(), ExchangeError> {
    session(&webview, rid)?
        .take_pending::<PendingMember>(load, ExchangeError::UnknownDirectoryLoad)?;
    Ok(())
}
