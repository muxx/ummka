use super::*;
use crate::{
    history::AccountHistory,
    linux_file_dialog::checks::on_chooser,
    sessions::{Account, fixture},
};
use gtk::prelude::*;
use std::sync::Arc;
use tauri::{Manager, WebviewUrl, Wry, webview::PageLoadEvent};

// The local fixture uses the same IPC handler and main-window capabilities as the application.
#[test]
#[ignore = "requires an isolated X11 desktop"]
fn main_webview_attaches_the_chosen_file() {
    let (finished, result) = std::sync::mpsc::channel();
    let (receipt, received) = tokio::sync::oneshot::channel();
    let receipt = std::sync::Mutex::new(Some(receipt));
    let mut received = Some(received);
    let mut context = crate::context();
    let url = tauri::Url::parse("picker-check://localhost/").unwrap();
    context.config_mut().app.windows[0].url = WebviewUrl::External(url);
    let builder = tauri::Builder::<Wry>::default()
        .any_thread()
        .register_uri_scheme_protocol("picker-check", move |_, request| {
            if request.uri().path() == "/result" {
                let url = tauri::Url::parse(&request.uri().to_string()).unwrap();
                let (_, value) = url.query_pairs().find(|(key, _)| key == "receipt").unwrap();
                let _ = receipt
                    .lock()
                    .unwrap()
                    .take()
                    .unwrap()
                    .send(value.into_owned());
            }
            tauri::http::Response::builder()
                .header("Content-Type", "text/html")
                .body(b"<!doctype html><title>Ummka file picker fixture</title>")
                .unwrap()
        })
        .plugin(
            tauri::plugin::Builder::<Wry>::new("picker-check")
                .on_page_load(move |view, load| {
                    if load.event() != PageLoadEvent::Finished || load.url().path() != "/" {
                        return;
                    }
                    let Some(received) = received.take() else {
                        return;
                    };
                    let window = view.app_handle().get_webview_window("main").unwrap();
                    let app = view.app_handle().clone();
                    let finished = finished.clone();
                    tauri::async_runtime::spawn(async move {
                        let result = tokio::spawn(attach_file(window, received)).await;
                        finished.send(result).unwrap();
                        app.exit(0);
                    });
                })
                .build(),
        );
    crate::build(builder, context)
        .unwrap()
        .run_return(|_, _| {});
    result.try_recv().unwrap().unwrap();
}

async fn attach_file(
    window: tauri::WebviewWindow,
    receipt: tokio::sync::oneshot::Receiver<String>,
) {
    let storage = tempfile::tempdir().unwrap();
    let user = "a".repeat(26);
    let sessions = fixture::using(Arc::new(fixture::TestVault::default()));
    sessions
        .activate(SERVER, &user, "fixture-token")
        .await
        .unwrap();
    let signed = RestConnection::new(SERVER)
        .unwrap()
        .for_account(&sessions, &user)
        .await
        .unwrap();
    let history = Arc::new(tokio::sync::Mutex::new(
        AccountHistory::open(storage.path(), &Account::new(SERVER, &user).unwrap()).unwrap(),
    ));
    let session = Session::new(signed);
    assert!(session.history.set(Arc::downgrade(&history)).is_ok());
    let view: &Webview<_> = window.as_ref();
    let rid = view.resources_table().add(session);
    let file = storage.path().join("notes.txt");
    std::fs::write(&file, b"selected file").unwrap();
    window
        .eval(include_str!("linux_draft_picker.js").replace("FIXTURE_RID", &rid.to_string()))
        .unwrap();
    let choose = on_chooser(&window, move |dialog| {
        assert!(dialog.select_filename(&file));
        gtk::glib::timeout_add_local(std::time::Duration::from_millis(25), move || {
            if dialog.filenames() != [file.as_path()] {
                return gtk::glib::ControlFlow::Continue;
            }
            dialog
                .widget_for_response(gtk::ResponseType::Accept)
                .unwrap()
                .downcast::<gtk::Button>()
                .unwrap()
                .emit_clicked();
            gtk::glib::ControlFlow::Break
        });
    });
    let outcome = async {
        let report = receipt.await.unwrap();
        let result: Value = serde_json::from_str(&report).unwrap();
        assert!(result.get("error").is_none(), "{result}");
        result
    };
    let (_, result) = tokio::time::timeout(std::time::Duration::from_secs(16), async {
        tokio::join!(choose, outcome)
    })
    .await
    .expect("webview reported its draft snapshot");
    let added = result["chosen"].as_array().unwrap();
    assert_eq!(added.len(), 1);
    assert_eq!(added[0]["kind"], "added");
    let file = &added[0]["file"];
    assert_eq!(file["document"]["name"], "notes.txt");
    assert_eq!(file["document"]["size"], "13");
    assert_eq!(result["draft"]["files"], json!([file]));
}
