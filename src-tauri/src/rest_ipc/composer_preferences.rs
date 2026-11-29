use super::{exchange::ExchangeError, session};
use crate::{
    history::{
        AccountHistory, ComposerPreferenceChange, ComposerPreferencesLoad, HistoryError,
        ObservedComposerPreferences, SavedComposerPreferences,
    },
    rest::TransportError,
    sessions::AccountSessions,
};
use std::fs::File;
use tauri::{Manager, Resource, ResourceId, Runtime, Webview};
use tokio_util::sync::CancellationToken;

struct ReservedComposerPreference {
    _file: File,
    change: ComposerPreferenceChange,
    released: CancellationToken,
}

impl Resource for ReservedComposerPreference {}

impl Drop for ReservedComposerPreference {
    fn drop(&mut self) {
        self.released.cancel();
    }
}

impl ReservedComposerPreference {
    fn store(&self, view: &mut AccountHistory) -> Result<(), HistoryError> {
        view.store_composer_preference(self.change)
    }
}

#[tauri::command]
pub(crate) async fn read_composer_preferences<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
) -> Result<SavedComposerPreferences, ExchangeError> {
    session(&webview, rid)?
        .with_history(
            &webview.state::<AccountSessions>(),
            AccountHistory::read_composer_preferences,
        )
        .await
}

struct PendingComposerPreferences(ComposerPreferencesLoad);

impl Resource for PendingComposerPreferences {}

#[tauri::command]
pub(crate) async fn begin_composer_preferences_read<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
) -> Result<ResourceId, ExchangeError> {
    let owner = session(&webview, rid)?;
    let load = owner
        .with_history(
            &webview.state::<AccountSessions>(),
            AccountHistory::begin_composer_preferences_read,
        )
        .await?;
    Ok(owner
        .open_resources()?
        .add(PendingComposerPreferences(load)))
}

#[tauri::command]
pub(crate) async fn store_composer_preferences_read<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    load: ResourceId,
    preferences: serde_json::Value,
) -> Result<SavedComposerPreferences, ExchangeError> {
    let owner = session(&webview, rid)?;
    owner
        .http
        .account()
        .ok_or(ExchangeError::Transport(TransportError::SessionUnavailable))?;
    let ticket =
        owner.take_pending::<PendingComposerPreferences>(load, ExchangeError::Cancelled)?;
    owner
        .with_history(&webview.state::<AccountSessions>(), move |view| {
            let preferences: ObservedComposerPreferences =
                serde_json::from_value(preferences).map_err(|_| HistoryError::InvalidDirectory)?;
            view.store_composer_preferences_read(ticket.0, &preferences)
        })
        .await
}

#[tauri::command]
pub(crate) fn cancel_composer_preferences_read<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    load: ResourceId,
) -> Result<(), ExchangeError> {
    session(&webview, rid)?
        .take_pending::<PendingComposerPreferences>(load, ExchangeError::Cancelled)
        .map(drop)
}

#[tauri::command]
pub(crate) async fn begin_composer_preference_write<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    change: ComposerPreferenceChange,
) -> Result<Option<ResourceId>, ExchangeError> {
    let owner = session(&webview, rid)?;
    let file = owner
        .with_history(&webview.state::<AccountSessions>(), move |view| {
            view.reserve_composer_preference(change)
        })
        .await?;
    file.map(|file| {
        let released = CancellationToken::new();
        owner.retain_until_retired(
            ReservedComposerPreference {
                _file: file,
                change,
                released: released.clone(),
            },
            released,
        )
    })
    .transpose()
}

#[tauri::command]
pub(crate) async fn store_composer_preference<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    reservation: ResourceId,
) -> Result<(), ExchangeError> {
    let owner = session(&webview, rid)?;
    owner
        .http
        .account()
        .ok_or(ExchangeError::Transport(TransportError::SessionUnavailable))?;
    let reserved = owner
        .open_resources()?
        .get::<ReservedComposerPreference>(reservation)
        .map_err(|_| ExchangeError::Cancelled)?;
    owner
        .with_history(&webview.state::<AccountSessions>(), move |view| {
            reserved.store(view)
        })
        .await
}

#[tauri::command]
pub(crate) fn end_composer_preference_write<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    reservation: ResourceId,
) {
    if let Ok(owner) = session(&webview, rid)
        && let Ok(mut resources) = owner.open_resources()
    {
        let _ = resources.take::<ReservedComposerPreference>(reservation);
    }
}
