use super::{exchange::ExchangeError, session};
use crate::{
    history::{AccountHistory, ComposerPreferenceChange, SavedComposerPreferences},
    sessions::AccountSessions,
};
use tauri::{Manager, ResourceId, Runtime, Webview};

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

#[tauri::command]
pub(crate) async fn store_composer_preference<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    change: ComposerPreferenceChange,
) -> Result<(), ExchangeError> {
    session(&webview, rid)?
        .with_history(&webview.state::<AccountSessions>(), move |view| {
            view.store_composer_preference(change)
        })
        .await
}
