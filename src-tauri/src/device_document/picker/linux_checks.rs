use super::*;
use crate::linux_file_dialog::checks::{modal_child, run_window, xdotool};
use gtk::prelude::*;
use std::{path::PathBuf, time::Duration};
use tokio::io::AsyncReadExt;

#[test]
#[ignore = "requires an isolated X11 desktop"]
fn open_and_cancel_local_documents() {
    run_window(|window| async move {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("notes.txt");
        std::fs::write(&file, b"selected file").unwrap();
        let cancel = CancellationToken::new();
        let owner = window.clone();
        let driver = tokio::task::spawn_blocking(move || {
            modal_child(&owner, gtk::FileChooserDialog::static_type());
            choose_documents(&owner, file.parent().unwrap().to_owned(), Some(file));
        });
        let mut files = pick(&window, SelectionMode::One, &cancel).await.unwrap();
        driver.await.unwrap();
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

        let owner = window.clone();
        let folder = folder.path().to_owned();
        std::fs::write(folder.join("photo.png"), b"second").unwrap();
        let driver = tokio::task::spawn_blocking(move || {
            modal_child(&owner, gtk::FileChooserDialog::static_type());
            choose_documents(&owner, folder, None);
        });
        let files = pick(&window, SelectionMode::Multiple, &cancel)
            .await
            .unwrap();
        driver.await.unwrap();
        let mut names = Vec::new();
        for file in files {
            names.push(file.into_source().await.unwrap().info().name.clone());
        }
        assert_eq!(names, ["notes.txt", "photo.png"]);

        let owner = window.clone();
        let driver = tokio::task::spawn_blocking(move || {
            let xid = modal_child(&owner, gtk::FileChooserDialog::static_type());
            xdotool(&["windowfocus", "--sync", &xid]);
            xdotool(&["key", "Escape"]);
        });
        let result = pick(&window, SelectionMode::Multiple, &cancel).await;
        driver.await.unwrap();
        assert!(matches!(result, Err(PresentationError::Cancelled)));

        // Keep the test application running while its main window is destroyed.
        let _keeper = tauri::WindowBuilder::new(window.app_handle(), "test-keeper")
            .visible(false)
            .build()
            .unwrap();
        let owner = window.clone();
        let close = tokio::task::spawn_blocking(move || {
            modal_child(&owner, gtk::FileChooserDialog::static_type());
            owner.destroy().unwrap();
        });
        let result = tokio::time::timeout(
            Duration::from_secs(8),
            pick(&window, SelectionMode::One, &cancel),
        )
        .await
        .expect("destroyed parent cancels its chooser");
        close.await.unwrap();
        assert!(matches!(result, Err(PresentationError::Cancelled)));
    });
}

fn choose_documents(owner: &WebviewWindow, directory: PathBuf, one: Option<PathBuf>) {
    let parent = owner.clone();
    owner
        .run_on_main_thread(move || {
            let parent = parent.gtk_window().unwrap().upcast::<gtk::Window>();
            let dialog = gtk::Window::list_toplevels()
                .into_iter()
                .filter_map(|window| window.downcast::<gtk::FileChooserDialog>().ok())
                .find(|window| {
                    window.is_visible() && window.transient_for().as_ref() == Some(&parent)
                })
                .expect("visible chooser owned by the test window");
            let count = if one.is_some() { 1 } else { 2 };
            assert_eq!(dialog.selects_multiple(), one.is_none());
            assert!(dialog.set_current_folder(&directory));
            gtk::glib::timeout_add_local(Duration::from_millis(25), move || {
                if let Some(file) = &one {
                    dialog.select_filename(file);
                } else {
                    dialog.select_all();
                }
                let files = dialog.filenames();
                if files.len() == count
                    && files
                        .iter()
                        .all(|p| p.parent() == Some(directory.as_path()))
                {
                    let open = dialog
                        .widget_for_response(gtk::ResponseType::Accept)
                        .unwrap()
                        .downcast::<gtk::Button>()
                        .unwrap();
                    open.emit_clicked();
                    gtk::glib::ControlFlow::Break
                } else {
                    gtk::glib::ControlFlow::Continue
                }
            });
        })
        .unwrap();
}
