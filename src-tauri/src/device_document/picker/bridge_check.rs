use super::*;
use std::sync::Mutex;

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Choice {
    Pair,
    Fast,
    Retry,
    Denied,
    HeldUpload,
    Cancel,
    HeldPicker,
    LatePicker,
    ObserveLatePicker,
    ReleaseLatePicker,
    CompleteLatePicker,
    ComposerPair,
    ComposerReply,
    #[cfg(target_os = "macos")]
    ComposerReplyDrop {
        x: f64,
        y: f64,
    },
}

static NEXT: Mutex<Option<Choice>> = Mutex::new(None);
static LATE_PICKER: Mutex<Option<Uuid>> = Mutex::new(None);

#[tauri::command]
pub(crate) fn prepare_draft_picker_fixture<R: Runtime>(
    #[allow(unused_variables)] window: WebviewWindow<R>,
    choice: Choice,
) -> Result<(), PresentationError> {
    match choice {
        #[cfg(target_os = "macos")]
        Choice::ComposerReplyDrop { x, y } => {
            let path = document("composer-reply")?
                .0
                .to_file_path()
                .ok_or(PresentationError::Unavailable)?;
            let position = tauri::PhysicalPosition::new(x, y);
            let host = window.as_ref().window();
            file_drop::handle(
                &host,
                &tauri::DragDropEvent::Enter {
                    paths: vec![path.clone()],
                    position,
                },
            );
            file_drop::handle(
                &host,
                &tauri::DragDropEvent::Drop {
                    paths: vec![path],
                    position,
                },
            );
            return Ok(());
        }
        Choice::ObserveLatePicker => {
            return LATE_PICKER
                .lock()
                .unwrap()
                .map(|_| ())
                .ok_or(PresentationError::Unavailable);
        }
        Choice::ReleaseLatePicker => {
            let mut late = LATE_PICKER.lock().unwrap();
            let id = late.ok_or(PresentationError::Unavailable)?;
            if ACTIVE.waiting().is_none_or(|waiting| waiting == id) {
                return Err(PresentationError::Unavailable);
            }
            late.take();
            drop(late);
            if ACTIVE.deliver(id, Ok(vec![document("bridge-slow")?])) {
                return Err(PresentationError::Busy);
            }
            return Ok(());
        }
        Choice::CompleteLatePicker => {
            let id = LATE_PICKER
                .lock()
                .unwrap()
                .take()
                .ok_or(PresentationError::Unavailable)?;
            return ACTIVE
                .deliver(id, Ok(vec![document("bridge-slow")?]))
                .then_some(())
                .ok_or(PresentationError::Unavailable);
        }
        _ => {}
    }
    let mut next = NEXT.lock().unwrap();
    if next.is_some() {
        return Err(PresentationError::Busy);
    }
    *next = Some(choice);
    Ok(())
}

pub(super) fn show<R: Runtime>(
    _: &WebviewWindow<R>,
    id: Uuid,
    _: SelectionMode,
) -> Result<(), PresentationError> {
    let choice = NEXT
        .lock()
        .unwrap()
        .take()
        .ok_or(PresentationError::Unavailable)?;
    let files: &[&str] = match choice {
        #[cfg(target_os = "macos")]
        Choice::ComposerReplyDrop { .. } => unreachable!(),
        Choice::Pair => &["bridge-slow", "bridge-fast"],
        Choice::Fast => &["bridge-fast"],
        Choice::Retry => &["bridge-retry"],
        Choice::Denied => &["bridge-denied"],
        Choice::HeldUpload => &["bridge-hold"],
        Choice::ComposerPair => &["composer-slow", "composer-ready"],
        Choice::ComposerReply => &["composer-reply"],
        Choice::Cancel => {
            ACTIVE.deliver(id, Err(PresentationError::Cancelled));
            return Ok(());
        }
        Choice::HeldPicker => return Ok(()),
        Choice::LatePicker => {
            *LATE_PICKER.lock().unwrap() = Some(id);
            return Ok(());
        }
        Choice::ObserveLatePicker | Choice::ReleaseLatePicker | Choice::CompleteLatePicker => {
            unreachable!()
        }
    };
    let selected = files.iter().map(|name| document(name)).collect();
    ACTIVE.deliver(id, selected);
    Ok(())
}

#[cfg(target_os = "macos")]
fn document(name: &str) -> Result<PickedDocument, PresentationError> {
    use objc2_foundation::NSURL;
    use std::path::PathBuf;

    let certificate = PathBuf::from(
        std::env::var_os("UMMKA_HTTP_TEST_CA").ok_or(PresentationError::Unavailable)?,
    );
    let path = certificate
        .parent()
        .ok_or(PresentationError::Unavailable)?
        .join(format!("{name}.txt"));
    std::fs::write(&path, name).map_err(|_| PresentationError::Unavailable)?;
    let url = NSURL::from_file_path(&path).ok_or(PresentationError::Unavailable)?;
    Ok(PickedDocument(url))
}

#[cfg(target_os = "android")]
fn document(name: &str) -> Result<PickedDocument, PresentationError> {
    Ok(PickedDocument(format!(
        "content://muxx.ummka.httpcheck.sourcecheck/draft-{name}"
    )))
}
