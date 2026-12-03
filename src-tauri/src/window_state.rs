use objc2::MainThreadMarker;
use objc2_app_kit::{NSWindow, NSWindowStyleMask};
use objc2_foundation::{NSUserDefaults, ns_string};
use std::cell::Cell;
use tauri::{AppHandle, Manager, Runtime, WebviewWindow, WindowEvent};

thread_local! {
    static EXITING_FULLSCREEN: Cell<bool> = const { Cell::new(false) };
}

fn enabled<R: Runtime>(app: &AppHandle<R>) -> bool {
    // Fixture processes share a bundle identifier but expect controlled geometry.
    !app.config().plugins.0.contains_key("ummkaFixture")
}

pub(crate) fn restore<R: Runtime>(
    window: &WebviewWindow<R>,
    native: &NSWindow,
) -> tauri::Result<()> {
    if !enabled(window.app_handle()) {
        return Ok(());
    }
    let defaults = NSUserDefaults::standardUserDefaults();
    let zoomed = defaults.boolForKey(ns_string!("MainWindowZoomed"));
    let fullscreen = defaults.boolForKey(ns_string!("MainWindowFullscreen"));
    let frame = ns_string!("MainWindow");
    if !native.setFrameUsingName(frame) {
        native.saveFrameUsingName(frame);
    }
    if zoomed && !native.isZoomed() {
        native.zoom(None);
    }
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

pub(crate) fn save_fullscreen<R: Runtime>(app: &AppHandle<R>, fullscreen: bool) {
    if enabled(app) {
        NSUserDefaults::standardUserDefaults()
            .setBool_forKey(fullscreen, ns_string!("MainWindowFullscreen"));
    }
}

pub(crate) fn begin_fullscreen_exit<R: Runtime>(app: &AppHandle<R>) {
    EXITING_FULLSCREEN.set(enabled(app));
}

pub(crate) fn finish_fullscreen_exit(native: &NSWindow) {
    if EXITING_FULLSCREEN.get()
        && !NSUserDefaults::standardUserDefaults().boolForKey(ns_string!("MainWindowZoomed"))
    {
        // AppKit can leave the window at its startup geometry after a restored fullscreen session.
        native.setFrameUsingName(ns_string!("MainWindow"));
    }
    EXITING_FULLSCREEN.set(false);
}

pub(crate) fn save_before_exit<R: Runtime>(app: &AppHandle<R>) {
    // The last native resize can precede its queued Tauri event.
    if enabled(app)
        && let Some(main) = app.get_webview_window("main")
    {
        save_windowed(&main);
    }
}
