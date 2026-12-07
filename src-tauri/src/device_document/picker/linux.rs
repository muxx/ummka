use super::*;
use crate::linux_file_dialog::FileDialogOwner;
use gtk::{FileChooserAction, FileChooserDialog, ResponseType, glib, prelude::*};
use std::{cell::RefCell, path::PathBuf};

pub(super) type Locator = PathBuf;

pub(super) async fn source(path: Locator) -> Result<Arc<SelectedDocument>, DocumentUnavailable> {
    SelectedDocument::from_selected_path(path).await
}

thread_local! {
    static DISPLAYED: RefCell<Option<(Uuid, FileChooserDialog, FileDialogOwner)>> = const { RefCell::new(None) };
}

fn take_dialog(id: Uuid) -> Option<FileChooserDialog> {
    DISPLAYED.with_borrow_mut(|slot| {
        slot.take_if(|(request, _, _)| *request == id)
            .map(|(_, dialog, _)| dialog)
    })
}

pub(super) fn show<R: Runtime>(
    window: &WebviewWindow<R>,
    id: Uuid,
    mode: SelectionMode,
) -> Result<(), PresentationError> {
    let owner = window.clone();
    window
        .run_on_main_thread(move || {
            if ACTIVE.waiting() != Some(id) {
                return;
            }
            let Ok(parent) = owner.gtk_window() else {
                ACTIVE.deliver(id, Err(PresentationError::Unavailable));
                return;
            };
            let Some(reservation) = FileDialogOwner::reserve(parent.upcast_ref()) else {
                ACTIVE.deliver(id, Err(PresentationError::Busy));
                return;
            };
            let tr = |message| glib::dgettext(Some("gtk30"), message);
            let dialog = FileChooserDialog::with_buttons(
                Some(&tr("Select a File")),
                Some(&parent),
                FileChooserAction::Open,
                &[
                    (&tr("_Cancel"), ResponseType::Cancel),
                    (&tr("_Open"), ResponseType::Accept),
                ],
            );
            dialog.set_modal(true);
            dialog.set_destroy_with_parent(true);
            dialog.set_local_only(true);
            dialog.set_select_multiple(mode == SelectionMode::Multiple);
            dialog.set_default_response(ResponseType::Accept);
            dialog.connect_response(move |panel, response| {
                if take_dialog(id).is_none() {
                    return;
                }
                let result = match response {
                    ResponseType::Accept => Ok(panel
                        .filenames()
                        .into_iter()
                        .map(PickedDocument::System)
                        .collect()),
                    ResponseType::Cancel | ResponseType::DeleteEvent => {
                        Err(PresentationError::Cancelled)
                    }
                    _ => Err(PresentationError::Unavailable),
                };
                panel.hide();
                // The instance is no longer presented. close() may emit another signal.
                panel.close();
                ACTIVE.deliver(id, result);
            });
            dialog.connect_destroy(move |_| {
                if take_dialog(id).is_some() {
                    ACTIVE.deliver(id, Err(PresentationError::Cancelled));
                }
            });
            DISPLAYED.with_borrow_mut(|slot| *slot = Some((id, dialog.clone(), reservation)));
            dialog.show();
        })
        .map_err(|_| PresentationError::Unavailable)
}

pub(super) fn dismiss<R: Runtime>(app: &AppHandle<R>, id: Uuid) {
    let _ = app.run_on_main_thread(move || {
        if let Some(dialog) = take_dialog(id) {
            dialog.hide();
            dialog.close();
        }
    });
}
