use super::{image_resource, session};
use serde::Deserialize;
use std::io::Cursor;
use tauri::Manager;
use tauri::{Resource, ResourceId, Runtime, Webview};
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
    Image {
        path: String,
    },
    #[cfg(target_os = "android")]
    Attachment {
        file_id: String,
        post_id: Option<String>,
    },
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Error {
    Unavailable,
    #[cfg(target_os = "android")]
    Disabled,
    Cancelled,
}

type Reader = Box<dyn AsyncRead + Send + Unpin>;

type Document = std::sync::Arc<crate::device_document::SelectedDocument>;
struct MediaAction {
    cancel: CancellationToken,
    selection: Option<(uuid::Uuid, Document)>,
}

#[derive(serde::Serialize)]
pub(crate) struct DraftPreview {
    id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    workspace: Option<ResourceId>,
}

#[tauri::command]
pub(crate) fn open_draft_preview<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    workspace: ResourceId,
    file: uuid::Uuid,
) -> Result<DraftPreview, Error> {
    let owner = session(&webview, rid).map_err(|_| Error::Unavailable)?;
    match super::draft_files::preview_selection(&owner, workspace, file)
        .map_err(|_| Error::Unavailable)?
    {
        super::draft_files::PreviewSelection::Uploaded(id) => Ok(DraftPreview {
            id,
            workspace: None,
        }),
        super::draft_files::PreviewSelection::Local(doc, cancel) => {
            let resource = owner
                .open_resources()
                .map_err(|_| Error::Cancelled)?
                .add(MediaAction {
                    cancel,
                    selection: Some((file, doc)),
                });
            Ok(DraftPreview {
                id: file.to_string(),
                workspace: Some(resource),
            })
        }
    }
}

pub(super) fn selected_source(
    owner: &super::Session,
    handle: ResourceId,
    file: uuid::Uuid,
) -> Result<(Document, CancellationToken), Error> {
    let action = owner
        .open_resources()
        .map_err(|_| Error::Cancelled)?
        .get::<MediaAction>(handle)
        .map_err(|_| Error::Unavailable)?;
    let (id, source) = action.selection.as_ref().ok_or(Error::Unavailable)?;
    if *id != file || action.cancel.is_cancelled() {
        return Err(Error::Unavailable);
    }
    Ok((source.clone(), action.cancel.child_token()))
}
impl Resource for MediaAction {}

#[tauri::command]
pub(crate) fn prepare_message_media<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
) -> Result<ResourceId, Error> {
    let owner = session(&webview, rid).map_err(|_| Error::Unavailable)?;
    let cancel = owner.lifetime.child_token();
    Ok(owner
        .open_resources()
        .map_err(|_| Error::Cancelled)?
        .add(MediaAction {
            cancel,
            selection: None,
        }))
}

