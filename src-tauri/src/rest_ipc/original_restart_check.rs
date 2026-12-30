//! A separate application process opens bytes acquired before its previous process exited.
mod image_variants;

use super::open_transport;
use crate::rest::{TransportError, file_transfer::FileRepresentation};
use crate::sessions::AccountSessions;
use crate::webview_check_output::finish;
#[cfg(target_os = "android")]
use crate::webview_check_output::receipt;
use sha2::{Digest, Sha256};
use std::io::Read;
use tauri::{Manager, Runtime, Webview};
use tokio_util::sync::CancellationToken;

const USER: &str = "Abc01234567890123456789012";
const ID: &str = "CacheRestart01234567890123";
const ACQUIRED_ID: &str = "kkkkkkkkkkkkkkkkkkkkkkkkkk";
const OBSERVED_ID: &str = "vvvvvvvvvvvvvvvvvvvvvvvvvv";
const SIZE: usize = 2 * 1024 * 1024 + 9;

async fn seed(
    sessions: &AccountSessions,
    site: &str,
    representations: &[FileRepresentation],
) -> Result<(), TransportError> {
    sessions
        .activate(site, USER, "fixture-restart-original")
        .await?;
    obtain(sessions, site, representations).await
}

async fn obtain(
    sessions: &AccountSessions,
    site: &str,
    representations: &[FileRepresentation],
) -> Result<(), TransportError> {
    let signed = open_transport(site)?.for_account(sessions, USER).await?;
    let cache = signed
        .original_cache(sessions)
        .await
        .map_err(|_| TransportError::HistoryStorageUnavailable)?;
    let cancel = CancellationToken::new();
    for representation in representations {
        cache
            .obtain_representation(ID, *representation, &cancel)
            .await
            .map_err(|_| TransportError::HistoryStorageUnavailable)?;
    }
    Ok(())
}

async fn seed_pdfs(sessions: &AccountSessions, origin: &str) -> Result<(), TransportError> {
    for (scope, user, ids) in [
        ("pdf-first", USER, &b"flbus"[..]),
        ("pdf-second", "bbbbbbbbbbbbbbbbbbbbbbbbbb", &b"f"[..]),
    ] {
        let site = format!("{origin}/{scope}");
        sessions
            .activate(&site, user, &format!("fixture-{scope}"))
            .await?;
        let signed = open_transport(&site)?.for_account(sessions, user).await?;
        let cache = signed
            .original_cache(sessions)
            .await
            .map_err(|_| TransportError::HistoryStorageUnavailable)?;
        for ch in ids {
            let id = char::from(*ch).to_string().repeat(26);
            cache
                .obtain(&id, &CancellationToken::new())
                .await
                .map_err(|_| TransportError::HistoryStorageUnavailable)?;
        }
    }
    Ok(())
}

fn origin<R: Runtime>(app: &tauri::AppHandle<R>, port: &str) -> Result<String, &'static str> {
    let port = app.config().plugins.0["ummkaFixture"][port]
        .as_u64()
        .ok_or("port")?;
    Ok(format!("https://127.0.0.1:{port}"))
}

pub(super) fn finish_online<R: Runtime>(view: &Webview<R>) {
    let view = view.clone();
    tauri::async_runtime::spawn(async move {
        let app = view.app_handle();
        let data = origin(app, "dataPort").expect("native fixture data port");
        let cache = origin(app, "cacheRestartPort").expect("native fixture cache port");
        let sessions = app.state::<AccountSessions>();
        let seed_result = async {
            seed(
                &sessions,
                &format!("{data}/original-restart"),
                &[FileRepresentation::Original],
            )
            .await?;
            seed_pdfs(&sessions, &cache).await
        }
        .await;
        if let Err(error) = seed_result {
            finish(
                |status| app.exit(status),
                format_args!("FAIL"),
                Some(format_args!("Could not seed original/PDF: {error}")),
            );
            return;
        }
        if let Err(error) = image_variants::seed(app).await {
            finish(
                |status| app.exit(status),
                format_args!("FAIL"),
                Some(format_args!(
                    "Could not seed image representations: {error}"
                )),
            );
            return;
        }
        #[cfg(target_os = "macos")]
        super::window_check::run(&view);
        #[cfg(target_os = "android")]
        {
            for (suffix, representations) in [
                (
                    "viewer",
                    [FileRepresentation::Thumbnail, FileRepresentation::Preview].as_slice(),
                ),
                ("viewer-other", [FileRepresentation::Original].as_slice()),
            ] {
                if let Err(error) =
                    seed(&sessions, &format!("{data}/{suffix}"), representations).await
                {
                    finish(
                        |status| app.exit(status),
                        format_args!("FAIL"),
                        Some(format_args!("Could not seed viewer {suffix}: {error}")),
                    );
                    return;
                }
            }
            view.eval("location.replace('/?viewer')")
                .expect("start viewer fixture");
            if receipt(format_args!("viewer-started")).is_err() {
                app.exit(1);
            }
        }
    });
}

