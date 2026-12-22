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
    DraftPhoto,
    ComposerPair,
    ComposerExisting,
    #[cfg(target_os = "android")]
    ComposerGallery,
    ComposerReply,
    #[cfg(target_os = "macos")]
    ComposerPaste {
        mixed: bool,
        #[serde(default, rename = "plainUrl")]
        plain_url: bool,
        #[serde(default)]
        oversized: bool,
    },
    #[cfg(target_os = "macos")]
    ComposerReplyDrop {
        x: f64,
        y: f64,
    },
}

static NEXT: Mutex<Option<Choice>> = Mutex::new(None);
static LATE_PICKER: Mutex<Option<Uuid>> = Mutex::new(None);

#[cfg(target_os = "android")]
pub(super) fn gallery_prepared() -> bool {
    matches!(*NEXT.lock().unwrap(), Some(Choice::ComposerGallery))
}

#[tauri::command]
pub(crate) fn prepare_draft_picker_fixture<R: Runtime>(
    #[allow(unused_variables)] window: WebviewWindow<R>,
    choice: Choice,
) -> Result<(), PresentationError> {
    match choice {
        #[cfg(target_os = "macos")]
        Choice::ComposerPaste {
            mixed,
            plain_url,
            oversized,
        } => {
            // The disposable hosted macOS job owns its login session and general pasteboard.
            if option_env!("RUNNER_ENVIRONMENT") != Some("github-hosted") {
                return Err(PresentationError::Unsupported);
            }
            unsafe extern "C" {
                fn ummka_fixture_paste(
                    view: *mut std::ffi::c_void,
                    mixed: bool,
                    plain_url: bool,
                    icon: *const u8,
                    icon_len: usize,
                );
            }
            window
                .with_webview(move |webview| unsafe {
                    let icon: &[u8] = if oversized {
                        include_bytes!("../../../icons/night-aurora.png")
                    } else {
                        &[]
                    };
                    ummka_fixture_paste(
                        webview.inner().cast(),
                        mixed,
                        plain_url,
                        icon.as_ptr(),
                        icon.len(),
                    );
                })
                .map_err(|_| PresentationError::Unavailable)?;
            return Ok(());
        }
        #[cfg(target_os = "macos")]
        Choice::ComposerReplyDrop { x, y } => {
            unsafe extern "C" {
                fn ummka_fixture_drop(
                    view: *mut std::ffi::c_void,
                    url: *const objc2_foundation::NSURL,
                    x: f64,
                    y: f64,
                );
            }
            let PickedDocument::System(url) = document("composer-reply")?;
            window
                .with_webview(move |webview| {
                    // with_webview supplies the live WKWebView on the main thread.
                    unsafe { ummka_fixture_drop(webview.inner().cast(), &*url, x, y) };
                })
                .map_err(|_| PresentationError::Unavailable)?;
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
        Choice::ComposerReplyDrop { .. } | Choice::ComposerPaste { .. } => unreachable!(),
        Choice::Pair => &["bridge-slow", "bridge-fast"],
        Choice::Fast => &["bridge-fast"],
        Choice::Retry => &["bridge-retry"],
        Choice::Denied => &["bridge-denied"],
        Choice::HeldUpload => &["bridge-hold"],
        Choice::DraftPhoto => &["draft-photo"],
        Choice::ComposerExisting => &[
            "composer-slot1",
            "composer-slot2",
            "composer-slot3",
            "composer-slot4",
            "composer-slot5",
            "composer-slot6",
            "composer-slot7",
            "composer-slot8",
        ],
        Choice::ComposerPair => &["composer-slow", "composer-ready", "composer-held"],
        #[cfg(target_os = "android")]
        Choice::ComposerGallery => &["composer-gallery", "composer-video"],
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
    let image = matches!(
        name,
        "draft-photo" | "composer-slow" | "composer-ready" | "composer-held"
    );
    let path = certificate
        .parent()
        .ok_or(PresentationError::Unavailable)?
        .join(if name == "composer-slow" {
            format!("{name}.bmp")
        } else if image {
            format!("{name}.png")
        } else {
            format!("{name}.txt")
        });
    let content: &[u8] = if name == "composer-slow" {
        &[
            66, 77, 62, 0, 0, 0, 0, 0, 0, 0, 54, 0, 0, 0, 40, 0, 0, 0, 2, 0, 0, 0, 1, 0, 0, 0, 1,
            0, 24, 0, 0, 0, 0, 0, 8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
            255, 0, 255, 0, 0, 0,
        ]
    } else if image {
        &[
            137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 2, 0, 0, 0, 1,
            8, 2, 0, 0, 0, 123, 64, 232, 221, 0, 0, 0, 15, 73, 68, 65, 84, 120, 156, 99, 248, 207,
            192, 192, 240, 159, 1, 0, 7, 255, 1, 255, 1, 127, 137, 167, 0, 0, 0, 0, 73, 69, 78, 68,
            174, 66, 96, 130,
        ]
    } else {
        name.as_bytes()
    };
    std::fs::write(&path, content).map_err(|_| PresentationError::Unavailable)?;
    let url = NSURL::from_file_path(&path).ok_or(PresentationError::Unavailable)?;
    Ok(PickedDocument::System(url))
}

#[cfg(target_os = "android")]
fn document(name: &str) -> Result<PickedDocument, PresentationError> {
    Ok(PickedDocument::System(format!(
        "content://muxx.ummka.httpcheck.sourcecheck/draft-{name}"
    )))
}
