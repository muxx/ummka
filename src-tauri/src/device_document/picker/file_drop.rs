//! Finder supplies the paths. The composer can redeem only the most recent drop.
use super::{PickedDocument, PresentationError};
use objc2_foundation::NSURL;
use serde::Serialize;
use std::{
    path::PathBuf,
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{DragDropEvent, Emitter, EventTarget, Manager, Runtime, Window};
use uuid::Uuid;

#[derive(Default)]
enum Gesture {
    #[default]
    Idle,
    Hovering,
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

    fn update(&self, event: &DragDropEvent) -> Option<Update> {
        let mut gesture = self.0.lock().unwrap();
        // Wry's WKWebView reports AppKit points, including on Retina displays.
        let update = match event {
            DragDropEvent::Enter { paths, position } if !paths.is_empty() => {
                *gesture = Gesture::Hovering;
                Update::Hover {
                    x: position.x,
                    y: position.y,
                }
            }
            DragDropEvent::Over { position } if matches!(*gesture, Gesture::Hovering) => {
                Update::Hover {
                    x: position.x,
                    y: position.y,
                }
            }
            DragDropEvent::Drop { paths, position } if !paths.is_empty() => {
                let id = Uuid::new_v4();
                *gesture = Gesture::Dropped {
                    id,
                    at: Instant::now(),
                    paths: paths.clone(),
                };
                Update::Drop {
                    x: position.x,
                    y: position.y,
                    token: id,
                }
            }
            DragDropEvent::Leave => {
                // AppKit may send a leave after delivery, before the IPC is processed.
                if matches!(*gesture, Gesture::Hovering) {
                    *gesture = Gesture::Idle;
                }
                Update::Leave
            }
            DragDropEvent::Enter { .. } | DragDropEvent::Drop { .. } => {
                *gesture = Gesture::Idle;
                Update::Leave
            }
            _ => return None,
        };
        Some(update)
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
        self.take_paths(token)?
            .iter()
            .map(|path| {
                NSURL::from_file_path(path)
                    .map(PickedDocument::System)
                    .ok_or(PresentationError::Unavailable)
            })
            .collect()
    }
}

pub(crate) fn handle<R: Runtime>(window: &Window<R>, event: &DragDropEvent) {
    if window.label() == "main"
        && let Some(update) = window.state::<FileDrop>().update(event)
    {
        let _ = window.emit_to(EventTarget::webview("main"), "composer-file-drop", update);
    }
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
