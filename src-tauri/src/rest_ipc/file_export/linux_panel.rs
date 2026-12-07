use super::{ExportError, destination::PickedFile};
use gtk::{glib, prelude::*};
use std::{cell::RefCell, collections::HashSet};
use tauri::{Runtime, Window};
use tokio::sync::oneshot;
use tokio_util::sync::CancellationToken;

type Choice = Result<Option<PickedFile>, ExportError>;

async fn pick(parent: &gtk::Window, name: Option<String>, cancel: &CancellationToken) -> Choice {
    if cancel.is_cancelled() {
        return Ok(None);
    }
    let tr = |message| glib::dgettext(Some("gtk30"), message);
    let dialog = gtk::FileChooserDialog::with_buttons(
        Some(&tr("Save As")),
        Some(parent),
        gtk::FileChooserAction::Save,
        &[
            (&tr("_Cancel"), gtk::ResponseType::Cancel),
            (&tr("_Save"), gtk::ResponseType::Accept),
        ],
    );
    dialog.set_modal(true);
    dialog.set_local_only(true);
    dialog.set_default_response(gtk::ResponseType::Accept);
    // Confirm against the selected filesystem destination once, before writing.
    dialog.set_do_overwrite_confirmation(false);
    if let Some(name) = name {
        dialog.set_current_name(&name);
    }
    let accepted = tokio::select! {
        biased;
        () = cancel.cancelled() => false,
        response = dialog.run_future() => response == gtk::ResponseType::Accept,
    };
    let path = dialog.filename();
    dialog.hide();
    dialog.close();
    if !accepted {
        return Ok(None);
    }
    let path = path.ok_or(ExportError::Destination)?;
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
    dialog.hide();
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
