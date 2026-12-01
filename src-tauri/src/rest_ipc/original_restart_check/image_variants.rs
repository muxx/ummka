//! The fixture stops its dedicated HTTPS service after returning the preview to the online process.
use super::{ID, USER, open_transport};
use crate::rest::file_transfer::FileRepresentation::{Original, Preview, Thumbnail};
use crate::sessions::AccountSessions;
use sha2::{Digest, Sha256};
use std::io::Read;
use tauri::{Manager, Runtime};
use tokio_util::sync::CancellationToken;

fn site<R: Runtime>(app: &tauri::AppHandle<R>) -> Result<String, &'static str> {
    Ok(format!(
        "{}/image-restart",
        super::origin(app, "cacheRestartPort")?
    ))
}

pub(super) async fn seed<R: Runtime>(app: &tauri::AppHandle<R>) -> Result<(), &'static str> {
    let site = site(app)?;
    let sessions = app.state::<AccountSessions>();
    let pixel_port = app.config().plugins.0["ummkaFixture"]["imagePixelPort"]
        .as_u64()
        .ok_or("image pixel fixture port")?;
    for (scope, user) in [
        ("pixels", USER),
        ("pixel-peer", "bbbbbbbbbbbbbbbbbbbbbbbbbb"),
        ("pixel-logout", "llllllllllllllllllllllllll"),
    ] {
        sessions
            .activate(
                &format!("https://127.0.0.1:{pixel_port}/{scope}"),
                user,
                &format!("fixture-{scope}"),
            )
            .await
            .map_err(|_| "pixel account")?;
    }
    sessions
        .activate(&site, USER, "fixture-cached-images")
        .await
        .map_err(|_| "image fixture session")?;
    check(&sessions, &site, true).await
}

pub(super) async fn verify_then_remove<R: Runtime>(
    app: &tauri::AppHandle<R>,
) -> Result<(), &'static str> {
    let site = site(app)?;
    let sessions = app.state::<AccountSessions>();
    let result = check(&sessions, &site, false).await;
    let cleanup = sessions
        .forget(&site, USER)
        .await
        .map_err(|_| "remove image account");
    result?;
    cleanup?;
    let _ = crate::webview_check_output::stdout_line(format_args!(
        "Verified three cached image representations with the HTTPS fixture stopped."
    ));
    Ok(())
}

async fn check(sessions: &AccountSessions, site: &str, online: bool) -> Result<(), &'static str> {
    let signed = open_transport(site)
        .map_err(|_| "image transport")?
        .for_account(sessions, USER)
        .await
        .map_err(|_| "image account")?;
    let cache = signed
        .original_cache(sessions)
        .await
        .map_err(|_| "image owner")?;
    for (representation, hash) in [
        (
            Original,
            "951f62ca70265011873401ad9793b528644c377cd3fc5e25d18075eff2740789",
        ),
        (
            Thumbnail,
            "63c8bc6d00ca0177534b3a8e595c4675016cde203dc6574756f5398421ff6278",
        ),
        (
            Preview,
            "d15006c5f7ab9df65aebd2dd679879091dc0c52d6564634d9967e23e24ad9d55",
        ),
    ] {
        let file = if online {
            if cache
                .open_representation(ID, representation)
                .await
                .map_err(|_| "initial image cache")?
                .is_some()
            {
                return Err("unexpected image variant");
            }
            cache
                .obtain_representation(ID, representation, &CancellationToken::new())
                .await
                .map_err(|_| "image transfer")?
        } else {
            cache
                .open_representation(ID, representation)
                .await
                .map_err(|_| "cold image cache")?
                .ok_or("missing image variant")?
        };
        let mut bytes = Vec::new();
        file.take(1024)
            .read_to_end(&mut bytes)
            .map_err(|_| "image bytes")?;
        let digest: String = Sha256::digest(bytes)
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        if digest != hash {
            return Err("wrong image variant");
        }
    }
    if !online {
        let missing = cache
            .open_representation(&"n".repeat(26), Preview)
            .await
            .map_err(|_| "uncached preview")?;
        if missing.is_some() {
            return Err("false image hit");
        }
    }
    Ok(())
}
