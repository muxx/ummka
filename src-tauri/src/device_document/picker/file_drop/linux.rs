//! GTK supplies widget-local logical coordinates and local file URIs from the desktop.
use super::{FileDrop, emit};
use gtk::{gdk, glib, prelude::*};
use std::{cell::RefCell, path::PathBuf, rc::Rc};
use tauri::{Manager, Runtime, WebviewWindow};
use uuid::Uuid;

// GTK may send drag-leave immediately before drag-drop on the same context.
struct Offer {
    id: Uuid,
    context: glib::WeakRef<gdk::DragContext>,
    position: Option<(i32, i32)>,
    // None until the source answers. An empty list means it did not offer local files.
    files: Option<Vec<PathBuf>>,
}

// A release consumes the offer even when GTK has not delivered its URIs yet.
fn release(
    active: &mut Option<Offer>,
    matches: impl FnOnce(&Offer) -> bool,
) -> Option<Vec<PathBuf>> {
    active
        .take_if(|offer| matches(offer))
        .and_then(|offer| offer.files)
}

fn receiving(active: &mut Option<Offer>, id: Uuid) -> Option<&mut Offer> {
    active
        .as_mut()
        .filter(|offer| offer.id == id && offer.position.is_some())
}

fn local_path(uri: &str) -> Option<PathBuf> {
    let (path, host) = glib::filename_from_uri(uri).ok()?;
    (path.is_absolute() && host.is_none_or(|name| name.eq_ignore_ascii_case("localhost")))
        .then_some(path)
}

pub(crate) fn install<R: Runtime>(window: &WebviewWindow<R>) -> tauri::Result<()> {
    let app = window.app_handle().clone();
    window.with_webview(move |platform| {
        let view = platform.inner();
        let uri_list = gdk::Atom::intern("text/uri-list");
        let accepts = move |ctx: &gdk::DragContext| {
            ctx.actions().contains(gdk::DragAction::COPY) && ctx.list_targets().contains(&uri_list)
        };
        let offer: Rc<RefCell<Option<Offer>>> = Rc::default();
        let motion = offer.clone();
        let hover_app = app.clone();
        view.connect_drag_motion(move |widget, ctx, x, y, time| {
            if !accepts(ctx) {
                return false;
            }
            let mut active = motion.borrow_mut();
            if let Some(current) = active.as_mut()
                && current.context.upgrade().as_ref() == Some(ctx)
                && current.position.is_some()
            {
                current.position = Some((x, y));
                if let Some(paths) = &current.files {
                    if paths.is_empty() {
                        return false;
                    }
                    ctx.drag_status(gdk::DragAction::COPY, time);
                    emit(
                        &hover_app,
                        hover_app.state::<FileDrop>().hover(x.into(), y.into()),
                    );
                } else {
                    ctx.drag_status(gdk::DragAction::empty(), time);
                }
                return true;
            }
            let id = Uuid::new_v4();
            *active = Some(Offer {
                id,
                context: ctx.downgrade(),
                position: Some((x, y)),
                files: None,
            });
            drop(active);
            // Wayland can reuse the previous drag context, including its selected action.
            ctx.drag_status(gdk::DragAction::empty(), time);
            // Request this drag's selection; this is distinct from the user's copy/paste clipboard.
            let selection =
                gtk::Clipboard::for_display(&widget.display(), &ctx.drag_get_selection());
            let offered = motion.clone();
            let app = hover_app.clone();
            selection.request_uris(move |_, uris| {
                let mut active = offered.borrow_mut();
                let Some(current) = receiving(&mut active, id) else {
                    return;
                };
                let (Some((x, y)), Some(ctx)) = (current.position, current.context.upgrade())
                else {
                    return;
                };
                let paths = uris
                    .iter()
                    .map(|uri| local_path(uri))
                    .collect::<Option<Vec<_>>>()
                    .unwrap_or_default();
                let accepted = !paths.is_empty();
                current.files = Some(paths);
                if accepted {
                    ctx.drag_status(gdk::DragAction::COPY, time);
                    emit(&app, app.state::<FileDrop>().hover(x.into(), y.into()));
                } else {
                    ctx.drag_status(gdk::DragAction::empty(), time);
                }
            });
            true
        });
        let leave_app = app.clone();
        let leaving = offer.clone();
        view.connect_drag_leave(move |_, ctx, _| {
            if let Some(current) = leaving.borrow_mut().as_mut()
                && current.context.upgrade().as_ref() == Some(ctx)
            {
                current.position = None;
                let id = current.id;
                let ended = leaving.clone();
                // GTK emits leave and drop in the same dispatch when the pointer is released.
                glib::idle_add_local_once(move || {
                    ended
                        .borrow_mut()
                        .take_if(|offer| offer.id == id && offer.position.is_none());
                });
            }
            emit(&leave_app, leave_app.state::<FileDrop>().leave());
        });
        let dropped = offer.clone();
        let drop_app = app.clone();
        view.connect_drag_drop(move |_, ctx, x, y, time| {
            let paths = release(&mut dropped.borrow_mut(), |offer| {
                offer.context.upgrade().as_ref() == Some(ctx)
            });
            let Some(paths) = paths.filter(|paths| !paths.is_empty()) else {
                return false;
            };
            let state = drop_app.state::<FileDrop>();
            let update = FileDrop::drop_at(&mut state.0.lock().unwrap(), paths, x.into(), y.into());
            emit(&drop_app, update);
            ctx.drag_finish(true, false, time);
            true
        });
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::ffi::OsStrExt;
    #[test]
    fn release_precedes_the_delayed_selection_reply() {
        let start = || Offer {
            id: Uuid::new_v4(),
            context: glib::WeakRef::new(),
            position: Some((20, 40)),
            files: None,
        };
        let mut active = Some(start());
        let first = active.as_ref().unwrap().id;
        assert!(release(&mut active, |_| true).is_none());
        assert!(receiving(&mut active, first).is_none());

        active = Some(start());
        let second = active.as_ref().unwrap().id;
        assert!(receiving(&mut active, first).is_none());
        let selected = vec![PathBuf::from("reply.txt")];
        receiving(&mut active, second).unwrap().files = Some(selected.clone());
        assert_eq!(release(&mut active, |_| true), Some(selected));
    }

    #[test]
    fn local_uris_preserve_filename_bytes() {
        let path = local_path("file:///tmp/first%20%FF.jpg").unwrap();
        assert_eq!(path.as_os_str().as_bytes(), b"/tmp/first \xff.jpg");
        assert!(local_path("https://example.test/first.jpg").is_none());
        assert!(local_path("file://remote.example/tmp/first.jpg").is_none());
    }
}
