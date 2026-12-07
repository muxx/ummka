use super::panel;
use crate::{
    device_document::{DocumentInfo, SelectedDocument},
    rest::RestConnection,
    rest_ipc::{
        draft_files,
        exchange::Session,
        media::{Error, close_message_media, open_draft_preview, prepare_message_media, save},
    },
    sessions::fixture::{TestVault, using},
};
use gtk::prelude::*;
use std::{
    future::{Future, ready},
    path::Path,
    process::Command,
    sync::Arc,
    time::Duration,
};
use tauri::{Manager, Webview, WebviewWindowBuilder};
use tokio_util::sync::CancellationToken;

const USER: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaa";
const CHANNEL: &str = "cccccccccccccccccccccccccc";

#[derive(Debug, Clone, Copy)]
enum Action {
    New,
    ClosePreview,
    DeclineReplace,
    Replace,
}

fn xdotool(args: &[&str]) -> String {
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
fn modal_child(parent: &tauri::WebviewWindow, kind: gtk::glib::Type) -> String {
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

fn choose_file(chooser: &str, path: &Path) {
    xdotool(&["windowfocus", "--sync", chooser]);
    xdotool(&["key", "ctrl+l", "ctrl+a"]);
    xdotool(&["type", "--clearmodifiers", path.to_str().unwrap()]);
    xdotool(&["key", "Return"]);
}

async fn exercise(window: tauri::WebviewWindow) {
    let folder = tempfile::tempdir().unwrap();
    let target = folder.path().join("draft.md");
    let history = tempfile::tempdir().unwrap();
    let accounts = using(Arc::new(TestVault::with_history(history.path().into())));
    let server = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("https://{}", server.local_addr().unwrap());
    accounts
        .activate(&base, USER, "draft-fixture")
        .await
        .unwrap();
    let signed = RestConnection::new(&base)
        .unwrap()
        .for_account(&accounts, USER)
        .await
        .unwrap();
    let view: &Webview<_> = window.as_ref();
    let rid = view.resources_table().add(Session::new(signed));
    let workspace = draft_files::open(view, rid).unwrap();
    let address = draft_files::DraftAddress::new(CHANNEL.into(), None).unwrap();
    let bytes = b"# Selected draft";
    let source = SelectedDocument::from_pasted_image(
        DocumentInfo {
            name: "notes.md".into(),
            size: Some(bytes.len() as u64),
            mime_type: None,
        },
        bytes.to_vec(),
    )
    .await
    .unwrap();
    let added = draft_files::add(view, rid, workspace, &address, 1024, [ready(Ok(source))])
        .await
        .unwrap();
    let [draft_files::AddResult::Added(file)] = added.as_slice() else {
        panic!("selection failed")
    };
    for action in [
        Action::New,
        Action::ClosePreview,
        Action::DeclineReplace,
        Action::Replace,
    ] {
        let preview = open_draft_preview(view.clone(), rid, workspace, file.id).unwrap();
        let grant =
            serde_json::from_value(serde_json::to_value(preview).unwrap()["workspace"].clone())
                .unwrap();
        let op = prepare_message_media(view.clone(), rid).unwrap();
        let source = save::Source::Selected {
            workspace: grant,
            file: file.id,
        };
        let active = view.clone();
        let path = target.clone();
        if !matches!(action, Action::New) {
            std::fs::write(&path, b"previous").unwrap();
        }
        let parent = window.clone();
        let driver = tokio::task::spawn_blocking(move || {
            let chooser = modal_child(&parent, gtk::FileChooserDialog::static_type());
            assert_eq!(xdotool(&["getwindowname", &chooser]), "Save As");
            if matches!(action, Action::ClosePreview) {
                close_message_media(active, rid, grant).unwrap();
                return;
            }
            choose_file(&chooser, &path);
            if matches!(action, Action::DeclineReplace | Action::Replace) {
                let question = modal_child(&parent, gtk::MessageDialog::static_type());
                xdotool(&["windowfocus", "--sync", &question]);
                xdotool(&[
                    "key",
                    if matches!(action, Action::Replace) {
                        "alt+r"
                    } else {
                        "Escape"
                    },
                ]);
            }
        });
        let save = save::save_message_media(view.clone(), rid, op, source);
        let result = tokio::select! {
            _ = server.accept() => panic!("a local draft tried to contact the server"),
            (result, ()) = async { tokio::join!(save, async { driver.await.unwrap() }) } => result,
        };
        let expected = if matches!(action, Action::New | Action::Replace) {
            result.unwrap();
            bytes.as_slice()
        } else {
            assert!(
                matches!(result, Err(Error::Cancelled)),
                "{action:?}: {result:?}"
            );
            b"previous"
        };
        assert_eq!(std::fs::read(&target).unwrap(), expected);
        assert_eq!(std::fs::read_dir(folder.path()).unwrap().count(), 1);
        close_message_media(view.clone(), rid, grant).unwrap();
        close_message_media(view.clone(), rid, op).unwrap();
    }
}

fn run_window<F>(scenario: impl FnOnce(tauri::WebviewWindow) -> F + Send + 'static)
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
            .title("Ummka draft export")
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
    done.try_recv().expect("native export completed").unwrap();
}

#[test]
#[ignore = "requires an isolated X11 desktop with xdotool"]
fn draft_save_uses_gtk_and_keeps_the_selection_scoped() {
    run_window(exercise);
}

#[test]
#[ignore = "requires the isolated headless Wayland display"]
fn closing_the_wayland_picker_releases_its_parent() {
    run_window(|window| async move {
        for _ in 0..2 {
            let cancel = CancellationToken::new();
            let token = cancel.clone();
            let handle = window.clone();
            window
                .run_on_main_thread(move || {
                    let owner = handle.gtk_window().unwrap();
                    assert_eq!(
                        WidgetExt::display(&owner).type_().name(),
                        "GdkWaylandDisplay"
                    );
                    gtk::glib::timeout_add_local(Duration::from_millis(10), move || {
                        let visible = gtk::Window::list_toplevels()
                            .into_iter()
                            .filter_map(|w| w.downcast::<gtk::FileChooserDialog>().ok())
                            .any(|w| {
                                w.is_visible()
                                    && w.transient_for().as_ref() == Some(owner.upcast_ref())
                            });
                        if visible {
                            token.cancel();
                            gtk::glib::ControlFlow::Break
                        } else {
                            gtk::glib::ControlFlow::Continue
                        }
                    });
                })
                .unwrap();
            let view: &Webview<_> = window.as_ref();
            let selected = tokio::time::timeout(
                Duration::from_secs(8),
                panel::choose(view.window(), Some("test.bin".into()), &cancel),
            )
            .await
            .expect("visible Wayland dialog cancelled")
            .unwrap();
            assert!(selected.is_none());
        }
    });
}
