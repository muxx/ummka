use super::{Session, session};
use crate::sessions::AccountSessions;
use tauri::{Manager, Resource, ResourceId, Runtime, Webview};
use tokio::io::{AsyncRead, AsyncReadExt};
use tokio_util::sync::CancellationToken;

#[cfg(any(target_os = "macos", target_os = "linux", target_os = "android"))]
pub(crate) mod save;
pub(crate) mod video;

const MAX_TEXT: u64 = 512 * 1024;

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Error {
    Unavailable,
    RefreshPost(String),
    Video(video::VideoFailure),
    Disabled,
    Cancelled,
}

type Document = std::sync::Arc<crate::device_document::SelectedDocument>;
struct MediaAction {
    video: std::sync::OnceLock<video::Video>,
    operation: AttachmentOperation,
    selection: Option<(uuid::Uuid, Document)>,
}
pub(super) struct AttachmentOperation {
    pub(super) cancel: CancellationToken,
    opened: std::sync::OnceLock<i64>,
}
impl AttachmentOperation {
    pub(super) fn new(cancel: CancellationToken) -> Self {
        Self {
            cancel,
            opened: Default::default(),
        }
    }
}

#[derive(serde::Serialize)]
pub(crate) struct DraftPreview {
    id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) workspace: Option<ResourceId>,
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
                    video: Default::default(),
                    operation: AttachmentOperation::new(cancel),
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
    if *id != file || action.operation.cancel.is_cancelled() {
        return Err(Error::Unavailable);
    }
    Ok((source.clone(), action.operation.cancel.child_token()))
}
pub(super) fn operation_lifetime(
    owner: &Session,
    operation: ResourceId,
) -> Result<CancellationToken, Error> {
    let action = owner
        .open_resources()
        .map_err(|_| Error::Cancelled)?
        .get::<MediaAction>(operation)
        .map_err(|_| Error::Cancelled)?;
    Ok(action.operation.cancel.clone())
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
            video: Default::default(),
            operation: AttachmentOperation::new(cancel),
            selection: None,
        }))
}

#[tauri::command]
pub(crate) fn close_message_media<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    operation: ResourceId,
) -> Result<Option<video::VideoStatus>, Error> {
    let owner = session(&webview, rid).map_err(|_| Error::Unavailable)?;
    if let Ok(action) = owner
        .open_resources()
        .map_err(|_| Error::Cancelled)?
        .take::<MediaAction>(operation)
    {
        let status = action.video.get().map(video::Video::status);
        action.operation.cancel.cancel();
        return Ok(status);
    }
    Ok(None)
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
    let cancel = &action.operation.cancel;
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
        result = read_stored_document(&owner, &accounts, post_id, file_id, online, &action) => result,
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
    action: &MediaAction,
) -> Result<String, Error> {
    let cancel = &action.operation.cancel;
    let (request, access) = authorize_attachment(
        owner,
        accounts,
        post_id,
        &file_id,
        online,
        &action.operation,
        crate::history::AttachmentFormat::TextDocument,
    )
    .await?;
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
    if owner
        .with_history(accounts, move |history| history.attachment_access(&request))
        .await
        .map_err(|_| Error::Unavailable)?
        != access
    {
        return Err(Error::Unavailable);
    }
    Ok(content)
}

pub(super) async fn authorize_attachment(
    owner: &Session,
    accounts: &AccountSessions,
    post_id: Option<String>,
    file_id: &str,
    online: bool,
    operation: &AttachmentOperation,
    format: crate::history::AttachmentFormat,
) -> Result<
    (
        crate::history::AttachmentRequest,
        crate::history::DocumentAccess,
    ),
    Error,
> {
    use crate::history::{AttachmentRequest, DocumentAccess};
    let opened = &operation.opened;
    let cancel = &operation.cancel;
    let order = match opened.get() {
        Some(order) => *order,
        None => {
            let order = owner
                .with_history(accounts, |history| history.document_observation())
                .await
                .map_err(|_| Error::Unavailable)?;
            *opened.get_or_init(|| order)
        }
    };
    let mut request = AttachmentRequest {
        post: post_id,
        file: file_id.to_owned(),
        descriptor_channel: None,
        opened: order,
        format,
    };
    let check = |request: AttachmentRequest| {
        owner.with_history(accounts, move |history| history.attachment_access(&request))
    };
    let mut access = check(request.clone())
        .await
        .map_err(|_| Error::Unavailable)?;
    if matches!(access, DocumentAccess::NeedsDescriptor) && online {
        let info = owner
            .http
            .viewer_file(request.post.as_deref().unwrap_or_default(), file_id, cancel)
            .await
            .map_err(|e| match e {
                crate::rest::viewer_file::ViewerFileError::Cancelled => Error::Cancelled,
                _ => Error::Unavailable,
            })?;
        if !format.accepts(
            Some(&info.mime),
            info.extension.as_deref(),
            Some(&info.name),
        ) {
            return Err(Error::Unavailable);
        }
        request.descriptor_channel = Some(info.channel);
        access = check(request.clone())
            .await
            .map_err(|_| Error::Unavailable)?;
    }
    match access {
        DocumentAccess::Granted { .. } => Ok((request, access)),
        DocumentAccess::RefreshPost(channel) if online => Err(Error::RefreshPost(channel)),
        _ => Err(Error::Unavailable),
    }
}

#[cfg(test)]
mod tests;
