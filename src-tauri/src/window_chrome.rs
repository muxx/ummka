use block2::RcBlock;
use objc2::{
    MainThreadMarker,
    rc::Retained,
    runtime::{AnyObject, NSObjectProtocol, ProtocolObject},
};
use objc2_app_kit::{
    NSWindow, NSWindowButton, NSWindowDidEnterFullScreenNotification,
    NSWindowDidExitFullScreenNotification, NSWindowDidMoveNotification, NSWindowStyleMask,
    NSWindowWillCloseNotification,
};
use objc2_foundation::{NSIntersectsRect, NSNotification, NSNotificationCenter, NSOperationQueue};
use serde::Serialize;
use std::{cell::RefCell, ptr::NonNull, sync::Mutex};
use tauri::{AppHandle, Emitter, EventTarget, Manager, Runtime, State};

const CHANGE: &str = "desktop-window-chrome-changed";

#[derive(Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Chrome {
    #[default]
    Windowed,
    Fullscreen,
    FullscreenControls,
}

#[derive(Clone, Copy, Default, Serialize)]
pub(crate) struct ChromeSnapshot {
    mode: Chrome,
    revision: u64,
}

#[derive(Default)]
pub(crate) struct WindowChrome(Mutex<ChromeSnapshot>);

#[tauri::command]
pub(crate) fn read_desktop_window_chrome(chrome: State<'_, WindowChrome>) -> ChromeSnapshot {
    *chrome.0.lock().unwrap()
}

fn publish<R: Runtime>(app: &AppHandle<R>, next: Chrome) {
    let snapshot = {
        let chrome = app.state::<WindowChrome>();
        let mut current = chrome.0.lock().unwrap();
        if current.mode == next {
            return;
        }
        current.mode = next;
        current.revision += 1;
        *current
    };
    let _ = app.emit_to(EventTarget::webview("main"), CHANGE, snapshot);
}

type Observer = Retained<ProtocolObject<dyn NSObjectProtocol>>;
thread_local! {
    static OBSERVERS: RefCell<Vec<Observer>> = const { RefCell::new(Vec::new()) };
}

fn remove_observers() {
    let center = NSNotificationCenter::defaultCenter();
    let observers = OBSERVERS.with(|observers| observers.take());
    for observer in observers {
        // Each token came from this notification center on the main thread.
        unsafe { center.removeObserver(ProtocolObject::as_ref(&*observer)) };
    }
}

#[derive(Clone, Copy)]
enum Change {
    Entered,
    Exited,
    ButtonWindowMoved,
    Closed,
}

fn controls_overlap(window: &NSWindow) -> bool {
    let Some(content) = window.contentView() else {
        return false;
    };
    let Some(button) = window.standardWindowButton(NSWindowButton::CloseButton) else {
        return false;
    };
    let Some(owner) = button.window() else {
        return false;
    };
    if !owner.isVisible() || button.isHiddenOrHasHiddenAncestor() {
        return false;
    }
    let content = window.convertRectToScreen(content.convertRect_toView(content.bounds(), None));
    let button = owner.convertRectToScreen(button.convertRect_toView(button.bounds(), None));
    NSIntersectsRect(content, button)
}

fn fullscreen_chrome(window: &NSWindow) -> Chrome {
    if controls_overlap(window) {
        Chrome::FullscreenControls
    } else {
        Chrome::Fullscreen
    }
}

pub(crate) fn install<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<()> {
    let Some(window) = app.get_webview_window("main") else {
        return Err(tauri::Error::WindowNotFound);
    };
    let _main = MainThreadMarker::new().expect("observe the window on the AppKit thread");
    // Tauri owns this NSWindow, and only the main thread dereferences the pointer.
    let native = unsafe { &*window.ns_window()?.cast::<NSWindow>() };
    if native.styleMask().contains(NSWindowStyleMask::FullScreen) {
        publish(app, fullscreen_chrome(native));
    }

    let center = NSNotificationCenter::defaultCenter();
    let queue = NSOperationQueue::mainQueue();
    let target: &AnyObject = native;
    // These are static AppKit notification names. The move observer also receives
    // events from the separate system window that hosts the fullscreen buttons.
    let sources = unsafe {
        [
            (
                NSWindowDidEnterFullScreenNotification,
                Some(target),
                Change::Entered,
            ),
            (
                NSWindowDidExitFullScreenNotification,
                Some(target),
                Change::Exited,
            ),
            (NSWindowDidMoveNotification, None, Change::ButtonWindowMoved),
            (NSWindowWillCloseNotification, Some(target), Change::Closed),
        ]
    };
    let observers = sources
        .into_iter()
        .map(|(name, object, change)| {
            let app = app.clone();
            let window = window.clone();
            let callback = RcBlock::new(move |event: NonNull<NSNotification>| {
                if MainThreadMarker::new().is_none() {
                    return;
                }
                match change {
                    Change::Closed => return remove_observers(),
                    Change::Exited => return publish(&app, Chrome::Windowed),
                    _ => {}
                }
                let moved = matches!(change, Change::ButtonWindowMoved);
                if moved && app.state::<WindowChrome>().0.lock().unwrap().mode == Chrome::Windowed {
                    return;
                }
                let Ok(pointer) = window.ns_window() else {
                    return;
                };
                // This callback runs on the main queue while Tauri owns the window.
                let native = unsafe { &*pointer.cast::<NSWindow>() };
                if moved {
                    let owner = native
                        .standardWindowButton(NSWindowButton::CloseButton)
                        .and_then(|button| button.window());
                    // The center keeps the event alive during its callback.
                    let object = unsafe { event.as_ref() }.object();
                    if !owner
                        .as_deref()
                        .zip(object.as_deref())
                        .is_some_and(|(owner, object)| {
                            let owner: &AnyObject = owner;
                            std::ptr::eq(owner, object)
                        })
                    {
                        return;
                    }
                }
                publish(&app, fullscreen_chrome(native));
            });
            // The block captures only Tauri handles and a Copy change kind. AppKit
            // access and token removal are addressed to the main operation queue.
            unsafe {
                center.addObserverForName_object_queue_usingBlock(
                    Some(name),
                    object,
                    Some(&queue),
                    &callback,
                )
            }
        })
        .collect();
    OBSERVERS.with(|active| active.replace(observers));
    Ok(())
}
