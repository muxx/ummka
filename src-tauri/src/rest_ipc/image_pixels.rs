use super::{exchange::ExchangeError, session};
use crate::{
    app_error::PublicError,
    history::HistoryError,
    pdf::{self, PdfError},
    rest::{
        TransportError,
        file_transfer::{FileRepresentation, FileTransferError},
        is_mattermost_id,
        original_cache::OriginalError,
    },
    sessions::AccountSessions,
};
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{Manager, Resource, ResourceId, Runtime, Webview};
use tokio_util::sync::CancellationToken;

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Variant {
    Thumbnail,
    Preview,
}
impl From<Variant> for FileRepresentation {
    fn from(value: Variant) -> Self {
        match value {
            Variant::Thumbnail => Self::Thumbnail,
            Variant::Preview => Self::Preview,
        }
    }
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Access {
    Cache,
    Obtain,
}

#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum ImageError {
    Closed,
    #[cfg(any(target_os = "linux", target_os = "macos", target_os = "android"))]
    Cancelled,
    #[cfg(any(target_os = "linux", target_os = "macos", target_os = "android"))]
    Superseded,
    #[cfg(any(target_os = "linux", target_os = "macos", target_os = "android"))]
    Unavailable,
    Invalid,
    Bounds,
    Storage,
    Unsupported,
    Busy,
    Transport {
        cause: TransportError,
    },
    Server {
        error: PublicError,
        history_limited: bool,
    },
    UnexpectedStatus {
        status: u16,
    },
}
impl From<ExchangeError> for ImageError {
    fn from(value: ExchangeError) -> Self {
        match value {
            ExchangeError::Transport(TransportError::HistoryStorageUnavailable) => Self::Storage,
            _ => Self::Closed,
        }
    }
}
impl From<OriginalError> for ImageError {
    fn from(value: OriginalError) -> Self {
        match value {
            OriginalError::Busy => Self::Busy,
            OriginalError::Cancelled | OriginalError::History(HistoryError::StaleOwner) => {
                Self::Closed
            }
            OriginalError::Transport(cause)
            | OriginalError::Transfer(FileTransferError::Transport(cause)) => match cause {
                TransportError::HistoryStorageUnavailable => Self::Storage,
                TransportError::OperationInterrupted | TransportError::SessionUnavailable => {
                    Self::Closed
                }
                cause => Self::Transport { cause },
            },
            OriginalError::Transfer(FileTransferError::Server {
                error,
                history_limited,
            }) => Self::Server {
                error,
                history_limited,
            },
            OriginalError::Transfer(FileTransferError::UnexpectedStatus(status)) => {
                Self::UnexpectedStatus { status }
            }
            OriginalError::History(_)
            | OriginalError::Storage(_)
            | OriginalError::Transfer(FileTransferError::Destination(_)) => Self::Storage,
            // The image cache never uses the mobile original-export policy.
            OriginalError::Policy(_) | OriginalError::DownloadDisabled => Self::Invalid,
        }
    }
}
impl From<PdfError> for ImageError {
    fn from(value: PdfError) -> Self {
        match value {
            PdfError::RasterBounds | PdfError::Size => Self::Bounds,
            PdfError::Closed => Self::Closed,
            PdfError::Storage => Self::Storage,
            PdfError::Unsupported => Self::Unsupported,
            _ => Self::Invalid,
        }
    }
}

pub(super) struct ImageOperation {
    pub(super) cancel: CancellationToken,
    started: AtomicBool,
}

impl ImageOperation {
    pub(super) fn new(owner: &CancellationToken) -> Self {
        Self {
            cancel: owner.child_token(),
            started: AtomicBool::new(false),
        }
    }

    pub(super) fn start(&self) -> Result<(), ImageError> {
        if self.started.swap(true, Ordering::AcqRel) {
            return Err(ImageError::Closed);
        }
        Ok(())
    }
}

impl Resource for ImageOperation {}

#[tauri::command]
pub(crate) fn prepare_attachment_image<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
) -> Result<ResourceId, ImageError> {
    let owner = session(&webview, rid)?;
    if owner.http.account().is_none() {
        return Err(ImageError::Closed);
    }
    Ok(owner
        .open_resources()?
        .add(ImageOperation::new(&owner.lifetime)))
}

