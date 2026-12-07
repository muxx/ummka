use super::{ExportError, destination::PickedFile};
use gtk::{
    gio,
    glib::{self, translate::ToGlibPtr},
    prelude::*,
};
use std::{
    cell::RefCell,
    collections::HashSet,
    ffi::{CStr, CString, OsStr, c_char, c_void},
    os::unix::ffi::OsStrExt,
    path::PathBuf,
    ptr,
};
use tauri::{Runtime, Window};
use tokio::sync::oneshot;
use tokio_util::sync::CancellationToken;

type Choice = Result<Option<PickedFile>, ExportError>;
type PortalChoice = Result<Option<PathBuf>, ExportError>;

unsafe extern "C" {
    fn ummka_choose_export(
        window: *mut gtk::ffi::GtkWindow,
        name: *const c_char,
        cancel: *mut gio::ffi::GCancellable,
        chosen: extern "C" fn(*mut c_void, *const c_char, i32),
        data: *mut c_void,
    );
}

// libportal calls this once on the GTK thread. Copy the native pathname before returning.
extern "C" fn file_chosen(data: *mut c_void, path: *const c_char, cancelled: i32) {
    let sender = unsafe { Box::from_raw(data.cast::<oneshot::Sender<PortalChoice>>()) };
    let choice = if cancelled != 0 {
        Ok(None)
    } else if path.is_null() {
        Err(ExportError::Dialog)
    } else {
        let bytes = unsafe { CStr::from_ptr(path) }.to_bytes();
        Ok(Some(PathBuf::from(OsStr::from_bytes(bytes))))
    };
    let _ = sender.send(choice);
}

async fn pick(parent: &gtk::Window, name: Option<String>, cancel: &CancellationToken) -> Choice {
    if cancel.is_cancelled() {
        return Ok(None);
    }
    let suggested = name
        .map(CString::new)
        .transpose()
        .map_err(|_| ExportError::Dialog)?;
    let cancellable = gio::Cancellable::new();
    let (sender, response) = oneshot::channel::<PortalChoice>();
    // libportal copies the parent and name, retains the cancellable, and completes the sender.
    unsafe {
        ummka_choose_export(
            parent.to_glib_none().0,
            suggested.as_ref().map_or(ptr::null(), |name| name.as_ptr()),
            cancellable.to_glib_none().0,
            file_chosen,
            Box::into_raw(Box::new(sender)).cast(),
        );
    }
    let path = tokio::select! {
        biased;
        () = cancel.cancelled() => { cancellable.cancel(); return Ok(None); }
        result = response => result.map_err(|_| ExportError::Dialog)??,
    };
    let Some(path) = path else {
        return Ok(None);
    };
    let target = tauri::async_runtime::spawn_blocking(move || PickedFile::selected(path))
        .await
        .map_err(|_| ExportError::Destination)?
        .map_err(|_| ExportError::Destination)?;
    if cancel.is_cancelled() {
        return Ok(None);
    }
    if target.requires_replacement() && !confirm_replacement(parent, &target, cancel).await {
        return Ok(None);
    }
    Ok(Some(target))
}

async fn confirm_replacement(
    parent: &gtk::Window,
    target: &PickedFile,
    cancel: &CancellationToken,
) -> bool {
    let tr = |message| glib::dgettext(Some("gtk30"), message);
    let message = tr("A file named “%s” already exists.  Do you want to replace it?")
        .replace("%s", &target.display_name());
    let dialog = gtk::MessageDialog::new(
        Some(parent),
        gtk::DialogFlags::MODAL | gtk::DialogFlags::DESTROY_WITH_PARENT,
        gtk::MessageType::Question,
        gtk::ButtonsType::None,
        &message,
    );
    dialog.add_button(&tr("_Cancel"), gtk::ResponseType::Cancel);
    dialog.add_button(&tr("_Replace"), gtk::ResponseType::Accept);
    dialog.set_default_response(gtk::ResponseType::Cancel);
    let replace = tokio::select! {
        biased;
        () = cancel.cancelled() => false,
        response = dialog.run_future() => response == gtk::ResponseType::Accept,
    };
    dialog.close();
    replace
}

thread_local! { static ACTIVE: RefCell<HashSet<String>> = RefCell::new(HashSet::new()); }