// On both platforms the parser keeps the descriptor it received at open, even
// when the OS evicts that cache entry and a later writer reuses the same name.
async fn verify_evicted_pdf(sessions: &AccountSessions, site: String) -> Result<(), &'static str> {
    use crate::{
        history::originals::OriginalStart,
        pdf::{Document, PdfError},
    };
    let session = sessions
        .restore(&site, USER)
        .await
        .map_err(|_| "PDF owner")?;
    let mut history = sessions
        .open_history(session)
        .await
        .map_err(|_| "PDF history")?;
    tauri::async_runtime::spawn_blocking(move || {
        let id = "f".repeat(26);
        let cached = history
            .open_original(&id)
            .map_err(|_| "PDF cache")?
            .ok_or("PDF missing")?;
        let (existing, _) = Document::open(cached).map_err(|_| "opening stored PDF")?;
        history
            .evict_original_for_check(&id)
            .map_err(|_| "eviction")?;
        let OriginalStart::Write(attempt, mut writer) =
            history.start_original(&id).map_err(|_| "reserve")?
        else {
            return Err("entry survived eviction");
        };
        std::io::Write::write_all(&mut writer, b"new non-PDF object")
            .map_err(|_| "replacement bytes")?;
        let replacement = history
            .publish_original(attempt, || Ok(()))
            .map_err(|_| "publish")?;
        if !matches!(Document::open(replacement), Err(PdfError::Invalid)) {
            return Err("new open reused old PDF");
        }
        let page = existing.read(2).map_err(|_| "old page after replacement")?;
        if page.text != "Polar page two" {
            return Err("old PDF read different bytes");
        }
        Ok(())
    })
    .await
    .map_err(|_| "PDF worker")?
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

// Eviction replaces the PDF bytes and removes the account. Android needs
// both for the second offline WebView at 320 dpi.
async fn finish_pdf<R: Runtime>(app: &tauri::AppHandle<R>) -> Result<(), &'static str> {
    let cache = origin(app, "cacheRestartPort")?;
    let site = format!("{cache}/pdf-first");
    let sessions = app.state::<AccountSessions>();
    let pdf = verify_evicted_pdf(&sessions, site.clone()).await;
    let cleanup = sessions
        .forget(&site, USER)
        .await
        .map_err(|_| "remove PDF fixture");
    pdf.and(cleanup)
}

async fn finish_originals<R: Runtime>(app: &tauri::AppHandle<R>) -> Result<(), &'static str> {
    let images = image_variants::verify_then_remove(app).await;
    let data = origin(app, "dataPort")?;
    let restart = verify_then_remove(app, &format!("{data}/original-restart"), &[ID]).await;
    let acquired = verify_then_remove(
        app,
        &format!("{data}/original-acquisition"),
        &[ACQUIRED_ID, OBSERVED_ID],
    )
    .await;
    restart.and(acquired).and(images)
}

pub(super) fn finish_restart<R: Runtime>(webview: &Webview<R>, phase: &str) {
    let app = webview.app_handle().clone();
    let phase = phase.to_owned();
    tauri::async_runtime::spawn(async move {
        let result = if phase == "registry-confirmed" {
            finish_pdf(&app).await
        } else {
            finish_originals(&app).await
        };
        match result {
            Ok(()) => finish(|status| app.exit(status), format_args!("{phase}"), None),
            Err(error) => finish(
                |status| app.exit(status),
                format_args!("FAIL"),
                Some(format_args!("Original restart failed: {error}")),
            ),
        }
    });
}

#[cfg(target_os = "android")]
pub(super) fn prepare_viewer<R: Runtime>(view: &Webview<R>, new_login: bool) {
    let view = view.clone();
    tauri::async_runtime::spawn(async move {
        let app = view.app_handle();
        let site = format!(
            "{}/viewer",
            origin(app, "dataPort").expect("viewer fixture port")
        );
        let sessions = app.state::<AccountSessions>();
        let result = if new_login {
            seed(&sessions, &site, &[FileRepresentation::Original]).await
        } else {
            obtain(&sessions, &site, &[FileRepresentation::Original]).await
        };
        if let Err(error) = result {
            let phase = if new_login {
                "viewer-reenter"
            } else {
                "viewer-refetch"
            };
            finish(
                |status| app.exit(status),
                format_args!("FAIL {phase}"),
                Some(format_args!("Could not prepare viewer original: {error}")),
            );
            return;
        }
        let destination = if new_login {
            "viewer-restored"
        } else {
            "viewer-refetched"
        };
        view.eval(format!("location.replace('/?{destination}')"))
            .expect("restore viewer fixture");
    });
}
