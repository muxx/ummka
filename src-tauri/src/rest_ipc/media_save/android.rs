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

static ACTIVE: Presentations<File> = Presentations::new();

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
    let outcome = async {
        show.map_err(|_| Error::Unavailable)?;
        let file = result
            .await
            .map_err(|_| Error::Unavailable)?
            .map_err(|err| {
                if err == PresentationError::Cancelled {
                    Error::Cancelled
                } else {
                    Error::Unavailable
                }
            })?;
        let mut output = tokio::fs::File::from_std(file);
        tokio::io::copy(&mut input, &mut output)
            .await
            .map_err(|_| Error::Unavailable)?;
        output.flush().await.map_err(|_| Error::Unavailable)
    };
    let saved = tokio::select! {
        biased;
        _ = cancel.cancelled() => Err(Error::Cancelled),
        result = outcome => result,
    };
    ACTIVE.release(id);
    if cancel.is_cancelled() {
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
            })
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
) {
    // detachFd transfers the descriptor even when the owner has since gone away.
    let result = if fd >= 0 {
        Ok(unsafe { File::from_raw_fd(fd) })
    } else if fd == -1 {
        Err(PresentationError::Cancelled)
    } else {
        Err(PresentationError::Unavailable)
    };
    env.with_env(|env| {
        if let Ok(id) = Uuid::try_parse(&request.try_to_string(env)?) {
            ACTIVE.deliver(id, result);
        }
        Ok::<_, jni::errors::Error>(())
    })
    .resolve::<ThrowRuntimeExAndDefault>();
}
