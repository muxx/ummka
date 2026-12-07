use objc2::MainThreadMarker;
use objc2_app_kit::{NSWindow, NSWindowStyleMask};
use objc2_foundation::{NSUserDefaults, ns_string};
use std::cell::Cell;
use tauri::{AppHandle, Manager, Runtime, WebviewWindow, WindowEvent};

thread_local! {
    static EXITING_FULLSCREEN: Cell<bool> = const { Cell::new(false) };
}

fn enabled<R: Runtime>(app: &AppHandle<R>) -> bool {
    !app.config().plugins.0.contains_key("ummkaFixture")
        || (cfg!(feature = "webview-check")
            && std::env::var("UMMKA_CHECK_SCENARIO").as_deref() == Ok("fullscreen-chrome"))
}

#[cfg(feature = "webview-check")]
fn reset_fixture_placement(defaults: &NSUserDefaults) {
    // All signed HTTP fixture launches share a preferences domain. Start this
    // scenario at the configured window size even after an interrupted run.
    for key in [
        ns_string!("NSWindow Frame MainWindow"),
        ns_string!("MainWindowZoomed"),
        ns_string!("MainWindowFullscreen"),
    ] {
        defaults.removeObjectForKey(key);
    }
}

pub(crate) fn restore<R: Runtime>(
    window: &WebviewWindow<R>,
    native: &NSWindow,
) -> tauri::Result<()> {
    let app = window.app_handle();
    if !enabled(app) {
        return Ok(());
    }
    let defaults = NSUserDefaults::standardUserDefaults();
    #[cfg(feature = "webview-check")]
    if app.config().plugins.0.contains_key("ummkaFixture") {
        assert_eq!(app.config().identifier, "io.github.muxx.ummka.http-check");
        reset_fixture_placement(&defaults);
    }
    let fullscreen = defaults.boolForKey(ns_string!("MainWindowFullscreen"));
    restore_windowed(native, &defaults);
    if fullscreen {
        // AppKit can refuse the transition asynchronously. Only a completed
        // entry records fullscreen again.
        defaults.setBool_forKey(false, ns_string!("MainWindowFullscreen"));
        window.set_fullscreen(true)?;
    }
    let main = window.clone();
    window.on_window_event(move |event| {
        if matches!(
            event,
            WindowEvent::Moved(_) | WindowEvent::Resized(_) | WindowEvent::CloseRequested { .. }
        ) {
            save_windowed(&main);
        }
    });
    Ok(())
}

fn restore_windowed(native: &NSWindow, defaults: &NSUserDefaults) {
    let zoomed = defaults.boolForKey(ns_string!("MainWindowZoomed"));
    let frame = ns_string!("MainWindow");
    if !native.setFrameUsingName(frame) {
        native.saveFrameUsingName(frame);
    }
    // Zoom remembers the frame it starts from for the next unzoom.
    if zoomed && !native.isZoomed() {
        native.zoom(None);
    }
}

fn save_windowed<R: Runtime>(window: &WebviewWindow<R>) {
    if MainThreadMarker::new().is_none()
        || EXITING_FULLSCREEN.get()
        || !matches!(window.is_fullscreen(), Ok(false))
    {
        return;
    }
    let Ok(pointer) = window.ns_window() else {
        return;
    };
    // Tauri owns the NSWindow and dispatches its native events on the main thread.
    let native = unsafe { &*pointer.cast::<NSWindow>() };
    if !native.isVisible()
        || native.isMiniaturized()
        || native.styleMask().contains(NSWindowStyleMask::FullScreen)
    {
        return;
    }
    save_frame(native);
}

fn save_frame(native: &NSWindow) {
    let zoomed = native.isZoomed();
    if !zoomed {
        native.saveFrameUsingName(ns_string!("MainWindow"));
    }
    NSUserDefaults::standardUserDefaults().setBool_forKey(zoomed, ns_string!("MainWindowZoomed"));
}

pub(crate) fn save_before_fullscreen<R: Runtime>(app: &AppHandle<R>, native: &NSWindow) {
    if enabled(app) {
        // WillEnter reports the windowed frame as AppKit starts changing Spaces.
        // The live-event visibility and mode guards do not apply at this boundary.
        save_frame(native);
    }
}

pub(crate) fn record_fullscreen_entry<R: Runtime>(app: &AppHandle<R>) {
    if enabled(app) {
        NSUserDefaults::standardUserDefaults()
            .setBool_forKey(true, ns_string!("MainWindowFullscreen"));
    }
}

pub(crate) fn begin_fullscreen_exit<R: Runtime>(app: &AppHandle<R>) {
    EXITING_FULLSCREEN.set(enabled(app));
}

pub(crate) fn finish_fullscreen_exit(native: &NSWindow) {
    if EXITING_FULLSCREEN.get() {
        // AppKit can lose the ordinary frame behind a zoomed fullscreen window.
        // Restore it before applying Zoom so the next native unzoom can recover it.
        let defaults = NSUserDefaults::standardUserDefaults();
        restore_windowed(native, &defaults);
        defaults.setBool_forKey(false, ns_string!("MainWindowFullscreen"));
        EXITING_FULLSCREEN.set(false);
    }
}

pub(crate) fn save_before_exit<R: Runtime>(app: &AppHandle<R>) {
    // The last native resize can precede its queued Tauri event.
    if enabled(app)
        && let Some(main) = app.get_webview_window("main")
    {
        save_windowed(&main);
    }
}