pub(super) async fn choose<R: Runtime>(
    window: Window<R>,
    name: Option<String>,
    cancel: &CancellationToken,
) -> Choice {
    let owner = window.clone();
    let lifetime = cancel.child_token();
    let (send, receive) = oneshot::channel();
    window
        .run_on_main_thread(move || {
            let Ok(parent) = owner.gtk_window() else {
                let _ = send.send(Err(ExportError::Dialog));
                return;
            };
            let label = owner.label().to_owned();
            if !ACTIVE.with_borrow_mut(|active| active.insert(label.clone())) {
                let _ = send.send(Err(ExportError::Busy));
                return;
            }
            let stop = lifetime.clone();
            let handler = parent.connect_destroy(move |_| stop.cancel());
            glib::MainContext::default().spawn_local(async move {
                let result = pick(parent.upcast_ref(), name, &lifetime).await;
                parent.disconnect(handler);
                ACTIVE.with_borrow_mut(|active| active.remove(&label));
                let _ = send.send(result);
            });
        })
        .map_err(|_| ExportError::Dialog)?;
    receive.await.map_err(|_| ExportError::Dialog)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{process::Command, thread};
    use tokio::io::AsyncWriteExt;

    fn xdotool(arguments: &[&str]) -> String {
        let output = Command::new("timeout")
            .arg("15")
            .arg("xdotool")
            .args(arguments)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "xdotool {arguments:?}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8(output.stdout).unwrap().trim().to_owned()
    }

    #[test]
    #[ignore = "requires an isolated X11 desktop with a FileChooser portal"]
    fn linux_portal_selects_a_file_and_closes_on_cancellation() {
        gtk::init().unwrap();
        let parent = gtk::Window::new(gtk::WindowType::Toplevel);
        parent.set_title("Ummka export fixture");
        parent.show_all();
        let folder = tempfile::tempdir().unwrap();
        let target = folder.path().join("chosen.bin");
        let ctx = glib::MainContext::default();
        for save in [true, false] {
            let path = target.clone();
            let cancel = CancellationToken::new();
            let stop = cancel.clone();
            let driver = thread::spawn(move || {
                let chooser = xdotool(&[
                    "search",
                    "--onlyvisible",
                    "--sync",
                    "--limit",
                    "1",
                    "--name",
                    "^Save As$",
                ]);
                if save {
                    xdotool(&["windowfocus", "--sync", &chooser]);
                    xdotool(&["key", "ctrl+l", "ctrl+a"]);
                    xdotool(&["type", "--clearmodifiers", path.to_str().unwrap()]);
                    xdotool(&["key", "Return"]);
                } else {
                    stop.cancel();
                }
            });
            let result = ctx
                .block_on(pick(&parent, Some("suggested.bin".into()), &cancel))
                .unwrap();
            driver.join().unwrap();
            if save {
                let picked = result.unwrap();
                assert_eq!(picked.path(), target);
                let mut out = super::super::destination::Destination::open(picked).unwrap();
                tauri::async_runtime::block_on(async {
                    out.staging_stream().write_all(b"original").await.unwrap();
                    out.staging_stream().flush().await.unwrap();
                });
                out.publish().unwrap();
            } else {
                assert!(result.is_none());
            }
        }
        let picked = PickedFile::selected(target.clone()).unwrap();
        assert!(picked.requires_replacement());
        for response in [gtk::ResponseType::Cancel, gtk::ResponseType::Accept] {
            let owner = parent.clone();
            glib::idle_add_local_once(move || {
                let question = gtk::Window::list_toplevels()
                    .into_iter()
                    .filter_map(|window| window.downcast::<gtk::MessageDialog>().ok())
                    .find(|window| {
                        window.is_visible() && window.transient_for().as_ref() == Some(&owner)
                    })
                    .expect("replacement question on the selecting window");
                assert!(question.text().unwrap().contains("chosen.bin"));
                question.response(response);
            });
            assert_eq!(
                ctx.block_on(confirm_replacement(
                    &parent,
                    &picked,
                    &CancellationToken::new()
                )),
                response == gtk::ResponseType::Accept
            );
        }
        assert_eq!(std::fs::read(target).unwrap(), b"original");
        parent.close();
    }
}