#[tauri::command]
pub(crate) fn cancel_attachment_image<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    operation: ResourceId,
) -> Result<(), ImageError> {
    let owner = session(&webview, rid)?;
    if let Ok(request) = owner.open_resources()?.take::<ImageOperation>(operation) {
        request.cancel.cancel();
    }
    Ok(())
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ImageRequest {
    pub(super) file_id: String,
    variant: Variant,
    access: Access,
    pub(super) max_width: i32,
    pub(super) max_height: i32,
}

impl ImageRequest {
    pub(super) async fn open(
        &self,
        http: &crate::rest::RestConnection,
        cache: &crate::rest::original_cache::OriginalCache<'_>,
        cancel: &CancellationToken,
    ) -> Result<
        Option<(
            (FileRepresentation, std::fs::File),
            crate::sessions::file_observations::FileRead,
        )>,
        ImageError,
    > {
        let variant = self.variant.into();
        match self.access {
            Access::Cache => {
                let read = http
                    .begin_file_read(&self.file_id, cancel)
                    .await
                    .map_err(|cause| ImageError::Transport { cause })?;
                Ok(cache
                    .open_display_representation(&self.file_id, variant)
                    .await?
                    .map(|file| (file, read)))
            }
            Access::Obtain => {
                let (file, read) = cache
                    .obtain_image_read(&self.file_id, variant, cancel)
                    .await?;
                Ok(Some(((variant, file), read)))
            }
        }
    }
}

#[tauri::command]
pub(crate) async fn read_attachment_image<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    operation: ResourceId,
    request: ImageRequest,
    sessions: tauri::State<'_, AccountSessions>,
) -> Result<tauri::ipc::Response, ImageError> {
    let owner = session(&webview, rid)?;
    let pending = owner
        .open_resources()?
        .get::<ImageOperation>(operation)
        .map_err(|_| ImageError::Closed)?;
    pending.start()?;
    let result = while_active(&pending.cancel, async {
        let frame = representation(
            webview.app_handle(),
            &owner,
            &sessions,
            &request,
            &pending.cancel,
        )
        .await?;
        frame.read.confirm().await?;
        Ok(frame.bytes)
    })
    .await
    .map(tauri::ipc::Response::new);
    let mut resources = owner.open_resources()?;
    resources
        .take::<ImageOperation>(operation)
        .map_err(|_| ImageError::Closed)?;
    result
}

async fn while_active<T>(
    cancel: &CancellationToken,
    work: impl Future<Output = Result<T, ImageError>>,
) -> Result<T, ImageError> {
    tokio::select! {
        biased;
        _ = cancel.cancelled() => Err(ImageError::Closed),
        result = work => result,
    }
}

pub(super) struct AttachmentPixels<'a> {
    pub(super) bytes: Vec<u8>,
    pub(super) read: crate::rest::original_cache::DisplayRead<'a>,
    pub(super) delivery: Option<crate::sessions::image_delivery::ImageDelivery>,
}

pub(super) async fn representation<'a, R: Runtime>(
    #[allow(unused_variables)] app: &tauri::AppHandle<R>,
    owner: &'a super::exchange::Session,
    sessions: &AccountSessions,
    request: &ImageRequest,
    cancel: &CancellationToken,
) -> Result<AttachmentPixels<'a>, ImageError> {
    if !is_mattermost_id(&request.file_id) {
        return Err(ImageError::Invalid);
    }
    if request.max_width <= 0 || request.max_height <= 0 {
        return Err(ImageError::Bounds);
    }
    let http = &owner.http;
    let access = http
        .file_access(&request.file_id)
        .ok_or(ImageError::Closed)?;
    let initial = *access.borrow();
    let cache = http.original_cache(sessions).await?;
    if initial.denied && matches!(request.access, Access::Cache) {
        return Ok(AttachmentPixels {
            bytes: Vec::new(),
            read: cache.display_read(&request.file_id, None)?,
            delivery: None,
        });
    }
    let selected = request.open(http, &cache, cancel).await?;
    let (file, delivery) = match selected {
        Some((file, read)) => {
            let _current = read.publication_guard().ok_or(ImageError::Closed)?;
            (
                Some(file),
                Some(
                    http.observe_file_image(&request.file_id)
                        .ok_or(ImageError::Closed)?,
                ),
            )
        }
        None => (None, None),
    };
    let width = request.max_width;
    let height = request.max_height;
    let bytes = if let Some((_, held)) = &file {
        let file = held.try_clone().map_err(|_| ImageError::Storage)?;
        #[cfg(target_os = "linux")]
        let resources = app.path().resource_dir().map_err(|_| ImageError::Storage)?;
        #[cfg(target_os = "android")]
        let frame = decode_attachment(owner, file, width, height, cancel.clone());
        #[cfg(not(target_os = "android"))]
        let frame = pdf::decode_image(cancel.clone(), move || {
            #[cfg(target_os = "linux")]
            {
                pdf::image_pixels(&resources, file, width, height)
            }
            #[cfg(not(target_os = "linux"))]
            pdf::image_pixels(file, width, height)
        });
        frame.await?
    } else {
        Vec::new()
    };
    #[cfg(all(test, target_os = "linux"))]
    let _ = linux_tests::AFTER_DECODE.try_with(|action| action());
    let observed = *access.borrow();
    if observed.denied
        || (matches!(request.access, Access::Cache) && observed.revision != initial.revision)
    {
        return Err(ImageError::Closed);
    }
    Ok(AttachmentPixels {
        bytes,
        read: cache.display_read(&request.file_id, file)?,
        delivery,
    })
}

#[cfg(all(test, target_os = "linux"))]
mod linux_tests;

#[cfg(target_os = "android")]
async fn decode_attachment(
    owner: &super::exchange::Session,
    file: std::fs::File,
    width: i32,
    height: i32,
    cancel: CancellationToken,
) -> Result<Vec<u8>, PdfError> {
    let reader = owner.image_readers.acquire();
    pdf::decode_image(cancel.clone(), move || {
        reader.read(file, width, height, &cancel)
    })
    .await
}

#[cfg(all(target_os = "android", feature = "native-http-check"))]
pub(crate) mod android_check;
