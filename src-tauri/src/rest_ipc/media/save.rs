use super::{Error, MediaAction, selected_source};
#[cfg(any(target_os = "macos", target_os = "android"))]
use crate::rest_ipc::image_resource;
use crate::rest_ipc::session;
use serde::Deserialize;
#[cfg(any(target_os = "macos", target_os = "android"))]
use std::io::Cursor;
#[cfg(target_os = "android")]
use tauri::Manager;
use tauri::{ResourceId, Runtime, Webview};
use tokio::io::AsyncRead;
use tokio_util::sync::CancellationToken;

#[cfg(target_os = "android")]
mod android;

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum Source {
    Selected {
        workspace: ResourceId,
        file: uuid::Uuid,
    },
    #[cfg(any(target_os = "macos", target_os = "android"))]
    Image { path: String },
    #[cfg(target_os = "android")]
    Attachment {
        file_id: String,
        post_id: Option<String>,
    },
}

type Reader = Box<dyn AsyncRead + Send + Unpin>;

#[tauri::command]
pub(crate) async fn save_message_media<R: Runtime>(
    webview: Webview<R>,
    rid: u32,
    operation: ResourceId,
    source: Source,
) -> Result<(), Error> {
    if webview.label() != "main" {
        return Err(Error::Unavailable);
    }
    let owner = session(&webview, rid).map_err(|_| Error::Unavailable)?;
    let action = owner
        .open_resources()
        .map_err(|_| Error::Cancelled)?
        .get::<MediaAction>(operation)
        .map_err(|_| Error::Cancelled)?;
    let cancel = &action.operation.cancel;
    #[cfg(target_os = "android")]
    if !owner
        .http
        .mobile_file_download_allowed(cancel)
        .await
        .map_err(|_| Error::Unavailable)?
    {
        return Err(Error::Disabled);
    }
    let (reader, name, mime, lifetime): (Reader, String, String, CancellationToken) = match source {
        Source::Selected { workspace, file } => {
            let (doc, grant) =
                selected_source(&owner, workspace, file).map_err(|_| Error::Unavailable)?;
            let info = doc.info();
            let input = doc.open().await.map_err(|_| Error::Unavailable)?;
            (
                Box::new(input),
                info.name.clone(),
                info.mime_type
                    .clone()
                    .unwrap_or_else(|| "application/octet-stream".into()),
                grant,
            )
        }
        #[cfg(any(target_os = "macos", target_os = "android"))]
        Source::Image { path } => {
            let (bytes, format, lifetime) = tokio::select! { biased; _ = cancel.cancelled() => return Err(Error::Cancelled), result = image_resource::original_for_save(&webview, &owner, &path) => result.ok_or(Error::Unavailable)? };
            let (extension, mime) = match format {
                1 => ("png", "image/png"),
                2 => ("jpg", "image/jpeg"),
                3 => ("gif", "image/gif"),
                4 => ("webp", "image/webp"),
                5 => ("avif", "image/avif"),
                _ => return Err(Error::Unavailable),
            };
            (
                Box::new(Cursor::new(bytes)),
                format!("image.{extension}"),
                mime.into(),
                lifetime,
            )
        }
        #[cfg(target_os = "android")]
        Source::Attachment { file_id, post_id } => {
            let info = owner
                .http
                .viewer_file(post_id.as_deref().unwrap_or_default(), &file_id, cancel)
                .await
                .map_err(|_| Error::Unavailable)?;
            let cache = owner
                .http
                .original_cache(&webview.state::<crate::sessions::AccountSessions>())
                .await
                .map_err(|_| Error::Unavailable)?;
            let original = cache
                .obtain(&file_id, cancel)
                .await
                .map_err(|_| Error::Unavailable)?;
            (
                Box::new(tokio::fs::File::from_std(original)),
                info.name,
                info.mime,
                cancel.clone(),
            )
        }
    };
    let saving = cancel.child_token();
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    let save = {
        let _ = mime;
        crate::rest_ipc::file_export::save_media(
            webview.window(),
            reader,
            name,
            &saving,
            &owner.http,
        )
    };
    #[cfg(target_os = "android")]
    let save = android::save(&webview, reader, name, mime, &saving);
    tokio::pin!(save);
    tokio::select! {
        biased;
        () = lifetime.cancelled() => {saving.cancel(); save.await}
        result = &mut save => result,
    }
}
