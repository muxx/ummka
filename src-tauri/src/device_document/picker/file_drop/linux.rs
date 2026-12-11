//! GTK supplies widget-local logical coordinates and local file URIs from the desktop.
use super::{FileDrop, emit};
use gtk::{gdk, glib, prelude::*};
use std::{cell::RefCell, path::PathBuf, rc::Rc};
use tauri::{Manager, Runtime, WebviewWindow};
// GTK may send drag-leave immediately before drag-drop on the same context.
struct Offer {
    context: glib::WeakRef<gdk::DragContext>,
    position: Option<(i32, i32)>,
    // None until the source answers. An empty list means it did not offer local files.
    files: Option<Vec<PathBuf>>,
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
                }
                return true;
            }
            *active = Some(Offer {
                context: ctx.downgrade(),
                position: Some((x, y)),
                files: None,
            });
            drop(active);
            widget.drag_get_data(ctx, &uri_list, time);
            true
        });
        let leave_app = app.clone();
        let leaving = offer.clone();
        view.connect_drag_leave(move |_, ctx, _| {
            if let Some(current) = leaving.borrow_mut().as_mut()
                && current.context.upgrade().as_ref() == Some(ctx)
            {
                current.position = None;
            }
            emit(&leave_app, leave_app.state::<FileDrop>().leave());
        });
        let dropped = offer.clone();
        let drop_app = app.clone();
        view.connect_drag_drop(move |_, ctx, x, y, time| {
            let paths = dropped
                .borrow_mut()
                .take_if(|offer| offer.context.upgrade().as_ref() == Some(ctx))
                .and_then(|offer| offer.files);
            let Some(paths) = paths.filter(|paths| !paths.is_empty()) else {
                return false;
            };
            let state = drop_app.state::<FileDrop>();
            let update = FileDrop::drop_at(&mut state.0.lock().unwrap(), paths, x.into(), y.into());
            emit(&drop_app, update);
            ctx.drag_finish(true, false, time);
            true
        });
        view.connect_drag_data_received(move |widget, ctx, _, _, data, _, time| {
            if data.target() != uri_list {
                return;
            }
            let mut active = offer.borrow_mut();
            let Some(current) = active.as_mut().filter(|offer| {
                offer.context.upgrade().as_ref() == Some(ctx) && offer.files.is_none()
            }) else {
                return;
            };
            widget.stop_signal_emission_by_name("drag-data-received");
            let files = data
                .uris()
                .iter()
                .map(|uri| local_path(uri))
                .collect::<Option<Vec<_>>>()
                .unwrap_or_default();
            let accepted = !files.is_empty();
            current.files = Some(files);
            if let Some((x, y)) = current.position {
                if accepted {
                    ctx.drag_status(gdk::DragAction::COPY, time);
                    emit(&app, app.state::<FileDrop>().hover(x.into(), y.into()));
                } else {
                    ctx.drag_status(gdk::DragAction::empty(), time);
                }
            }
        });
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::ffi::OsStrExt;
    #[test]
    fn local_uris_preserve_filename_bytes() {
        let path = local_path("file:///tmp/first%20%FF.jpg").unwrap();
        assert_eq!(path.as_os_str().as_bytes(), b"/tmp/first \xff.jpg");
        assert!(local_path("https://example.test/first.jpg").is_none());
        assert!(local_path("file://remote.example/tmp/first.jpg").is_none());
    }
}
