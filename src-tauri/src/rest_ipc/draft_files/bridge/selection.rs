use super::{Document, Draft, FileSnapshot, Policy};
use crate::{
    device_document::picker,
    history::DraftMembership,
    rest_ipc::draft_files::{
        AddResult, DraftFilesError, PasteReceiver, PreparedFile, UploadPolicy, account,
        prepare_files, publish_files, with_current_draft,
    },
    sessions::AccountSessions,
};
use serde::Serialize;
use tauri::{Manager, ResourceId, Runtime, WebviewWindow};
use uuid::Uuid;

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
        #[cfg(any(target_os = "macos", target_os = "linux"))]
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
        None,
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

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[tauri::command]
pub(crate) async fn paste_draft_image<R: Runtime>(
    window: WebviewWindow<R>,
    request: tauri::ipc::Request<'_>,
) -> Result<Vec<Selection>, SelectionError> {
    use crate::device_document::DocumentInfo;
    use serde::Deserialize;

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct Paste {
        rid: ResourceId,
        workspace: ResourceId,
        draft: Draft,
        policy: Policy,
        receiver: Option<PasteReceiver>,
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
        paste.receiver,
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
    receiver: Option<PasteReceiver>,
    prepare: impl AsyncFnOnce(
        &tokio_util::sync::CancellationToken,
        u64,
        usize,
    ) -> Result<Vec<PreparedFile>, SelectionError>,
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
        None,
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
        receiver,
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
