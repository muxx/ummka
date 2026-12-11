//! GTK supplies widget-local logical coordinates and local file URIs from the desktop.
use super::{FileDrop, Gesture, Update, emit};
use gtk::{gdk, glib, prelude::*};
use std::{cell::RefCell, path::PathBuf, rc::Rc};
use tauri::{Manager, Runtime, WebviewWindow};
use uuid::Uuid;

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
        let hover_app = app.clone();
        view.connect_drag_motion(move |_, ctx, x, y, time| {
            if !accepts(ctx) {
                return false;
            }
            ctx.drag_status(gdk::DragAction::COPY, time);
            emit(
                &hover_app,
                hover_app.state::<FileDrop>().hover(x.into(), y.into()),
            );
            true
        });
        let leave_app = app.clone();
        view.connect_drag_leave(move |_, _, _| {
            emit(&leave_app, leave_app.state::<FileDrop>().leave());
        });
        let pending = Rc::new(RefCell::new(None));
        let waiting = pending.clone();
        let drop_app = app.clone();
        view.connect_drag_drop(move |widget, ctx, x, y, time| {
            if !accepts(ctx) {
                return false;
            }
            let id = Uuid::new_v4();
            *drop_app.state::<FileDrop>().0.lock().unwrap() = Gesture::Receiving(id);
            waiting.replace(Some((ctx.clone(), id, x, y)));
            widget.drag_get_data(ctx, &uri_list, time);
            true
        });
        view.connect_drag_data_received(move |widget, ctx, _, _, data, _, time| {
            if data.target() != uri_list {
                return;
            }
            let Some((_, id, x, y)) = pending.borrow_mut().take_if(|(source, ..)| source == ctx)
            else {
                return;
            };
            widget.stop_signal_emission_by_name("drag-data-received");
            let paths = data
                .uris()
                .iter()
                .map(|uri| local_path(uri))
                .collect::<Option<Vec<_>>>();
            let state = app.state::<FileDrop>();
            let mut gesture = state.0.lock().unwrap();
            let update =
                matches!(*gesture, Gesture::Receiving(waiting) if id == waiting).then(|| {
                    FileDrop::drop_at(&mut gesture, paths.unwrap_or_default(), x.into(), y.into())
                });
            drop(gesture);
            ctx.drag_finish(matches!(update, Some(Update::Drop { .. })), false, time);
            if let Some(update) = update {
                emit(&app, update);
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
