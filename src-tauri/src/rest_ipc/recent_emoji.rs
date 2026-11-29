use super::{exchange::ExchangeError, session};
use crate::{
    history::{AccountHistory, RecentEmoji},
    sessions::AccountSessions,
};
use tauri::{Manager, ResourceId, Runtime, Webview};

#[tauri::command]
pub(crate) async fn read_recent_emoji<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
) -> Result<Vec<RecentEmoji>, ExchangeError> {
    session(&webview, rid)?
        .with_history(
            &webview.state::<AccountSessions>(),
            AccountHistory::read_recent_emoji,
        )
        .await
}

#[tauri::command]
pub(crate) async fn remember_recent_emoji<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    choice: RecentEmoji,
) -> Result<(), ExchangeError> {
    session(&webview, rid)?
        .with_history(&webview.state::<AccountSessions>(), move |view| {
            view.remember_recent_emoji(&choice)
        })
        .await
}
