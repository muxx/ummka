use super::{exchange::ExchangeError, session};
use crate::{history::AccountHistory, sessions::AccountSessions};
use tauri::{Manager, ResourceId, Runtime, Webview};

#[tauri::command]
pub(crate) async fn read_gif_favorites<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
) -> Result<Vec<String>, ExchangeError> {
    session(&webview, rid)?
        .with_history(
            &webview.state::<AccountSessions>(),
            AccountHistory::read_gif_favorites,
        )
        .await
}

#[tauri::command]
pub(crate) async fn add_gif_favorite<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    id: String,
) -> Result<(), ExchangeError> {
    session(&webview, rid)?
        .with_history(&webview.state::<AccountSessions>(), move |view| {
            view.add_gif_favorite(&id)
        })
        .await
}

#[tauri::command]
pub(crate) async fn remove_gif_favorite<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    id: String,
) -> Result<(), ExchangeError> {
    session(&webview, rid)?
        .with_history(&webview.state::<AccountSessions>(), move |view| {
            view.remove_gif_favorite(&id)
        })
        .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::history::HistoryError;

    #[test]
    fn a_full_list_and_an_invalid_id_reach_the_webview_as_codes() {
        for (cause, code) in [
            (HistoryError::GifFavoriteLimit, "gif_favorite_limit"),
            (HistoryError::InvalidGifFavorite, "invalid_history_request"),
        ] {
            assert_eq!(
                serde_json::to_value(ExchangeError::from(cause)).unwrap(),
                code
            );
        }
    }
}