#[tauri::command]
pub(crate) fn close_message_media<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    operation: ResourceId,
) -> Result<(), Error> {
    let owner = session(&webview, rid).map_err(|_| Error::Unavailable)?;
    if let Ok(action) = owner
        .open_resources()
        .map_err(|_| Error::Cancelled)?
        .take::<MediaAction>(operation)
    {
        action.cancel.cancel();
    }
    Ok(())
}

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
    let cancel = &action.cancel;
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
    #[cfg(target_os = "macos")]
    let save = {
        let _ = mime;
        super::file_export::save_media(webview.window(), reader, name, &saving, &owner.http)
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

#[tauri::command]
pub(crate) async fn read_message_document<R: Runtime>(
    webview: Webview<R>,
    rid: u32,
    operation: ResourceId,
    post_id: Option<String>,
    file_id: String,
    online: bool,
    workspace: Option<ResourceId>,
) -> Result<String, Error> {
    use crate::sessions::AccountSessions;
    use tokio::io::AsyncReadExt;
    const MAX_TEXT: u64 = 512 * 1024;
    if webview.label() != "main" {
        return Err(Error::Unavailable);
    }
    let owner = session(&webview, rid).map_err(|_| Error::Unavailable)?;
    let action = owner
        .open_resources()
        .map_err(|_| Error::Cancelled)?
        .get::<MediaAction>(operation)
        .map_err(|_| Error::Cancelled)?;
    let cancel = &action.cancel;
    if let Some(workspace) = workspace {
        let id = uuid::Uuid::parse_str(&file_id).map_err(|_| Error::Unavailable)?;
        let (source, grant) =
            selected_source(&owner, workspace, id).map_err(|_| Error::Unavailable)?;
        let info = source.info();
        if !crate::history::text_document(info.mime_type.as_deref(), None, Some(&info.name)) {
            return Err(Error::Unavailable);
        }
        let read = async {
            let mut text = String::new();
            source
                .open()
                .await
                .map_err(|_| Error::Unavailable)?
                .take(MAX_TEXT + 1)
                .read_to_string(&mut text)
                .await
                .map_err(|_| Error::Unavailable)?;
            if text.len() as u64 > MAX_TEXT || text.contains('\0') {
                return Err(Error::Unavailable);
            }
            Ok(text)
        };
        return tokio::select! { biased; _ = cancel.cancelled() => Err(Error::Cancelled), _ = grant.cancelled() => Err(Error::Cancelled), result = read => result };
    }
    let accounts = webview.state::<AccountSessions>();
    let authorize = || {
        let post = post_id.clone();
        let file = file_id.clone();
        owner.with_history(&accounts, move |history| {
            let Some(post) = post else {
                return Ok(None);
            };
            let Some(visible) = history.read_post(&post)? else {
                return Ok(None);
            };
            if history
                .card_image_visibility(&visible.channel_id, &post)?
                .departed
            {
                return Ok(Some(false));
            }
            Ok(visible.text_attachment(&file))
        })
    };
    // A file opened from a panel or draft may have no local post. Its signed
    // descriptor authorizes this read while the channel visibility stays current.
    let channel_access = |channel: String| {
        let post = post_id.clone().unwrap_or_default();
        owner.with_history(&accounts, move |history| {
            let state = history.card_image_visibility(&channel, &post)?;
            Ok((!state.departed).then_some((state.membership_revision, state.deletion_revision)))
        })
    };
    let confirmed = match authorize().await.map_err(|_| Error::Unavailable)? {
        Some(true) => None,
        Some(false) => return Err(Error::Unavailable),
        None if online => {
            let info = owner
                .http
                .viewer_file(post_id.as_deref().unwrap_or_default(), &file_id, cancel)
                .await
                .map_err(|e| match e {
                    crate::rest::viewer_file::ViewerFileError::Cancelled => Error::Cancelled,
                    _ => Error::Unavailable,
                })?;
            if !crate::history::text_document(
                Some(&info.mime),
                info.extension.as_deref(),
                Some(&info.name),
            ) {
                return Err(Error::Unavailable);
            }
            let proof = channel_access(info.channel.clone())
                .await
                .map_err(|_| Error::Unavailable)?
                .ok_or(Error::Unavailable)?;
            Some((info.channel, proof))
        }
        None => return Err(Error::Unavailable),
    };
    let cache = owner
        .http
        .original_cache(&accounts)
        .await
        .map_err(|_| Error::Unavailable)?;
    let file = if online {
        cache
            .obtain_text_preview(&file_id, cancel, MAX_TEXT)
            .await
            .map_err(|_| Error::Unavailable)?
    } else {
        cache
            .open(&file_id)
            .await
            .map_err(|_| Error::Unavailable)?
            .ok_or(Error::Unavailable)?
    };
    let mut content = String::new();
    tokio::fs::File::from_std(file)
        .take(MAX_TEXT + 1)
        .read_to_string(&mut content)
        .await
        .map_err(|_| Error::Unavailable)?;
    if cancel.is_cancelled() {
        return Err(Error::Cancelled);
    }
    if content.len() as u64 > MAX_TEXT || content.contains('\0') {
        return Err(Error::Unavailable);
    }
    let still_visible = match authorize().await.map_err(|_| Error::Unavailable)? {
        Some(allowed) => allowed,
        None => match confirmed {
            Some((channel, proof)) => {
                channel_access(channel)
                    .await
                    .map_err(|_| Error::Unavailable)?
                    == Some(proof)
            }
            None => false,
        },
    };
    if !still_visible {
        return Err(Error::Unavailable);
    }
    Ok(content)
}
