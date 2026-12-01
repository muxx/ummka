use block2::RcBlock;
use dispatch2::DispatchQueue;
use objc2::{MainThreadMarker, rc::Retained, runtime::AnyObject};
use objc2_app_kit::{NSApplication, NSEvent, NSEventMask, NSWindow, NSWindowOcclusionState};
use serde::Serialize;
use std::{
    cell::{Cell, RefCell},
    ptr::NonNull,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager, RunEvent, Runtime, WebviewWindow};
use tokio::sync::oneshot;

#[derive(Clone, Copy)]
enum Mode {
    Hidden,
    Minimized,
}

impl Mode {
    fn for_scenario(scenario: &str) -> Option<Self> {
        match scenario {
            "system-post-hidden" => Some(Self::Hidden),
            "system-post-minimized" => Some(Self::Minimized),
            _ => None,
        }
    }

    fn reached(&self, state: &Observation) -> bool {
        !state.key
            && !state.visible
            && !state.onscreen
            && match self {
                Self::Hidden => state.hidden && !state.active && !state.minimized,
                Self::Minimized => !state.hidden && state.minimized,
            }
    }
}

pub(crate) fn enabled(scenario: &str) -> bool {
    Mode::for_scenario(scenario).is_some()
}

pub(crate) fn is_rejected_control(event: &RunEvent) -> bool {
    matches!(event, RunEvent::Opened { urls }
        if matches!(urls.as_slice(), [url] if url.host_str() == Some("127.0.0.1")
            && url.query() == Some("fixture-rejected-link")))
        && std::env::var("UMMKA_CHECK_SCENARIO").as_deref() == Ok("system-post-minimized")
}

pub(crate) fn observe_rejected_control<R: Runtime>(app: &AppHandle<R>) {
    let window = app
        .get_webview_window("main")
        .expect("invalid link fixture window");
    tauri::async_runtime::spawn(async move {
        on_main(window, |app, window| {
            let state = Observation::read(app, window);
            let minimized = Mode::Minimized.reached(&state);
            println!(
                "UMMKA_LINK_WINDOW rejected {} {minimized} {state:?}",
                std::process::id()
            );
            Ok(())
        })
        .await
        .expect("observe AppKit after rejecting the fixture URL");
    });
}

thread_local! {
    static KEY_MONITOR: RefCell<Option<Retained<AnyObject>>> = const { RefCell::new(None) };
    static KEY_RECEIVED: Cell<u16> = const { Cell::new(0) };
}

fn capture_key(start: bool, number: isize) -> Option<u16> {
    if let Some(token) = KEY_MONITOR.with(|monitor| monitor.take()) {
        unsafe { NSEvent::removeMonitor(&token) };
    }
    if !start {
        return Some(KEY_RECEIVED.with(|count| count.take()));
    }
    KEY_RECEIVED.with(|count| count.set(0));
    let block = RcBlock::new(move |event: NonNull<NSEvent>| {
        // Observe the same native event AppKit would deliver. Return it unchanged.
        let native = unsafe { event.as_ref() };
        if native.keyCode() == 123 && native.windowNumber() == number {
            KEY_RECEIVED.with(|count| count.set(count.get().saturating_add(1)));
        }
        event.as_ptr()
    });
    let token = unsafe {
        NSEvent::addLocalMonitorForEventsMatchingMask_handler(NSEventMask::KeyDown, &block)
    };
    KEY_MONITOR.with(|monitor| monitor.replace(token));
    None
}

#[derive(Debug, Serialize)]
pub(crate) struct Observation {
    number: isize,
    active: bool,
    hidden: bool,
    minimized: bool,
    visible: bool,
    onscreen: bool,
    key: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    key_downs: Option<u16>,
}

impl Observation {
    fn read(app: &NSApplication, window: &NSWindow) -> Self {
        Self {
            number: window.windowNumber(),
            active: app.isActive(),
            hidden: app.isHidden(),
            minimized: window.isMiniaturized(),
            visible: window.isVisible(),
            onscreen: window
                .occlusionState()
                .contains(NSWindowOcclusionState::Visible),
            key: window.isKeyWindow(),
            key_downs: None,
        }
    }

    fn presented(&self) -> bool {
        self.number > 0
            && self.active
            && !self.hidden
            && !self.minimized
            && self.visible
            && self.onscreen
            && self.key
    }
}

async fn on_main<R: Runtime, T: Send + 'static>(
    window: WebviewWindow<R>,
    read: impl FnOnce(&NSApplication, &NSWindow) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let (result, receive) = oneshot::channel();
    DispatchQueue::main().exec_async(move || {
        let observed = window
            .ns_window()
            .map_err(|error| error.to_string())
            .and_then(|native| {
                // The captured Tauri window owns this NSWindow and this callback runs on AppKit's queue.
                let native = unsafe { &*native.cast::<NSWindow>() };
                let main =
                    MainThreadMarker::new().expect("observe link fixture on the main thread");
                read(&NSApplication::sharedApplication(main), native)
            });
        let _ = result.send(observed);
    });
    receive.await.map_err(|error| error.to_string())?
}

#[tauri::command]
pub(crate) async fn check_system_post_window<R: Runtime>(
    window: WebviewWindow<R>,
    prepare: bool,
    capture_key_downs: Option<bool>,
) -> Result<Observation, String> {
    let scenario = std::env::var("UMMKA_CHECK_SCENARIO").unwrap_or_default();
    if scenario == "fullscreen-chrome" && !prepare && window.label() == "main" {
        return on_main(window, move |app, window| {
            let mut state = Observation::read(app, window);
            state.key_downs = capture_key_downs.and_then(|start| capture_key(start,state.number));
            let key_number = app.keyWindow().map(|value| value.windowNumber());
            let main_number = app.mainWindow().map(|value| value.windowNumber());
            let first = window.firstResponder();
            let responder = first.as_deref().map(|value| value.class().name().to_string_lossy());
            println!(
                "UMMKA_FULLSCREEN_FOCUS window={} active={} key={} own_main={} key_number={key_number:?} main_number={main_number:?} responder={responder:?} key_downs={:?}",
                state.number,
                state.active,
                state.key,
                window.isMainWindow(),
                state.key_downs
            );
            Ok(state)
        })
        .await;
    }
    let mode = Mode::for_scenario(&scenario).ok_or("not a system link window fixture")?;
    if window.label() != "main" {
        return Err("not the fixture's main window".into());
    }
    if !prepare {
        return on_main(window, |app, window| {
            let state = Observation::read(app, window);
            if state.presented() {
                println!(
                    "UMMKA_LINK_WINDOW presented {} {state:?}",
                    std::process::id()
                );
            }
            Ok(state)
        })
        .await;
    }
    let initial = on_main(window.clone(), move |app, window| {
        let state = Observation::read(app, window);
        println!("UMMKA_LINK_WINDOW initial {} {state:?}", std::process::id());
        if !state.presented() {
            return Err(format!("window must start visible and focused: {state:?}"));
        }
        match mode {
            Mode::Hidden => app.hide(None),
            Mode::Minimized => window.miniaturize(None),
        }
        Ok(state)
    })
    .await?;
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        let state = on_main(window.clone(), |app, window| {
            Ok(Observation::read(app, window))
        })
        .await?;
        if mode.reached(&state) {
            println!(
                "UMMKA_LINK_WINDOW prepared {} {state:?}",
                std::process::id()
            );
            return Ok(initial);
        }
        if Instant::now() >= deadline {
            return Err(format!(
                "{scenario} did not reach its AppKit state: {state:?}"
            ));
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
}
