//! The local WebView can address files by their draft and native IDs.
use super::{
    self as files, AddResult, DraftAddress, DraftFile, DraftFilesError, EditAddress, UploadFailure,
    UploadPolicy, UploadState, account, prepare_files, publish_files, with_current_draft,
};
use crate::{
    device_document::{DocumentInfo, picker},
    history::{DraftMembership, StagePost},
    rest::file_upload::{FileUploadError, SourceError},
    rest::is_mattermost_id,
    sessions::AccountSessions,
};
use serde::{Deserialize, Serialize};
use tauri::{Manager, ResourceId, Runtime, Webview, WebviewWindow};
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Draft {
    channel_id: String,
    root_id: Option<String>,
    edit: Option<EditAddress>,
}

impl Draft {
    fn address(self) -> Result<DraftAddress, DraftFilesError> {
        match (self.root_id, self.edit) {
            (None, Some(edit)) => DraftAddress::for_edit(self.channel_id, edit),
            (Some(_), Some(_)) => Err(DraftFilesError::InvalidDraft),
            (root, None) => DraftAddress::new(self.channel_id, root),
        }
    }
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum Policy {
    Allowed { max_file_bytes: String },
    Denied,
    Unknown,
}

impl Policy {
    fn native(self) -> Result<UploadPolicy, DraftFilesError> {
        Ok(match self {
            Self::Allowed { max_file_bytes } => {
                let limit: i64 = max_file_bytes
                    .parse()
                    .map_err(|_| DraftFilesError::InvalidUploadPolicy)?;
                if limit < 0 || limit.to_string() != max_file_bytes {
                    return Err(DraftFilesError::InvalidUploadPolicy);
                }
                UploadPolicy::Allowed {
                    max_file_bytes: limit as u64,
                }
            }
            Self::Denied => UploadPolicy::Denied,
            Self::Unknown => UploadPolicy::Unknown,
        })
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Document {
    name: String,
    size: Option<String>,
    mime_type: Option<String>,
}

impl From<DocumentInfo> for Document {
    fn from(info: DocumentInfo) -> Self {
        Self {
            name: info.name,
            size: info.size.map(|size| size.to_string()),
            mime_type: info.mime_type,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
enum FailureKind {
    PermissionDenied,
    PolicyUnavailable,
    TooLarge,
    SourceUnavailable,
    Empty,
    Transport,
    Server,
    InvalidFile,
    InvalidReceipt,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Failure {
    kind: FailureKind,
    can_retry: bool,
    status: Option<u16>,
}

impl From<UploadFailure> for Failure {
    fn from(failure: UploadFailure) -> Self {
        let can_retry = failure.can_retry();
        let (kind, status) = match failure {
            UploadFailure::PermissionDenied(response) => (
                FailureKind::PermissionDenied,
                response.map(|error| error.status_code),
            ),
            UploadFailure::PolicyUnavailable => (FailureKind::PolicyUnavailable, None),
            UploadFailure::TooLarge(response) => (
                FailureKind::TooLarge,
                response.map(|error| error.status_code),
            ),
            UploadFailure::Upload(error) => match error {
                FileUploadError::Source(SourceError::Empty) => (FailureKind::Empty, None),
                FileUploadError::Source(SourceError::TooLarge) => (FailureKind::TooLarge, None),
                FileUploadError::Source(SourceError::Unreadable | SourceError::LengthChanged) => {
                    (FailureKind::SourceUnavailable, None)
                }
                FileUploadError::Transport(_) => (FailureKind::Transport, None),
                FileUploadError::Server(error) => (FailureKind::Server, Some(error.status_code)),
                FileUploadError::UnexpectedStatus(status) => (FailureKind::Server, Some(status)),
                FileUploadError::InvalidFile => (FailureKind::InvalidFile, None),
                FileUploadError::InvalidReceipt => (FailureKind::InvalidReceipt, None),
            },
        };
        Self {
            kind,
            can_retry,
            status,
        }
    }
}

#[derive(Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Transfer {
    Selected,
    Reading {
        bytes_read: String,
        length: Option<String>,
    },
    Processing {
        bytes_read: String,
    },
    Failed {
        failure: Failure,
    },
    Ready {
        id: String,
        name: String,
        size: String,
    },
}

#[derive(Serialize)]
pub(crate) struct FileSnapshot {
    id: Uuid,
    document: Document,
    upload: Transfer,
}

impl From<DraftFile> for FileSnapshot {
    fn from(file: DraftFile) -> Self {
        let upload = match file.upload {
            UploadState::Selected => Transfer::Selected,
            UploadState::Reading { bytes_read, length } => Transfer::Reading {
                bytes_read: bytes_read.to_string(),
                length: length.map(|length| length.to_string()),
            },
            UploadState::Processing { bytes_read } => Transfer::Processing {
                bytes_read: bytes_read.to_string(),
            },
            UploadState::Failed(failure) => Transfer::Failed {
                failure: failure.into(),
            },
            UploadState::Ready(file) => Transfer::Ready {
                id: file.id,
                name: file.name,
                size: file.size.to_string(),
            },
        };
        Self {
            id: file.id,
            document: file.document.into(),
            upload,
        }
    }
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum Selection {
    Added { file: FileSnapshot },
    Full,
    Unavailable,
    Empty { document: Document },
    TooLarge { document: Document },
    LimitReached { document: Document },
}

impl From<AddResult> for Selection {
    fn from(result: AddResult) -> Self {
        match result {
            AddResult::Added(file) => Self::Added { file: file.into() },
            AddResult::Full => Self::Full,
            AddResult::Unavailable => Self::Unavailable,
            AddResult::Empty(info) => Self::Empty {
                document: info.into(),
            },
            AddResult::TooLarge(info) => Self::TooLarge {
                document: info.into(),
            },
            AddResult::LimitReached(info) => Self::LimitReached {
                document: info.into(),
            },
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(untagged)]
pub(crate) enum SelectionError {
    Workspace(DraftFilesError),
    Picker(picker::PresentationError),
}

impl From<DraftFilesError> for SelectionError {
    fn from(error: DraftFilesError) -> Self {
        Self::Workspace(error)
    }
}

#[derive(Serialize)]
struct Denial {
    revision: Uuid,
    status: u16,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Snapshot {
    available_slots: usize,
    files: Vec<FileSnapshot>,
    channel_denial: Option<Denial>,
    #[serde(skip_serializing_if = "Option::is_none")]
    retained_file_ids: Option<Vec<String>>,
}

#[tauri::command]
pub(crate) fn open_draft_file_workspace<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
) -> Result<ResourceId, DraftFilesError> {
    files::open(&webview, rid)
}

#[tauri::command]
pub(crate) fn open_post_edit_files<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    workspace: ResourceId,
    channel_id: String,
    post_id: String,
    retained_file_ids: Vec<String>,
) -> Result<Uuid, DraftFilesError> {
    files::open_edit(
        account(&webview, rid)?.as_ref(),
        workspace,
        channel_id,
        post_id,
        retained_file_ids,
    )
}

#[tauri::command]
pub(crate) fn close_post_edit_files<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    workspace: ResourceId,
    draft: Draft,
) -> Result<(), DraftFilesError> {
    files::close_edit(
        account(&webview, rid)?.as_ref(),
        workspace,
        &draft.address()?,
    )
}

#[tauri::command]
pub(crate) async fn choose_draft_files<R: Runtime>(
    window: WebviewWindow<R>,
    rid: ResourceId,
    workspace: ResourceId,
    draft: Draft,
    policy: Policy,
    drop_token: Option<Uuid>,
    media: Option<picker::Media>,
) -> Result<Vec<Selection>, SelectionError> {
    if media.is_some() && drop_token.is_some() {
        return Err(SelectionError::Picker(
            picker::PresentationError::Unavailable,
        ));
    }
    let dropped = match drop_token {
        None => None,
        #[cfg(target_os = "macos")]
        Some(token) if window.label() == "main" => Some(
            window
                .state::<picker::file_drop::FileDrop>()
                .documents(token)
                .map_err(SelectionError::Picker)?,
        ),
        Some(_) => {
            return Err(SelectionError::Picker(
                picker::PresentationError::Unavailable,
            ));
        }
    };
    select_files(
        &window,
        rid,
        workspace,
        draft,
        policy,
        async |lifetime, max_size, slots| {
            if media.is_some() && slots == 0 {
                return Ok(vec![Err(AddResult::Full)]);
            }
            let documents = match dropped {
                Some(documents) => documents,
                None => picker::pick_for_draft_files(&window, lifetime, media, slots)
                    .await
                    .map_err(SelectionError::Picker)?,
            };
            Ok(prepare_files(
                lifetime,
                max_size,
                documents
                    .into_iter()
                    .map(picker::PickedDocument::into_source),
            )
            .await?)
        },
    )
    .await
}

#[cfg(target_os = "macos")]
#[tauri::command]
pub(crate) async fn paste_draft_image<R: Runtime>(
    window: WebviewWindow<R>,
    request: tauri::ipc::Request<'_>,
) -> Result<Vec<Selection>, SelectionError> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct Paste {
        rid: ResourceId,
        workspace: ResourceId,
        draft: Draft,
        policy: Policy,
        name: String,
        mime_type: String,
    }
    let invalid = || SelectionError::Workspace(DraftFilesError::SourceUnavailable);
    let meta = request
        .headers()
        .get("x-ummka-image")
        .ok_or_else(invalid)?
        .as_bytes();
    let paste: Paste =
        serde_json::from_slice(&percent_encoding::percent_decode(meta).collect::<Vec<_>>())
            .map_err(|_| invalid())?;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(invalid());
    };
    if !crate::rest::file_upload::file_name(&paste.name)
        || !paste.mime_type.strip_prefix("image/").is_some_and(|s| {
            !s.is_empty()
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"+.-".contains(&b))
        })
    {
        return Err(invalid());
    }
    let info = DocumentInfo {
        name: paste.name,
        size: Some(bytes.len() as u64),
        mime_type: Some(paste.mime_type),
    };
    select_files(
        &window,
        paste.rid,
        paste.workspace,
        paste.draft,
        paste.policy,
        async |lifetime, max_size, slots| {
            if bytes.len() as u64 > max_size {
                return Ok(vec![Err(AddResult::TooLarge(info))]);
            }
            if bytes.is_empty() {
                return Ok(vec![Err(AddResult::Empty(info))]);
            }
            if slots == 0 {
                return Ok(vec![Err(AddResult::LimitReached(info))]);
            }
            let source =
                crate::device_document::SelectedDocument::from_pasted_image(info, bytes.to_vec());
            Ok(prepare_files(lifetime, max_size, [source]).await?)
        },
    )
    .await
}

async fn select_files<R: Runtime>(
    window: &WebviewWindow<R>,
    rid: ResourceId,
    workspace: ResourceId,
    draft: Draft,
    policy: Policy,
    prepare: impl AsyncFnOnce(
        &tokio_util::sync::CancellationToken,
        u64,
        usize,
    ) -> Result<Vec<super::PreparedFile>, SelectionError>,
) -> Result<Vec<Selection>, SelectionError> {
    let webview = window.as_ref();
    let account = account(webview, rid)?;
    let draft = draft.address()?;
    let sessions = webview.state::<AccountSessions>();
    let max_file_bytes = match policy.native()? {
        UploadPolicy::Allowed { max_file_bytes } => max_file_bytes,
        UploadPolicy::Denied => return Err(DraftFilesError::PermissionDenied.into()),
        UploadPolicy::Unknown => return Err(DraftFilesError::PolicyUnavailable.into()),
    };
    let (lifetime, before, slots) = with_current_draft(
        &account,
        &sessions,
        workspace,
        draft.clone(),
        |owner, state, draft, membership, slots| {
            if membership == DraftMembership::Departed {
                return Err(DraftFilesError::Cancelled);
            }
            if state.channel_denials.contains_key(&draft.channel_id) {
                return Err(DraftFilesError::PermissionDenied);
            }
            Ok((owner.file_lifetime(state, draft)?, membership, slots))
        },
    )
    .await?;
    let prepared = prepare(&lifetime, max_file_bytes, slots).await?;
    let owner_lifetime = lifetime.clone();
    let result = with_current_draft(
        &account,
        &sessions,
        workspace,
        draft,
        move |_, state, draft, membership, slots| match membership {
            DraftMembership::Active(revision)
                if before == DraftMembership::Active(revision.clone()) =>
            {
                publish_files(state, draft, &owner_lifetime, revision, slots, prepared)
            }
            _ => Err(DraftFilesError::Cancelled),
        },
    )
    .await;
    if lifetime.is_cancelled() {
        return Err(DraftFilesError::Cancelled.into());
    }
    Ok(result?.into_iter().map(Selection::from).collect())
}

#[tauri::command]
pub(crate) async fn read_draft_files<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    workspace: ResourceId,
    draft: Draft,
) -> Result<Snapshot, DraftFilesError> {
    let account = account(&webview, rid)?;
    let draft = draft.address()?;
    with_current_draft(
        &account,
        &webview.state::<AccountSessions>(),
        workspace,
        draft,
        |_, state, draft, _, slots| {
            Ok(Snapshot {
                available_slots: slots,
                files: state
                    .files(draft)
                    .into_iter()
                    .map(FileSnapshot::from)
                    .collect(),
                channel_denial: state
                    .channel_denials
                    .get(&draft.channel_id)
                    .map(|denial| Denial {
                        revision: denial.revision,
                        status: denial.response.status_code,
                    }),
                retained_file_ids: state.edit(draft)?.map(|edit| edit.retained.clone()),
            })
        },
    )
    .await
}

#[tauri::command]
pub(crate) async fn start_draft_file_upload<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    workspace: ResourceId,
    draft: Draft,
    file: Uuid,
    policy: Policy,
) -> Result<FileSnapshot, DraftFilesError> {
    files::start_upload(
        &webview,
        rid,
        workspace,
        draft.address()?,
        file,
        policy.native()?,
    )
    .await
    .map(FileSnapshot::from)
}

#[tauri::command]
pub(crate) async fn remove_draft_file<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    workspace: ResourceId,
    draft: Draft,
    file: String,
) -> Result<(), DraftFilesError> {
    let draft = draft.address()?;
    if draft.edit.is_some() && is_mattermost_id(&file) {
        return files::remove_retained(account(&webview, rid)?.as_ref(), workspace, &draft, &file);
    }
    let id = Uuid::parse_str(&file).map_err(|_| DraftFilesError::UnknownFile)?;
    files::remove(&webview, rid, workspace, &draft, id)
}

#[tauri::command]
pub(crate) async fn confirm_draft_file_upload_policy<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    workspace: ResourceId,
    draft: Draft,
    observed_denial: Uuid,
    policy: Policy,
) -> Result<bool, DraftFilesError> {
    files::confirm_channel_upload(
        &webview,
        rid,
        workspace,
        &draft.address()?,
        observed_denial,
        policy.native()?,
    )
}

#[tauri::command]
pub(crate) async fn stage_draft_post_with_files<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    workspace: ResourceId,
    draft: Draft,
    expected_revision: Option<String>,
    selected: Vec<Uuid>,
) -> Result<StagePost, DraftFilesError> {
    files::stage_post(
        &webview,
        rid,
        workspace,
        draft.address()?,
        expected_revision,
        selected,
    )
    .await
}

#[tauri::command]
pub(crate) async fn close_draft_file_workspace<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    workspace: ResourceId,
) -> Result<(), DraftFilesError> {
    files::close(&webview, rid, workspace)
}
