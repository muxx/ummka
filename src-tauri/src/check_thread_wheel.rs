use std::ffi::c_void;
use tauri::{Runtime, WebviewWindow};
use tokio::sync::oneshot;

#[tauri::command]
pub(crate) async fn check_thread_wheel<R: Runtime>(
    window: WebviewWindow<R>,
    x: f64,
    y: f64,
    delta: i32,
    phase: u32,
    momentum: u32,
) -> Result<(), &'static str> {
    unsafe extern "C" {
        fn ummka_fixture_wheel(
            view: *mut c_void,
            x: f64,
            y: f64,
            delta: i32,
            phase: u32,
            momentum: u32,
        ) -> bool;
    }
    if !x.is_finite()
        || !y.is_finite()
        || !(0..=2000).contains(&delta)
        || !matches!(phase, 0 | 1 | 2 | 4)
        || momentum > 3
    {
        return Err("invalid fixture wheel input");
    }
    let (send, received) = oneshot::channel();
    window
        .with_webview(move |webview| {
            // Tauri supplies the live WKWebView on the main thread.
            let delivered = unsafe {
                ummka_fixture_wheel(webview.inner().cast(), x, y, delta, phase, momentum)
            };
            let _ = send.send(delivered);
        })
        .map_err(|_| "missing fixture WebView")?;
    match received.await {
        Ok(true) => Ok(()),
        _ => Err("fixture wheel delivery failed"),
    }
}
