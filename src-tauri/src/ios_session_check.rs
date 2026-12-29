//! Simulator only. The driver receives a result, never a credential or callback.
use tauri::{Manager, Runtime, Webview};
const STAGE: &str = "UMMKA_IOS_SESSION_CHECK";

fn report(stage: &str, passed: bool) {
    let directory = std::path::PathBuf::from(std::env::var_os("HOME").unwrap()).join("tmp");
    let target = directory.join(format!("session-{stage}"));
    let pending = target.with_extension("pending");
    std::fs::write(&pending, if passed { "passed" } else { "failed" }).unwrap();
    std::fs::rename(pending, target).unwrap();
}

pub(crate) fn storage() {
    let Ok(stage) = std::env::var(STAGE) else {
        return;
    };
    if matches!(stage.as_str(), "save" | "restore" | "cleanup") {
        std::thread::spawn(move || {
            let result =
                tauri::async_runtime::block_on(crate::credentials::ios::checks::exercise(&stage));
            report(&stage, result.is_ok());
        });
    }
}

pub(crate) fn browser<R: Runtime>(view: &Webview<R>) {
    if std::env::var(STAGE).as_deref() != Ok("browser") {
        return;
    }
    let window = view.get_webview_window("main").unwrap();
    tauri::async_runtime::spawn(async move {
        let result = crate::authentication::system_browser::check_ios(window).await;
        report("browser", result.is_ok());
    });
}
