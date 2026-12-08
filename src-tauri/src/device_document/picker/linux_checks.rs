use super::*;
use crate::linux_file_dialog::checks::{modal_child, on_chooser, run_window, xdotool};
use gtk::prelude::*;
use std::{path::PathBuf, time::Duration};
use tokio::io::AsyncReadExt;

#[test]
#[ignore = "requires an isolated GTK desktop"]
fn open_and_cancel_local_documents() {
    run_window(|window| async move {
        assert_eq!(
            std::env::var("GSETTINGS_BACKEND").as_deref(),
            Ok("memory"),
            "use an isolated GTK settings backend for the chooser sort order"
        );
        // Exercise the chooser model in a different order than an alphabetical sort.
        gtk::gio::Settings::new("org.gtk.Settings.FileChooser")
            .set_string("sort-order", "descending")
            .unwrap();
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("notes.txt");
        std::fs::write(&file, b"selected file").unwrap();
        let cancel = CancellationToken::new();
        let (files, ()) = tokio::join!(pick(&window, SelectionMode::One, &cancel), async {
            select_documents(&window, folder.path().to_owned(), Some(file)).await;
            on_chooser(&window, |dialog| click(&dialog, gtk::ResponseType::Accept)).await;
        });
        let mut files = files.unwrap();
        assert_eq!(files.len(), 1);
        let source = files.pop().unwrap().into_source().await.unwrap();
        assert_eq!(source.info().name, "notes.txt");
        let mut text = String::new();
        source
            .open()
            .await
            .unwrap()
            .read_to_string(&mut text)
            .await
            .unwrap();
        assert_eq!(text, "selected file");

        let directory = folder.path().to_owned();
        std::fs::write(directory.join("photo.png"), b"second").unwrap();
        let (files, gtk_paths) =
            tokio::join!(pick(&window, SelectionMode::Multiple, &cancel), async {
                let paths = select_documents(&window, directory.clone(), None).await;
                if x11() {
                    xdotool(&["key", "Return"]);
                } else {
                    on_chooser(&window, |dialog| click(&dialog, gtk::ResponseType::Accept)).await;
                }
                paths
            });
        let files = files.unwrap();
        let mut paths = Vec::new();
        for file in files {
            paths.push(directory.join(&file.into_source().await.unwrap().info().name));
        }
        assert_eq!(
            gtk_paths[0],
            directory.join("photo.png"),
            "GTK descending sort"
        );
        assert_eq!(paths, gtk_paths, "picker must keep GTK selection order");

        let dismiss = async {
            select_documents(&window, directory, None).await;
            if x11() {
                xdotool(&["key", "Escape"]);
            } else {
                on_chooser(&window, |dialog| click(&dialog, gtk::ResponseType::Cancel)).await;
            }
        };
        let (result, ()) = tokio::join!(pick(&window, SelectionMode::Multiple, &cancel), dismiss);
        assert!(matches!(result, Err(PresentationError::Cancelled)));

        // Keep the test application running while its main window is destroyed.
        let _keeper = tauri::WindowBuilder::new(window.app_handle(), "test-keeper")
            .visible(false)
            .build()
            .unwrap();
        let close = async {
            on_chooser(&window, |_| {}).await;
            window.destroy().unwrap();
        };
        let (result, ()) = tokio::time::timeout(Duration::from_secs(10), async {
            tokio::join!(pick(&window, SelectionMode::One, &cancel), close)
        })
        .await
        .expect("destroyed parent cancels its chooser");
        assert!(matches!(result, Err(PresentationError::Cancelled)));
    });
}

fn x11() -> bool {
    std::env::var("GDK_BACKEND").as_deref() == Ok("x11")
}

fn click(dialog: &gtk::FileChooserDialog, response: gtk::ResponseType) {
    dialog
        .widget_for_response(response)
        .unwrap()
        .downcast::<gtk::Button>()
        .unwrap()
        .emit_clicked();
}

async fn select_documents(
    window: &tauri::WebviewWindow,
    directory: PathBuf,
    one: Option<PathBuf>,
) -> Vec<PathBuf> {
    let keyboard = one.is_none() && x11();
    if keyboard {
        let owner = window.clone();
        tokio::task::spawn_blocking(move || {
            let xid = modal_child(&owner, gtk::FileChooserDialog::static_type());
            xdotool(&["windowfocus", "--sync", &xid]);
        })
        .await
        .unwrap();
    }
    let (send, selected) = tokio::sync::oneshot::channel();
    on_chooser(window, move |dialog| {
        assert_eq!(dialog.selects_multiple(), one.is_none());
        assert!(dialog.set_current_folder(&directory));
        let expected = match &one {
            Some(file) => vec![file.clone()],
            None => vec![directory.join("notes.txt"), directory.join("photo.png")],
        };
        let mut send = Some(send);
        gtk::glib::timeout_add_local(Duration::from_millis(25), move || {
            if let Some(file) = &one {
                dialog.select_filename(file);
            } else if keyboard {
                if !dialog
                    .focused_widget()
                    .is_some_and(|widget| widget.is::<gtk::TreeView>())
                {
                    return gtk::glib::ControlFlow::Continue;
                }
                xdotool(&["key", "ctrl+a"]);
            } else {
                dialog.select_all();
            }
            let paths = dialog.filenames();
            if paths.len() == expected.len() && expected.iter().all(|file| paths.contains(file)) {
                let _ = send.take().unwrap().send(paths);
                gtk::glib::ControlFlow::Break
            } else {
                gtk::glib::ControlFlow::Continue
            }
        });
    })
    .await;
    tokio::time::timeout(Duration::from_secs(8), selected)
        .await
        .expect("GTK reported the selected fixture paths")
        .unwrap()
}
