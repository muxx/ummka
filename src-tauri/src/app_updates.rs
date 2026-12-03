use std::{
    io::Write,
    os::unix::process::CommandExt,
    path::Path,
    process::{Child, Command, Stdio},
    time::Duration,
};
use tauri::{
    AppHandle, Emitter, Manager, Runtime, State,
    menu::{MenuEvent, MenuItem},
};
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio::sync::Mutex;

const MENU_ID: &str = "ummka_check_for_updates";

#[derive(Default)]
pub struct PendingUpdate(Mutex<Option<Candidate>>);

struct Candidate {
    update: Update,
    archive: Option<Vec<u8>>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Offer {
    version: String,
    downloaded: bool,
    read_only_volume: bool,
}

pub fn menu_event<R: Runtime>(app: &AppHandle<R>, event: MenuEvent) {
    if event.id().as_ref() == MENU_ID
        && let Some(main) = app.get_webview_window("main")
    {
        let _ = main.show();
        let _ = main.set_focus();
        let _ = main.emit("ummka-check-updates", ());
    }
}

#[tauri::command]
pub fn set_update_menu<R: Runtime>(
    app: AppHandle<R>,
    russian: bool,
    visible: bool,
) -> Result<(), String> {
    let menu = app.menu().ok_or("application menu unavailable")?;
    let items = menu.items().map_err(|e| e.to_string())?;
    let submenu = items
        .first()
        .and_then(|item| item.as_submenu())
        .ok_or("application menu missing")?;
    if let Some(item) = submenu.get(MENU_ID) {
        if !visible {
            submenu.remove(&item).map_err(|e| e.to_string())?;
        }
    } else if visible {
        let label = if russian {
            "Проверить обновления…"
        } else {
            "Check for Updates…"
        };
        let item = MenuItem::with_id(&app, MENU_ID, label, true, None::<&str>)
            .map_err(|e| e.to_string())?;
        submenu.insert(&item, 1).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn check_app_update<R: Runtime>(
    app: AppHandle<R>,
    pending: State<'_, PendingUpdate>,
) -> Result<Option<Offer>, String> {
    let mut slot = pending.0.lock().await;
    let update = app
        .updater_builder()
        .configure_client(|client| {
            client
                .connect_timeout(Duration::from_secs(15))
                .read_timeout(Duration::from_secs(30))
        })
        .build()
        .map_err(|e| e.to_string())?
        .check()
        .await
        .map_err(|e| e.to_string())?;
    *slot = update.map(|update| {
        let archive = slot
            .take()
            .filter(|old| {
                old.update.signature == update.signature && old.update.version == update.version
            })
            .and_then(|old| old.archive);
        Candidate { update, archive }
    });
    let Some(candidate) = slot.as_ref() else {
        return Ok(None);
    };
    let executable = std::env::current_exe().map_err(|e| e.to_string())?;
    Ok(Some(Offer {
        version: candidate.update.version.clone(),
        downloaded: candidate.archive.is_some(),
        read_only_volume: read_only_volume(&executable).map_err(|e| e.to_string())?,
    }))
}

fn read_only_volume(executable: &std::path::Path) -> rustix::io::Result<bool> {
    use rustix::fs::{StatVfsMountFlags, statvfs};
    Ok(statvfs(executable)?
        .f_flag
        .contains(StatVfsMountFlags::RDONLY))
}

#[tauri::command]
pub async fn download_app_update(
    pending: State<'_, PendingUpdate>,
    version: String,
) -> Result<(), String> {
    let mut slot = pending.0.lock().await;
    let candidate = slot
        .as_mut()
        .filter(|c| c.update.version == version)
        .ok_or("update changed")?;
    candidate.archive = Some(
        candidate
            .update
            .download(|_, _| {}, || {})
            .await
            .map_err(|e| e.to_string())?,
    );
    Ok(())
}

#[tauri::command]
pub async fn install_app_update<R: Runtime>(
    app: AppHandle<R>,
    pending: State<'_, PendingUpdate>,
    version: String,
) -> Result<(), String> {
    let mut slot = pending.0.lock().await;
    let executable = std::env::current_exe().map_err(|e| e.to_string())?;
    let bundle = executable
        .ancestors()
        .nth(3)
        .filter(|bundle| {
            bundle.extension().is_some_and(|ext| ext == "app")
                && executable.parent() == Some(bundle.join("Contents/MacOS").as_path())
        })
        .ok_or("Run Ummka from its application bundle")?;
    let update = slot
        .as_ref()
        .filter(|c| c.update.version == version)
        .ok_or("update changed")?;
    let archive = update.archive.as_ref().ok_or("download the update first")?;
    let mut launcher = prepare_relaunch(std::process::id(), bundle).map_err(|e| e.to_string())?;
    if let Err(error) = update.update.install(archive) {
        drop(launcher.stdin.take());
        let _ = launcher.wait();
        return Err(error.to_string());
    }
    launcher
        .stdin
        .take()
        .expect("piped launcher stdin")
        .write_all(b"installed\n")
        .map_err(|e| e.to_string())?;
    *slot = None;
    app.exit(0);
    Ok(())
}

// Tauri's macOS restart uses open -n while the old app still owns its Dock tile.
// A child survives the orderly exit and asks LaunchServices to open the installed bundle.
fn prepare_relaunch(pid: u32, bundle: &Path) -> std::io::Result<Child> {
    Command::new("/bin/sh")
        .args([
            "-c",
            include_str!("app_updates/relaunch.sh"),
            "ummka-relaunch",
        ])
        .arg(pid.to_string())
        .arg(bundle)
        .args(std::env::args_os().skip(1))
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .process_group(0)
        .spawn()
}

#[cfg(test)]
mod tests;
