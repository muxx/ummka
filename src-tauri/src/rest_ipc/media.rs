use super::{Session, session};
use crate::sessions::AccountSessions;
use tauri::{Manager, Resource, ResourceId, Runtime, Webview};
use tokio::io::{AsyncRead, AsyncReadExt};
use tokio_util::sync::CancellationToken;

#[cfg(any(target_os = "macos", target_os = "android"))]
pub(crate) mod save;

const MAX_TEXT: u64 = 512 * 1024;

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Error {
    Unavailable,
    #[cfg(target_os = "android")]
    Disabled,
    Cancelled,
}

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
    owner: &Session,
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
pub(crate) async fn read_message_document<R: Runtime>(
    webview: Webview<R>,
    rid: u32,
    operation: ResourceId,
    post_id: Option<String>,
    file_id: String,
    online: bool,
    workspace: Option<ResourceId>,
) -> Result<String, Error> {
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
            let input = source.open().await.map_err(|_| Error::Unavailable)?;
            read_text(input).await
        };
        return tokio::select! { biased; _ = cancel.cancelled() => Err(Error::Cancelled), _ = grant.cancelled() => Err(Error::Cancelled), result = read => result };
    }
    let accounts = webview.state::<AccountSessions>();
    tokio::select! {
        biased;
        () = cancel.cancelled() => Err(Error::Cancelled),
        result = read_stored_document(&owner, &accounts, post_id, file_id, online, cancel) => result,
    }
}

async fn read_text(input: impl AsyncRead + Unpin) -> Result<String, Error> {
    let mut text = String::new();
    input
        .take(MAX_TEXT + 1)
        .read_to_string(&mut text)
        .await
        .map_err(|_| Error::Unavailable)?;
    if text.len() as u64 > MAX_TEXT || text.contains('\0') {
        return Err(Error::Unavailable);
    }
    Ok(text)
}

async fn read_stored_document(
    owner: &Session,
    accounts: &AccountSessions,
    post_id: Option<String>,
    file_id: String,
    online: bool,
    cancel: &CancellationToken,
) -> Result<String, Error> {
    let authorize = || {
        let post = post_id.clone();
        let file = file_id.clone();
        owner.with_history(accounts, move |history| {
            let Some(post) = post else {
                return Ok(None);
            };
            let Some(visible) = history.read_post(&post)? else {
                return Ok(None);
            };
            if history
                .document_access_revision(&visible.channel_id, &post, None)?
                .is_none()
            {
                return Ok(Some(false));
            }
            Ok(visible.text_attachment(&file))
        })
    };
    // A file opened from a panel or draft may have no local post. Its signed
    // descriptor authorizes this read while the channel visibility stays current.
    let channel_access = |channel: String, root: Option<String>| {
        let post = post_id.clone().unwrap_or_default();
        owner.with_history(accounts, move |history| {
            history.document_access_revision(&channel, &post, root.as_deref())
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
            let root = match post_id.as_deref() {
                Some(post) => owner
                    .http
                    .attachment_post_root(&info.channel, post, &file_id)
                    .await
                    .map_err(|_| Error::Unavailable)?,
                None => None,
            };
            let proof = channel_access(info.channel.clone(), root.clone())
                .await
                .map_err(|_| Error::Unavailable)?
                .ok_or(Error::Unavailable)?;
            Some((info.channel, root, proof))
        }
        None => return Err(Error::Unavailable),
    };
    let cache = owner
        .http
        .original_cache(accounts)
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
    let content = read_text(tokio::fs::File::from_std(file)).await?;
    let local = authorize().await.map_err(|_| Error::Unavailable)?;
    if local == Some(false) {
        return Err(Error::Unavailable);
    }
    let visible = match confirmed {
        Some((channel, root, proof)) => {
            channel_access(channel, root)
                .await
                .map_err(|_| Error::Unavailable)?
                == Some(proof)
        }
        None => local == Some(true),
    };
    if !visible {
        return Err(Error::Unavailable);
    }
    Ok(content)
}

#[cfg(test)]
mod tests;
