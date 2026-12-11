//! The desktop file manager supplies the paths. The composer can redeem only the most recent drop.
use super::{PickedDocument, PresentationError};
#[cfg(target_os = "linux")]
pub(crate) mod linux;
#[cfg(target_os = "macos")]
use objc2_foundation::NSURL;
use serde::Serialize;
use std::{
    path::PathBuf,
    sync::Mutex,
    time::{Duration, Instant},
};
#[cfg(any(test, target_os = "macos"))]
use tauri::DragDropEvent;
#[cfg(target_os = "macos")]
use tauri::Manager;
use tauri::{Emitter, EventTarget, Runtime};
use uuid::Uuid;

#[derive(Default)]
enum Gesture {
    #[default]
    Idle,
    Hovering,
    #[cfg(target_os = "linux")]
    Receiving(Uuid),
    Dropped {
        id: Uuid,
        at: Instant,
        paths: Vec<PathBuf>,
    },
}

#[derive(Default)]
pub(crate) struct FileDrop(Mutex<Gesture>);

#[derive(Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum Update {
    Hover { x: f64, y: f64 },
    Drop { x: f64, y: f64, token: Uuid },
    Leave,
}

impl FileDrop {
    pub(crate) fn clear(&self) {
        *self.0.lock().unwrap() = Gesture::Idle;
    }

    fn hover(&self, x: f64, y: f64) -> Update {
        *self.0.lock().unwrap() = Gesture::Hovering;
        Update::Hover { x, y }
    }

    fn drop_at(gesture: &mut Gesture, paths: Vec<PathBuf>, x: f64, y: f64) -> Update {
        if paths.is_empty() {
            *gesture = Gesture::Idle;
            return Update::Leave;
        }
        let id = Uuid::new_v4();
        *gesture = Gesture::Dropped {
            id,
            paths,
            at: Instant::now(),
        };
        Update::Drop { x, y, token: id }
    }

    fn leave(&self) -> Update {
        let mut gesture = self.0.lock().unwrap();
        // Both platforms may report a leave before the composer has redeemed a drop.
        if matches!(*gesture, Gesture::Hovering) {
            *gesture = Gesture::Idle;
        }
        Update::Leave
    }

    #[cfg(any(test, target_os = "macos"))]
    fn update(&self, event: &DragDropEvent) -> Option<Update> {
        // AppKit supplies logical points, including on Retina displays.
        Some(match event {
            DragDropEvent::Enter { paths, position } if !paths.is_empty() => {
                self.hover(position.x, position.y)
            }
            DragDropEvent::Enter { .. } => {
                self.clear();
                Update::Leave
            }
            DragDropEvent::Over { position }
                if matches!(*self.0.lock().unwrap(), Gesture::Hovering) =>
            {
                Update::Hover {
                    x: position.x,
                    y: position.y,
                }
            }
            DragDropEvent::Drop { paths, position } => Self::drop_at(
                &mut self.0.lock().unwrap(),
                paths.clone(),
                position.x,
                position.y,
            ),
            DragDropEvent::Leave => self.leave(),
            _ => return None,
        })
    }

    fn take_paths(&self, token: Uuid) -> Result<Vec<PathBuf>, PresentationError> {
        let mut gesture = self.0.lock().unwrap();
        if matches!(&*gesture, Gesture::Dropped { id, .. } if *id == token)
            && let Gesture::Dropped { at, paths, .. } = std::mem::take(&mut *gesture)
            && at.elapsed() < Duration::from_secs(5)
        {
            return Ok(paths);
        }
        Err(PresentationError::Cancelled)
    }

    pub(crate) fn documents(&self, token: Uuid) -> Result<Vec<PickedDocument>, PresentationError> {
        let paths = self.take_paths(token)?;
        #[cfg(target_os = "macos")]
        return paths
            .iter()
            .map(|path| {
                NSURL::from_file_path(path)
                    .map(PickedDocument::System)
                    .ok_or(PresentationError::Unavailable)
            })
            .collect();
        #[cfg(target_os = "linux")]
        Ok(paths.into_iter().map(PickedDocument::System).collect())
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn handle<R: Runtime>(window: &tauri::Window<R>, event: &DragDropEvent) {
    if window.label() == "main"
        && let Some(update) = window.state::<FileDrop>().update(event)
    {
        emit(window.app_handle(), update);
    }
}

fn emit<R: Runtime>(app: &tauri::AppHandle<R>, update: Update) {
    let _ = app.emit_to(EventTarget::webview("main"), "composer-file-drop", update);
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn empty_drop_ends_hover() {
        let state = FileDrop::default();
        let position = tauri::PhysicalPosition::new(1.0, 2.0);
        state.update(&DragDropEvent::Enter {
            paths: vec![PathBuf::from("file")],
            position,
        });
        assert!(matches!(
            state.update(&DragDropEvent::Drop {
                paths: vec![],
                position
            }),
            Some(Update::Leave)
        ));
        assert!(state.update(&DragDropEvent::Over { position }).is_none());
    }
    #[test]
    fn only_latest_system_drop_can_be_consumed_once() {
        let state = FileDrop::default();
        let event = DragDropEvent::Drop {
            paths: vec![PathBuf::from("first"), PathBuf::from("second")],
            position: tauri::PhysicalPosition::new(1.0, 2.0),
        };
        let Some(Update::Drop { token: old, .. }) = state.update(&event) else {
            panic!()
        };
        let Some(Update::Drop { token, .. }) = state.update(&event) else {
            panic!()
        };
        assert!(state.take_paths(old).is_err());
        state.update(&DragDropEvent::Leave);
        assert_eq!(
            state.take_paths(token).unwrap(),
            vec![PathBuf::from("first"), PathBuf::from("second")]
        );
        assert!(state.take_paths(token).is_err());
    }
}
