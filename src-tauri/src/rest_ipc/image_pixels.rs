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
use std::sync::{
    Arc, LazyLock,
    atomic::{AtomicBool, Ordering},
};
use tauri::{Resource, ResourceId, Runtime, Webview};
use tokio::sync::Semaphore;
use tokio_util::sync::CancellationToken;

// Retained by the worker through the system decode, even if its caller leaves.
static DECODER: LazyLock<Arc<Semaphore>> = LazyLock::new(|| Arc::new(Semaphore::new(1)));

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

struct Pending {
    cancel: CancellationToken,
    started: AtomicBool,
}
impl Resource for Pending {}

#[tauri::command]
pub(crate) fn prepare_attachment_image<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
) -> Result<ResourceId, ImageError> {
    let owner = session(&webview, rid)?;
    if owner.http.account().is_none() {
        return Err(ImageError::Closed);
    }
    Ok(owner.open_resources()?.add(Pending {
        cancel: owner.lifetime.child_token(),
        started: AtomicBool::new(false),
    }))
}

#[tauri::command]
pub(crate) fn cancel_attachment_image<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    operation: ResourceId,
) -> Result<(), ImageError> {
    let owner = session(&webview, rid)?;
    if let Ok(request) = owner.open_resources()?.take::<Pending>(operation) {
        request.cancel.cancel();
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ImageRequest {
    file_id: String,
    variant: Variant,
    access: Access,
    max_width: i32,
    max_height: i32,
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
        .get::<Pending>(operation)
        .map_err(|_| ImageError::Closed)?;
    if pending.started.swap(true, Ordering::AcqRel) {
        return Err(ImageError::Closed);
    }
    let work = async {
        if !is_mattermost_id(&request.file_id) {
            return Err(ImageError::Invalid);
        }
        if request.max_width <= 0 || request.max_height <= 0 {
            return Err(ImageError::Bounds);
        }
        let cache = owner.http.original_cache(&sessions).await?;
        let variant = request.variant.into();
        let file = match request.access {
            Access::Cache => cache.open_representation(&request.file_id, variant).await?,
            Access::Obtain => Some(
                cache
                    .obtain_representation(&request.file_id, variant, &pending.cancel)
                    .await?,
            ),
        };
        let bytes = if let Some(file) = file {
            serial_decode(DECODER.clone(), pending.cancel.clone(), move || {
                pdf::image_pixels(file, request.max_width, request.max_height)
                    .map_err(ImageError::from)
            })
            .await?
        } else {
            Vec::new()
        };
        // Check the exact durable history generation again, including replacement from a second process.
        cache.check_current_owner().await?;
        Ok(tauri::ipc::Response::new(bytes))
    };
    let result = while_active(&pending.cancel, work).await;
    let mut resources = owner.open_resources()?;
    resources
        .take::<Pending>(operation)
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

async fn serial_decode(
    queue: Arc<Semaphore>,
    cancel: CancellationToken,
    decode: impl FnOnce() -> Result<Vec<u8>, ImageError> + Send + 'static,
) -> Result<Vec<u8>, ImageError> {
    let permit = queue
        .acquire_owned()
        .await
        .map_err(|_| ImageError::Closed)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        if cancel.is_cancelled() {
            return Err(ImageError::Closed);
        }
        decode()
    })
    .await
    .map_err(|_| ImageError::Storage)?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn cancelled_worker_retains_its_slot_and_a_cancelled_waiter_never_decodes() {
        let slot = Arc::new(Semaphore::new(1));
        let owner = CancellationToken::new();
        let (entered, active) = tokio::sync::oneshot::channel();
        let (release, hold) = std::sync::mpsc::channel();
        let first = serial_decode(slot.clone(), owner.clone(), move || {
            entered.send(()).unwrap();
            hold.recv().unwrap();
            Ok(vec![100])
        });
        let lifetime = owner.clone();
        let first = tokio::spawn(async move { while_active(&lifetime, first).await });
        active.await.unwrap();
        owner.cancel();
        assert!(matches!(first.await.unwrap(), Err(ImageError::Closed)));
        assert_eq!(slot.available_permits(), 0);
        let leave = CancellationToken::new();
        let second = serial_decode(slot.clone(), leave.clone(), || {
            panic!("cancelled waiter reached decoder")
        });
        tokio::pin!(second);
        tokio::select! {
            biased;
            _ = &mut second => panic!("running worker lost permit"),
            _ = std::future::ready(()) => {}
        }
        leave.cancel();
        assert!(matches!(
            while_active(&leave, second).await,
            Err(ImageError::Closed)
        ));
        // The prior queued future must be dropped before reusing the permit.
        release.send(()).unwrap();
    }
}
