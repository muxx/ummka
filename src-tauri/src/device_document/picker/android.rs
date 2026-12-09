use super::*;
use jni::{
    EnvUnowned,
    errors::ThrowRuntimeExAndDefault,
    jni_mangle,
    objects::{JObject, JString},
};

pub(super) type Locator = String;
pub(super) async fn source(uri: Locator) -> Result<Arc<SelectedDocument>, DocumentUnavailable> {
    SelectedDocument::from_picker_uri(uri).await
}

pub(super) fn returned_documents(uris: &str) -> Result<Vec<PickedDocument>, PresentationError> {
    let uris: Vec<String> =
        serde_json::from_str(uris).map_err(|_| PresentationError::Unavailable)?;
    Ok(uris.into_iter().map(PickedDocument::System).collect())
}
pub(super) fn show<R: Runtime>(
    window: &WebviewWindow<R>,
    id: Uuid,
    mode: SelectionMode,
) -> Result<(), PresentationError> {
    present(
        window,
        id,
        if mode == SelectionMode::Multiple {
            "documents"
        } else {
            "document"
        },
        String::new(),
        0,
    )
}

pub(super) async fn pick_media<R: Runtime>(
    window: &WebviewWindow<R>,
    owner: &CancellationToken,
    media: Media,
    slots: usize,
) -> Result<Vec<PickedDocument>, PresentationError> {
    match media {
        Media::Gallery => {
            let limit = u8::try_from(slots).map_err(|_| PresentationError::Unavailable)?;
            let mode = if limit == 1 {
                SelectionMode::One
            } else {
                SelectionMode::Multiple
            };
            #[cfg(feature = "webview-check")]
            if super::bridge_check::gallery_prepared() {
                return pick_with(window, mode, owner, super::bridge_check::show).await;
            }
            pick_with(window, mode, owner, |win, id, _| {
                present(win, id, "gallery", String::new(), limit)
            })
            .await
        }
        Media::Camera => {
            let dir = window
                .path()
                .app_cache_dir()
                .map_err(|_| PresentationError::Unavailable)?
                .join("composer-camera");
            std::fs::create_dir_all(&dir).map_err(|_| PresentationError::Unavailable)?;
            let capture = tempfile::Builder::new()
                .prefix("IMG_")
                .suffix(".jpg")
                .tempfile_in(dir)
                .map_err(|_| PresentationError::Unavailable)?;
            let path = capture
                .path()
                .to_str()
                .ok_or(PresentationError::Unavailable)?
                .to_owned();
            pick_with(window, SelectionMode::One, owner, |win, id, _| {
                present(win, id, "camera", path, 1)
            })
            .await?;
            Ok(vec![PickedDocument::Camera(capture)])
        }
    }
}

fn present<R: Runtime>(
    window: &WebviewWindow<R>,
    id: Uuid,
    kind: &'static str,
    path: String,
    limit: u8,
) -> Result<(), PresentationError> {
    window
        .with_webview(move |view| {
            view.jni_handle().exec(move |env, activity, _| {
                if ACTIVE.waiting() != Some(id) {
                    return;
                }
                if activity.is_null() {
                    ACTIVE.deliver(id, Err(PresentationError::Cancelled));
                    return;
                }
                let start = || {
                    let request = env.new_string(id.to_string())?;
                    let kind = env.new_string(kind)?;
                    let path = env.new_string(path)?;
                    env.call_method(
                        activity,
                        "presentDocumentPicker",
                        "(Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;I)V",
                        &[
                            (&request).into(),
                            (&kind).into(),
                            (&path).into(),
                            i32::from(limit).into(),
                        ],
                    )
                    .map(|_| ())
                };
                if start().is_err() {
                    let _ = env.exception_clear();
                    ACTIVE.deliver(id, Err(PresentationError::Unavailable));
                }
            })
        })
        .map_err(|_| PresentationError::Unavailable)
}
pub(super) fn dismiss<R: Runtime>(app: &AppHandle<R>, id: Uuid) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.with_webview(move |view| {
            view.jni_handle().exec(move |env, activity, _| {
                if activity.is_null() {
                    return;
                }
                let mut finish = || {
                    let request = env.new_string(id.to_string())?;
                    env.call_method(
                        activity,
                        "dismissDocumentPicker",
                        "(Ljava/lang/String;)V",
                        &[(&request).into()],
                    )
                    .map(|_| ())
                };
                if finish().is_err() {
                    let _ = env.exception_clear();
                }
            })
        });
    }
}

#[jni_mangle("muxx.ummka.DocumentPicker")]
pub fn native_waiting<'local>(
    mut env: EnvUnowned<'local>,
    _: JObject<'local>,
    request: JString<'local>,
) -> bool {
    env.with_env(|env| {
        let id = Uuid::try_parse(&request.try_to_string(env)?).ok();
        Ok::<_, jni::errors::Error>(id.is_some_and(|id| ACTIVE.waiting() == Some(id)))
    })
    .resolve::<ThrowRuntimeExAndDefault>()
}

#[jni_mangle("muxx.ummka.DocumentPicker")]
pub fn native_result<'local>(
    mut env: EnvUnowned<'local>,
    _: JObject<'local>,
    request: JString<'local>,
    code: i32,
    uris: JString<'local>,
) {
    env.with_env(|env| {
        if let Ok(id) = Uuid::try_parse(&request.try_to_string(env)?)
            && ACTIVE.waiting() == Some(id)
        {
            let result = match code {
                0 => uris
                    .try_to_string(env)
                    .map_err(|_| PresentationError::Unavailable)
                    .and_then(|json| returned_documents(&json)),
                1 => Err(PresentationError::Cancelled),
                2 => Err(PresentationError::Busy),
                _ => Err(PresentationError::Unavailable),
            };
            ACTIVE.deliver(id, result);
        }
        Ok::<_, jni::errors::Error>(())
    })
    .resolve::<ThrowRuntimeExAndDefault>();
}
