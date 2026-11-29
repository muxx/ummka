//! A separate application process opens bytes acquired before its previous process exited.
mod image_variants;

use super::open_transport;
use crate::rest::TransportError;
use crate::sessions::AccountSessions;
use sha2::{Digest, Sha256};
use std::io::Read;
use tauri::{Manager, Runtime, Webview};
use tokio_util::sync::CancellationToken;

const USER: &str = "Abc01234567890123456789012";
const ID: &str = "CacheRestart01234567890123";
const ACQUIRED_ID: &str = "kkkkkkkkkkkkkkkkkkkkkkkkkk";
const OBSERVED_ID: &str = "vvvvvvvvvvvvvvvvvvvvvvvvvv";
const SIZE: usize = 2 * 1024 * 1024 + 9;

async fn seed(sessions: &AccountSessions, origin: &str) -> Result<(), TransportError> {
    let site = format!("{origin}/original-restart");
    sessions
        .activate(&site, USER, "fixture-restart-original")
        .await?;
    let signed = open_transport(&site)?.for_account(sessions, USER).await?;
    signed
        .original_cache(sessions)
        .await
        .map_err(|_| TransportError::HistoryStorageUnavailable)?
        .obtain(ID, &CancellationToken::new())
        .await
        .map_err(|_| TransportError::HistoryStorageUnavailable)?;
    Ok(())
}

fn origin<R: Runtime>(app: &tauri::AppHandle<R>) -> Result<String, &'static str> {
    let port = app.config().plugins.0["ummkaFixture"]["dataPort"]
        .as_u64()
        .ok_or("port")?;
    Ok(format!("https://127.0.0.1:{port}"))
}

pub(super) fn finish_online<R: Runtime>(view: &Webview<R>) {
    let view = view.clone();
    tauri::async_runtime::spawn(async move {
        let app = view.app_handle();
        let origin = origin(app).expect("native fixture data port");
        if seed(&app.state::<AccountSessions>(), &origin)
            .await
            .is_err()
        {
            println!("UMMKA_WEBVIEW_CHECK FAIL seed original");
            #[cfg(target_os = "macos")]
            app.exit(1);
            return;
        }
        if let Err(error) = image_variants::seed(app).await {
            eprintln!("UMMKA_WEBVIEW_CHECK FAIL seed image representations {error}");
            #[cfg(target_os = "macos")]
            app.exit(1);
            return;
        }
        #[cfg(target_os = "macos")]
        super::window_check::run(&view);
        #[cfg(target_os = "android")]
        crate::authentication::system_browser::android_check::run(&view);
    });
}

async fn verify_then_remove<R: Runtime>(
    app: &tauri::AppHandle<R>,
    site: &str,
    files: &[&str],
) -> Result<(), &'static str> {
    let result = async {
        for file_id in files {
            verify(app, site, file_id).await?;
        }
        Ok(())
    }
    .await;
    let cleanup = app
        .state::<AccountSessions>()
        .forget(site, USER)
        .await
        .map_err(|_| "remove fixture account");
    result.and(cleanup)
}

async fn verify<R: Runtime>(
    app: &tauri::AppHandle<R>,
    site: &str,
    file_id: &str,
) -> Result<(), &'static str> {
    let sessions = app.state::<AccountSessions>();
    let signed = open_transport(site)
        .map_err(|_| "HTTP pool")?
        .for_account(&sessions, USER)
        .await
        .map_err(|_| "cold session")?;
    let cache = signed
        .original_cache(&sessions)
        .await
        .map_err(|_| "cold owner")?;
    let mut file = cache
        .open(file_id)
        .await
        .map_err(|_| "open")?
        .ok_or("missing file")?;
    tauri::async_runtime::spawn_blocking(move || {
        let mut buffer = [0; 8192];
        let mut size = 0;
        let mut digest = Sha256::new();
        loop {
            let length = file.read(&mut buffer).map_err(|_| "read")?;
            if length == 0 {
                break;
            }
            size += length;
            digest.update(&buffer[..length]);
        }
        const HASH: [u8; 32] = [
            69, 64, 137, 196, 110, 249, 67, 241, 147, 166, 97, 60, 138, 119, 13, 54, 202, 202, 169,
            27, 136, 226, 75, 238, 104, 92, 186, 75, 120, 134, 4, 196,
        ];
        if size != SIZE || digest.finalize()[..] != HASH {
            return Err("digest");
        }
        Ok(())
    })
    .await
    .map_err(|_| "worker")?
}

pub(super) fn finish_restart<R: Runtime>(webview: &Webview<R>) {
    let app = webview.app_handle().clone();
    tauri::async_runtime::spawn(async move {
        let images = image_variants::verify_then_remove(&app).await;
        let result = async {
            let origin = origin(&app)?;
            let restart =
                verify_then_remove(&app, &format!("{origin}/original-restart"), &[ID]).await;
            let acquired = verify_then_remove(
                &app,
                &format!("{origin}/original-acquisition"),
                &[ACQUIRED_ID, OBSERVED_ID],
            )
            .await;
            restart.and(acquired)
        }
        .await
        .and(images);
        match &result {
            Ok(()) => println!("UMMKA_WEBVIEW_CHECK registry-removed"),
            Err(error) => eprintln!("UMMKA_WEBVIEW_CHECK FAIL original restart {error}"),
        }
        #[cfg(not(target_os = "android"))]
        app.exit(i32::from(result.is_err()));
    });
}
