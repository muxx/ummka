use super::{Error, Reader};
use crate::system_presentation::{PresentationError, Presentations};
use jni::{
    EnvUnowned,
    errors::ThrowRuntimeExAndDefault,
    jni_mangle,
    objects::{JObject, JString},
};
use std::{fs::File, os::fd::FromRawFd};
use tauri::{Runtime, Webview};
use tokio::io::AsyncWriteExt;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

struct Destination {
    file: File,
    complete: std::sync::mpsc::Sender<bool>,
}

static ACTIVE: Presentations<Destination> = Presentations::new();

pub(super) async fn save<R: Runtime>(
    view: &Webview<R>,
    mut input: Reader,
    name: String,
    mime: String,
    cancel: &CancellationToken,
) -> Result<(), Error> {
    let (id, result) = ACTIVE.reserve().map_err(|_| Error::Unavailable)?;
    let show = view.with_webview(move |webview| {
        webview.jni_handle().exec(move |env, activity, _| {
            if ACTIVE.waiting() != Some(id) {
                return;
            }
            let call = || {
                let request = env.new_string(id.to_string())?;
                let name = env.new_string(name)?;
                let mime = env.new_string(mime)?;
                env.call_method(
                    activity,
                    "presentSaveDocument",
                    "(Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;)V",
                    &[(&request).into(), (&name).into(), (&mime).into()],
                )
            };
            if (call)().is_err() {
                let _ = env.exception_clear();
                ACTIVE.deliver(id, Err(PresentationError::Unavailable));
            }
        })
    });
    let destination = tokio::select! {
        biased;
        _ = cancel.cancelled() => Err(Error::Cancelled),
        result = async {
            show.map_err(|_| Error::Unavailable)?;
            result.await.map_err(|_| Error::Unavailable)?.map_err(|error| {
                if error == PresentationError::Cancelled { Error::Cancelled } else { Error::Unavailable }
            })
        } => result,
    };
    let saved = match destination {
        Ok(Destination { file, complete }) => {
            let mut output = tokio::fs::File::from_std(file);
            let saved = tokio::select! {
                biased;
                _ = cancel.cancelled() => Err(Error::Cancelled),
                result = async {
                    tokio::io::copy(&mut input, &mut output).await?;
                    output.flush().await
                } => result.map_err(|_| Error::Unavailable),
            };
            // Drain the pending filesystem operation and close before Java removes the URI.
            drop(output.into_std().await);
            let _ = complete.send(saved.is_ok());
            saved
        }
        Err(error) => Err(error),
    };
    if ACTIVE.release(id) {
        let _ = view.with_webview(move |webview| {
            webview.jni_handle().exec(move |env, activity, _| {
                if let Ok(request) = env.new_string(id.to_string()) {
                    let _ = env.call_method(
                        activity,
                        "dismissSaveDocument",
                        "(Ljava/lang/String;)V",
                        &[(&request).into()],
                    );
                    let _ = env.exception_clear();
                }
            });
        });
    }
    saved
}

#[jni_mangle("muxx.ummka.SaveDocument")]
pub fn native_waiting<'local>(
    mut env: EnvUnowned<'local>,
    _: JObject<'local>,
    request: JString<'local>,
) -> bool {
    env.with_env(|env| {
        Ok::<_, jni::errors::Error>(
            Uuid::try_parse(&request.try_to_string(env)?)
                .ok()
                .is_some_and(|id| ACTIVE.waiting() == Some(id)),
        )
    })
    .resolve::<ThrowRuntimeExAndDefault>()
}

#[jni_mangle("muxx.ummka.SaveDocument")]
pub fn native_result<'local>(
    mut env: EnvUnowned<'local>,
    _: JObject<'local>,
    request: JString<'local>,
    fd: i32,
) -> bool {
    let (complete, copied) = std::sync::mpsc::channel();
    // Only the provider worker supplies a descriptor and waits for completion.
    let result = if fd >= 0 {
        Ok(Destination {
            file: unsafe { File::from_raw_fd(fd) },
            complete,
        })
    } else if fd == -1 {
        Err(PresentationError::Cancelled)
    } else {
        Err(PresentationError::Unavailable)
    };
    let delivered = env
        .with_env(|env| {
            let id = Uuid::try_parse(&request.try_to_string(env)?).ok();
            Ok::<_, jni::errors::Error>(id.is_some_and(|id| ACTIVE.deliver(id, result)))
        })
        .resolve::<ThrowRuntimeExAndDefault>();
    delivered && fd >= 0 && copied.recv().unwrap_or(false)
}
