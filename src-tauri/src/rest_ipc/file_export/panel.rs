use super::{ExportError, destination::PickedFile};
use block2::RcBlock;
use objc2::{MainThreadMarker, rc::Retained};
use objc2_app_kit::{NSModalResponseCancel, NSModalResponseOK, NSSavePanel, NSWindow};
use objc2_foundation::NSString;
use std::{cell::RefCell, collections::HashMap, rc::Rc};
use tauri::{Runtime, Window};
use tokio::sync::oneshot;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

type Choice = Result<Option<PickedFile>, ExportError>;
struct Presented {
    id: Uuid,
    panel: Retained<NSSavePanel>,
}
thread_local! {static PANELS: RefCell<HashMap<String,Presented>> = RefCell::new(HashMap::new());}
fn remove(label: &str, id: Uuid) -> Option<Presented> {
    PANELS.with_borrow_mut(|panels| {
        if panels.get(label).is_some_and(|p| p.id == id) {
            panels.remove(label)
        } else {
            None
        }
    })
}

pub(super) async fn choose<R: Runtime>(
    window: Window<R>,
    name: Option<String>,
    cancel: &CancellationToken,
) -> Choice {
    if cancel.is_cancelled() {
        return Ok(None);
    }
    let id = Uuid::new_v4();
    let (send, receive) = oneshot::channel();
    let owner = window.clone();
    let stop = cancel.clone();
    window
        .run_on_main_thread(move || {
            if stop.is_cancelled() {
                let _ = send.send(Ok(None));
                return;
            }
            let label = owner.label().to_owned();
            if PANELS.with_borrow(|panels| panels.contains_key(&label)) {
                let _ = send.send(Err(ExportError::Busy));
                return;
            }
            let Some(marker) = MainThreadMarker::new() else {
                let _ = send.send(Err(ExportError::Dialog));
                return;
            };
            // The live Tauri window owns this NSWindow. Retain it while presenting the sheet on the main thread.
            let Some(native) = owner
                .ns_window()
                .ok()
                .and_then(|ptr| unsafe { Retained::retain(ptr.cast::<NSWindow>()) })
            else {
                let _ = send.send(Err(ExportError::Dialog));
                return;
            };
            let panel = NSSavePanel::savePanel(marker);
            if let Some(name) = name {
                panel.setNameFieldStringValue(&NSString::from_str(&name));
            }
            #[cfg(feature = "webview-check")]
            let check = super::panel_check::prepare(&panel);
            PANELS.with_borrow_mut(|panels| {
                panels.insert(
                    label.clone(),
                    Presented {
                        id,
                        panel: panel.clone(),
                    },
                )
            });
            let sender = Rc::new(RefCell::new(Some(send)));
            #[cfg(feature = "webview-check")]
            let selected_fixture = check.clone();
            let block = RcBlock::new(move |response| {
                let current = remove(&label, id);
                let choice = if stop.is_cancelled() || response == NSModalResponseCancel {
                    Ok(None)
                } else if response == NSModalResponseOK {
                    current
                        .and_then(|p| p.panel.URL())
                        .ok_or(ExportError::Dialog)
                        .and_then(|url| {
                            #[cfg(feature = "webview-check")]
                            if selected_fixture
                                .as_ref()
                                .is_some_and(|check| !check.matches(&url))
                            {
                                return Err(ExportError::Dialog);
                            }
                            PickedFile::selected(url)
                                .map(Some)
                                .map_err(|_| ExportError::Destination)
                        })
                } else {
                    Err(ExportError::Dialog)
                };
                if let Some(tx) = sender.take() {
                    let _ = tx.send(choice);
                }
            });
            panel.beginSheetModalForWindow_completionHandler(&native, &block);
            #[cfg(feature = "webview-check")]
            if let Some(check) = check {
                check.observe(owner, id);
            }
        })
        .map_err(|_| ExportError::Dialog)?;
    tokio::select! {biased;
        _=cancel.cancelled()=>{
            let label=window.label().to_owned();let (removed,wait)=oneshot::channel();
            window.run_on_main_thread(move||{
                if let Some(p)=remove(&label,id) {
                    // This is the retained native panel owned by this request and window.
                    unsafe{p.panel.cancel(None)};
                }
                let _=removed.send(());
            }).map_err(|_|ExportError::Dialog)?;
            wait.await.map_err(|_|ExportError::Dialog)?; Ok(None)
        }
        choice=receive=> choice.map_err(|_|ExportError::Dialog)?,
    }
}

#[cfg(feature = "webview-check")]
pub(super) fn checked_panel(label: &str, id: Uuid) -> Option<Retained<NSSavePanel>> {
    PANELS.with_borrow(|panels| {
        panels
            .get(label)
            .filter(|entry| entry.id == id)
            .map(|entry| entry.panel.clone())
    })
}
