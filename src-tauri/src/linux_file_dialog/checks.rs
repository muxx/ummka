use gtk::prelude::*;
use std::{future::Future, path::Path, process::Command, time::Duration};
use tauri::WebviewWindowBuilder;

pub(crate) async fn on_chooser(
    window: &tauri::WebviewWindow,
    action: impl FnOnce(gtk::FileChooserDialog) + Send + 'static,
) {
    let (send, receive) = tokio::sync::oneshot::channel();
    let owner = window.clone();
    window
        .run_on_main_thread(move || {
            let parent = owner.gtk_window().unwrap().upcast::<gtk::Window>();
            let mut pending = Some((action, send));
            gtk::glib::timeout_add_local(Duration::from_millis(10), move || {
                // Include hidden toplevels: the previous chooser must have been destroyed.
                let owned: Vec<_> = gtk::Window::list_toplevels()
                    .into_iter()
                    .filter_map(|w| w.downcast::<gtk::FileChooserDialog>().ok())
                    .filter(|w| w.transient_for().as_ref() == Some(&parent))
                    .collect();
                let Some(visible) = owned.iter().find(|dialog| dialog.is_mapped()) else {
                    return gtk::glib::ControlFlow::Continue;
                };
                let (action, send) = pending.take().unwrap();
                let count = owned.len();
                if count == 1 {
                    action(visible.clone());
                }
                let _ = send.send(count);
                gtk::glib::ControlFlow::Break
            });
        })
        .unwrap();
    let count = tokio::time::timeout(Duration::from_secs(8), receive)
        .await
        .expect("mapped GTK file chooser")
        .unwrap();
    assert_eq!(count, 1, "a previous GTK chooser is still registered");
}

pub(crate) fn xdotool(args: &[&str]) -> String {
    let output = Command::new("timeout")
        .arg("12")
        .arg("xdotool")
        .args(args)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "xdotool {args:?}: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout).unwrap().trim().into()
}

// Resolve the owned dialog on GTK's thread before the driver sends real X11 input.
pub(crate) fn modal_child(parent: &tauri::WebviewWindow, kind: gtk::glib::Type) -> String {
    let (send, receive) = std::sync::mpsc::channel();
    let window = parent.clone();
    parent
        .run_on_main_thread(move || {
            let owner = window.gtk_window().unwrap().upcast::<gtk::Window>();
            gtk::glib::timeout_add_local(Duration::from_millis(25), move || {
                let child = gtk::Window::list_toplevels()
                    .into_iter()
                    .filter(|widget| widget.type_().is_a(kind) && widget.is_mapped())
                    .filter_map(|widget| widget.downcast::<gtk::Window>().ok())
                    .find(|child| child.transient_for().as_ref() == Some(&owner));
                let Some(child) = child else {
                    return gtk::glib::ControlFlow::Continue;
                };
                let xid = child
                    .window()
                    .unwrap()
                    .downcast::<gdkx11::X11Window>()
                    .unwrap()
                    .xid()
                    .to_string();
                // GTK may have queued the map while the X server still rejects input focus.
                child.display().sync();
                let state = Command::new("xwininfo")
                    .args(["-id", &xid])
                    .env("LC_ALL", "C")
                    .output()
                    .unwrap();
                assert!(
                    state.status.success(),
                    "xwininfo {xid}: {}",
                    String::from_utf8_lossy(&state.stderr)
                );
                if String::from_utf8_lossy(&state.stdout)
                    .lines()
                    .any(|line| line.trim() == "Map State: IsViewable")
                {
                    let _ = send.send(xid);
                    gtk::glib::ControlFlow::Break
                } else {
                    gtk::glib::ControlFlow::Continue
                }
            });
        })
        .unwrap();
    receive
        .recv_timeout(Duration::from_secs(8))
        .unwrap_or_else(|error| panic!("missing viewable GTK {kind}: {error}"))
}

pub(crate) fn choose_file(chooser: &str, path: &Path) {
    xdotool(&["windowfocus", "--sync", chooser]);
    xdotool(&["key", "ctrl+l", "ctrl+a"]);
    xdotool(&["type", "--clearmodifiers", path.to_str().unwrap()]);
    xdotool(&["key", "Return"]);
}

pub(crate) fn run_window<F>(scenario: impl FnOnce(tauri::WebviewWindow) -> F + Send + 'static)
where
    F: Future<Output = ()> + Send + 'static,
{
    let (send, done) = std::sync::mpsc::channel();
    let app = tauri::Builder::<tauri::Wry>::default()
        .any_thread()
        .setup(move |app| {
            let window = WebviewWindowBuilder::new(
                app,
                "main",
                tauri::WebviewUrl::External("about:blank".parse().unwrap()),
            )
            .title("Ummka file dialog test")
            .build()?;
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let result = tokio::spawn(scenario(window)).await;
                send.send(result).unwrap();
                handle.exit(0);
            });
            Ok(())
        })
        .build(tauri::test::mock_context(tauri::test::noop_assets()))
        .unwrap();
    app.run_return(|_, _| {});
    done.try_recv()
        .expect("native file dialog check completed")
        .unwrap();
}
