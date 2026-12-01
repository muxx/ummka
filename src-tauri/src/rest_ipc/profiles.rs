use super::{exchange::ExchangeError, session};
use crate::{
    history::{
        ChannelProfile, HistoryError, ProfileCommit, ProfileLoad, ProfileLookup, ProfileQuery,
    },
    sessions::AccountSessions,
};
use tauri::{Manager, Resource, ResourceId, Runtime, Webview};

struct PendingProfiles {
    load: ProfileLoad,
    exact_id: Option<String>,
    ids: Vec<String>,
}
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
    exact_id: Option<String>,
    ids: Option<Vec<String>>,
) -> Result<ResourceId, ExchangeError> {
    let account = session(&webview, rid)?;
    if exact_id.is_some() && ids.is_some()
        || exact_id
            .as_deref()
            .is_some_and(|id| !crate::rest::is_mattermost_id(id))
        || ids
            .as_ref()
            .is_some_and(|ids| ids.iter().any(|id| !crate::rest::is_mattermost_id(id)))
    {
        return Err(HistoryError::InvalidDirectory.into());
    }
    let load = account
        .with_history(
            &webview.state::<AccountSessions>(),
            crate::history::AccountHistory::begin_profile_load,
        )
        .await?;
    Ok(account.open_resources()?.add(PendingProfiles {
        load,
        exact_id,
        ids: ids.unwrap_or_default(),
    }))
}

#[tauri::command]
pub(crate) async fn store_channel_profiles<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    load: ResourceId,
    profiles: serde_json::Value,
) -> Result<ProfileCommit, ExchangeError> {
    let account = session(&webview, rid)?;
    let pending =
        account.take_pending::<PendingProfiles>(load, ExchangeError::UnknownDirectoryLoad)?;
    account
        .with_history(&webview.state::<AccountSessions>(), move |db| {
            let rows: Vec<ChannelProfile> =
                serde_json::from_value(profiles).map_err(|_| HistoryError::InvalidDirectory)?;
            if let Some(id) = &pending.exact_id {
                match rows.as_slice() {
                    [] => return db.deny_profile(pending.load, id),
                    [row] if &row.id == id => {}
                    _ => return Err(HistoryError::InvalidDirectory),
                }
            }
            if !pending.ids.is_empty() && rows.iter().any(|row| !pending.ids.contains(&row.id)) {
                return Err(HistoryError::InvalidDirectory);
            }
            db.store_profiles(pending.load, rows)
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
