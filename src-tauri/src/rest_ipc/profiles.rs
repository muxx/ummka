use super::{exchange::ExchangeError, session};
use crate::{
    history::{ChannelProfile, HistoryError, ProfileLoad, ProfileLookup, ProfileQuery},
    sessions::AccountSessions,
};
use tauri::{Manager, Resource, ResourceId, Runtime, Webview};

struct PendingProfiles(ProfileLoad);
impl Resource for PendingProfiles {}

#[tauri::command]
pub(crate) async fn read_saved_profiles<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    query: ProfileQuery,
) -> Result<ProfileLookup, ExchangeError> {
    session(&webview, rid)?
        .with_history(&webview.state::<AccountSessions>(), move |db| {
            db.read_profiles(&query)
        })
        .await
}

#[tauri::command]
pub(crate) async fn begin_channel_profile_load<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
) -> Result<ResourceId, ExchangeError> {
    let account = session(&webview, rid)?;
    let load = account
        .with_history(
            &webview.state::<AccountSessions>(),
            crate::history::AccountHistory::begin_profile_load,
        )
        .await?;
    Ok(account.open_resources()?.add(PendingProfiles(load)))
}

#[tauri::command]
pub(crate) async fn store_channel_profiles<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    load: ResourceId,
    profiles: serde_json::Value,
) -> Result<Vec<ChannelProfile>, ExchangeError> {
    let account = session(&webview, rid)?;
    let pending =
        account.take_pending::<PendingProfiles>(load, ExchangeError::UnknownDirectoryLoad)?;
    account
        .with_history(&webview.state::<AccountSessions>(), move |db| {
            let rows: Vec<ChannelProfile> =
                serde_json::from_value(profiles).map_err(|_| HistoryError::InvalidDirectory)?;
            db.store_profiles(pending.0, rows)
        })
        .await
}

#[tauri::command]
pub(crate) fn cancel_channel_profile_load<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    load: ResourceId,
) -> Result<(), ExchangeError> {
    session(&webview, rid)?
        .take_pending::<PendingProfiles>(load, ExchangeError::UnknownDirectoryLoad)?;
    Ok(())
}
