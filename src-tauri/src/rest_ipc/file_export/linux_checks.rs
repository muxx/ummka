use super::panel;
use crate::linux_file_dialog::checks::{choose_file, modal_child, on_chooser, run_window, xdotool};
use crate::{
    device_document::{DocumentInfo, SelectedDocument, picker},
    rest::RestConnection,
    rest_ipc::{
        draft_files,
        exchange::Session,
        media::{Error, close_message_media, open_draft_preview, prepare_message_media, save},
    },
    sessions::fixture::{TestVault, using},
};
use gtk::prelude::*;
use std::{future::ready, sync::Arc, time::Duration};
use tauri::{Manager, Webview};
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
                let opening = tokio::runtime::Handle::current().block_on(async {
                    tokio::time::timeout(
                        Duration::from_secs(3),
                        picker::pick(
                            &parent,
                            picker::SelectionMode::Multiple,
                            &CancellationToken::new(),
                        ),
                    )
                    .await
                    .expect("Open must return while the replacement question is visible")
                });
                assert!(matches!(opening, Err(picker::PresentationError::Busy)));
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
        if matches!(action, Action::DeclineReplace | Action::Replace) {
            let cancel = CancellationToken::new();
            let (opening, ()) = tokio::join!(
                picker::pick(&window, picker::SelectionMode::Multiple, &cancel),
                on_chooser(&window, |dialog| dialog.response(gtk::ResponseType::Cancel))
            );
            assert!(matches!(opening, Err(picker::PresentationError::Cancelled)));
        }
    }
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
        let view: &Webview<_> = window.as_ref();
        for _ in 0..2 {
            let cancel = CancellationToken::new();
            let (saving, ()) = tokio::join!(
                panel::choose(view.window(), Some("test.bin".into()), &cancel),
                async {
                    on_chooser(&window, |dialog| {
                        let display = WidgetExt::display(&dialog);
                        assert_eq!(display.type_().name(), "GdkWaylandDisplay");
                        assert!(
                            display.default_seat().is_some(),
                            "missing Wayland input seat"
                        );
                    })
                    .await;
                    let picking =
                        picker::pick(&window, picker::SelectionMode::Multiple, &cancel).await;
                    assert!(matches!(picking, Err(picker::PresentationError::Busy)));
                    cancel.cancel();
                }
            );
            assert!(saving.unwrap().is_none());

            let cancel = CancellationToken::new();
            let (opening, ()) = tokio::join!(
                picker::pick(&window, picker::SelectionMode::Multiple, &cancel),
                async {
                    on_chooser(&window, |dialog| {
                        let display = WidgetExt::display(&dialog);
                        assert_eq!(display.type_().name(), "GdkWaylandDisplay");
                        assert!(
                            display.default_seat().is_some(),
                            "missing Wayland input seat"
                        );
                    })
                    .await;
                    let saving =
                        panel::choose(view.window(), Some("test.bin".into()), &cancel).await;
                    assert!(matches!(saving, Err(super::ExportError::Busy)));
                    cancel.cancel();
                }
            );
            assert!(matches!(opening, Err(picker::PresentationError::Cancelled)));
        }
    });
}
