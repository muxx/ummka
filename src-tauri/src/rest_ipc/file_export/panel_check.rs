//! Runs only in an isolated macOS WebView fixture with a temporary Keychain, server and directory.
use objc2_app_kit::NSSavePanel;
use objc2_foundation::{NSString, NSURL};
use std::{env, fs, path::PathBuf, time::Duration};
use tauri::{Context, Manager, Runtime, WebviewUrl, Window, Wry};
use tokio::sync::oneshot;
use uuid::Uuid;

pub(crate) fn configure(mut config: Context<Wry>) -> Context<Wry> {
    if let Ok(mode) = env::var("UMMKA_CHECK_FILE_EXPORT") {
        assert!(matches!(
            mode.as_str(),
            "cancel"
                | "save"
                | "cached-cancel"
                | "cached-save"
                | "owner-retired"
                | "cached-owner-retired"
        ));
        let mut location = format!("index.html?file-export={mode}");
        if mode.starts_with("cached-") {
            location.push_str(&format!("&cachePort={}", cache_port()));
        }
        let window = &mut config.config_mut().app.windows[0];
        window.url = WebviewUrl::App(location.into());
        window.title = "ummka file export check".into();
        window.visible = true;
    }
    config
}

fn cache_port() -> u16 {
    env::var("UMMKA_CHECK_CACHE_EXPORT_PORT")
        .expect("isolated export server")
        .parse()
        .expect("port")
}

pub(crate) async fn seed_post(
    sessions: &crate::sessions::AccountSessions,
    site: &str,
) -> Result<(), crate::rest::TransportError> {
    use crate::rest::TransportError;
    use serde_json::json;
    let user = "Abc01234567890123456789012";
    let channel = "c".repeat(26);
    let ids = ["q", "r", "v", "x", "z"].map(|key| key.repeat(26));
    let files = ids
        .iter()
        .map(|id| json!({"id":id,"name":"original.bin"}))
        .collect::<Vec<_>>();
    let post = serde_json::from_value(json!({
        "kind":"save","id":"p".repeat(26),"channelId":channel,"userId":user,
        "createAt":100,"updateAt":100,"editAt":0,"type":"","message":"",
        "hashtags":"","isPinned":false,"attachments":{"fileIds":ids,"files":files}
    }))
    .expect("fixture post");
    let mut history = crate::rest_ipc::open_transport(site)?
        .for_account(sessions, user)
        .await?
        .open_history(sessions)
        .await?;
    tokio::task::spawn_blocking(move || {
        let load = history.begin_channel_load(&channel)?;
        history.apply_channel_events(load, vec![post], vec![], &[])?;
        Ok::<(), crate::history::HistoryError>(())
    })
    .await
    .map_err(|_| TransportError::HistoryStorageUnavailable)?
    .map_err(|_| TransportError::HistoryStorageUnavailable)
}

pub(crate) async fn seed(
    sessions: &crate::sessions::AccountSessions,
) -> Result<(), crate::rest::TransportError> {
    use crate::rest::TransportError;
    let site = format!("https://127.0.0.1:{}/cached-export", cache_port());
    let user = "Abc01234567890123456789012";
    sessions
        .activate(&site, user, "fixture-cached-export")
        .await?;
    seed_post(sessions, &site).await?;
    let signed = crate::rest_ipc::open_transport(&site)?
        .for_account(sessions, user)
        .await?;
    let cache = signed
        .original_cache(sessions)
        .await
        .map_err(|_| TransportError::HistoryStorageUnavailable)?;
    let cancel = tokio_util::sync::CancellationToken::new();
    for letter in ["q", "z"] {
        cache
            .obtain(&letter.repeat(26), &cancel)
            .await
            .map_err(|_| TransportError::HistoryStorageUnavailable)?;
    }
    for representation in [
        crate::rest::file_transfer::FileRepresentation::Thumbnail,
        crate::rest::file_transfer::FileRepresentation::Preview,
    ] {
        cache
            .obtain_representation(&"v".repeat(26), representation, &cancel)
            .await
            .map_err(|_| TransportError::HistoryStorageUnavailable)?;
    }
    Ok(())
}

#[derive(Clone)]
pub(super) struct SheetCheck {
    expected: PathBuf,
    mode: String,
}
pub(super) fn prepare(panel: &NSSavePanel) -> Option<SheetCheck> {
    let mode = env::var("UMMKA_CHECK_FILE_EXPORT").ok()?;
    let directory =
        PathBuf::from(env::var_os("UMMKA_CHECK_EXPORT_DIR").expect("fixture directory"))
            .canonicalize()
            .expect("temporary fixture directory");
    let name = panel.nameFieldStringValue().to_string();
    assert!(matches!(
        (mode.as_str(), name.as_str()),
        ("cancel" | "cached-cancel", "cancel.bin")
            | ("owner-retired" | "cached-owner-retired", "retire.bin")
            | (
                "save" | "cached-save",
                "new.bin" | "replace.bin" | "empty.bin"
            )
    ));
    panel.setPrompt(Some(&NSString::from_str(&format!("Save ummka {name}"))));
    panel.setDirectoryURL(Some(&NSURL::from_directory_path(&directory).unwrap()));
    Some(SheetCheck {
        expected: directory.join(name),
        mode,
    })
}
impl SheetCheck {
    pub(super) fn matches(&self, url: &NSURL) -> bool {
        url.to_file_path()
            .and_then(|path| Some(path.parent()?.canonicalize().ok()?.join(path.file_name()?)))
            .as_ref()
            == Some(&self.expected)
    }

    pub(super) fn observe<R: Runtime>(self, owner: Window<R>, id: Uuid) {
        let check = std::sync::Arc::new(self);
        tauri::async_runtime::spawn(async move {
            for _ in 0..80 {
                let (send, receive) = oneshot::channel();
                let window = owner.clone();
                let check = check.clone();
                if owner
                    .run_on_main_thread(move || {
                        let Some(panel) = super::panel::checked_panel(window.label(), id) else {
                            let _ = send.send(false);
                            return;
                        };
                        let parent = panel.sheetParent();
                        let attached = parent.as_ref().is_some_and(|w| {
                            window
                                .ns_window()
                                .is_ok_and(|native| std::ptr::eq(&**w, native.cast()))
                        });
                        let ready = attached
                            && panel.isVisible()
                            && panel.URL().is_some_and(|url| check.matches(&url));
                        if ready {
                            // This marker refers only to the fixed suggestion inside the private test folder.
                            let signal = check.expected.with_extension("ready");
                            fs::write(signal, format!("{}\n", std::process::id()))
                                .expect("panel observation");
                            match check.mode.as_str() {
                                "cancel" | "cached-cancel" => {
                                    // Exercise the AppKit cancel response of this attached sheet.
                                    unsafe { panel.cancel(None) };
                                }
                                "owner-retired" | "cached-owner-retired" => {
                                    // Use the same owner teardown as WebView reload and window destruction.
                                    let view = window
                                        .app_handle()
                                        .get_webview_window(window.label())
                                        .expect("export fixture WebView");
                                    crate::rest_ipc::clear_connections(view.as_ref());
                                }
                                _ => {}
                            }
                        }
                        let _ = send.send(ready);
                    })
                    .is_err()
                {
                    return;
                }
                if receive.await == Ok(true) {
                    return;
                }
                tokio::time::sleep(Duration::from_millis(50)).await;
            }
            crate::webview_check_output::finish(
                |status| owner.app_handle().exit(status),
                format_args!("FAIL"),
                Some(format_args!(
                    "The native file panel did not present the fixture's selected URL on its own window."
                )),
            );
        });
    }
}
