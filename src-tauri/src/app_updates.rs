use std::time::Duration;
use tauri::{
    AppHandle, Emitter, Manager, Runtime, State,
    menu::{MenuEvent, MenuItem},
};
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio::sync::Mutex;

const MENU_ID: &str = "ummka_check_for_updates";

#[derive(Default)]
pub struct PendingUpdate(Mutex<Option<Update>>);

#[derive(serde::Serialize)]
pub struct Offer {
    version: String,
    notes: Option<String>,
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
pub fn enable_update_menu<R: Runtime>(app: AppHandle<R>, russian: bool) -> Result<(), String> {
    let menu = app.menu().ok_or("application menu unavailable")?;
    let items = menu.items().map_err(|e| e.to_string())?;
    let submenu = items
        .first()
        .and_then(|item| item.as_submenu())
        .ok_or("application menu missing")?;
    if submenu.get(MENU_ID).is_none() {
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
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())?
        .check()
        .await
        .map_err(|e| e.to_string())?;
    let offer = update.as_ref().map(|u| Offer {
        version: u.version.clone(),
        notes: u.body.clone(),
    });
    *slot = update;
    Ok(offer)
}

#[tauri::command]
pub async fn install_app_update<R: Runtime>(
    app: AppHandle<R>,
    pending: State<'_, PendingUpdate>,
    version: String,
) -> Result<(), String> {
    let slot = pending.0.lock().await;
    let executable = std::env::current_exe().map_err(|e| e.to_string())?;
    let in_bundle = executable.ancestors().nth(3).is_some_and(|bundle| {
        bundle.extension().is_some_and(|ext| ext == "app")
            && executable.parent() == Some(bundle.join("Contents/MacOS").as_path())
    });
    if !in_bundle {
        return Err("Run Ummka from its application bundle".to_owned());
    }
    let update = slot
        .as_ref()
        .filter(|u| u.version == version)
        .ok_or("update changed")?;
    update
        .download_and_install(|_, _| {}, || {})
        .await
        .map_err(|e| e.to_string())?;
    app.restart()
}

#[cfg(test)]
mod tests;
