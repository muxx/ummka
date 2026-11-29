//! A WebView owns the lifetime of a private acquisition. Only counts and public outcomes cross IPC.
use super::{exchange::ExchangeError, session};
use crate::app_error::PublicError;
use crate::history::HistoryError;
use crate::rest::{
    TransportError, file_transfer::FileTransferError, is_mattermost_id,
    mobile_file_policy::MobileFilePolicyError, original_cache::OriginalError,
};
use crate::sessions::AccountSessions;
use serde::Serialize;
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};
use std::time::{Duration, Instant};
use tauri::{Resource, ResourceId, Runtime, Webview, ipc::JavaScriptChannelId};
use tokio_util::sync::CancellationToken;

struct Acquisition {
    file: String,
    cancel: CancellationToken,
    started: AtomicBool,
}
impl Resource for Acquisition {}

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub(crate) enum Outcome {
    Ready { size: String },
    Busy,
    Cancelled,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Progress {
    written_bytes: String,
    total_bytes: Option<String>,
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(crate) enum AcquisitionFailure {
    Connection {
        cause: ExchangeError,
    },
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
    Storage,
    InvalidMobilePolicy,
    MobileDownloadDisabled,
}
impl From<ExchangeError> for AcquisitionFailure {
    fn from(cause: ExchangeError) -> Self {
        Self::Connection { cause }
    }
}
impl From<TransportError> for AcquisitionFailure {
    fn from(cause: TransportError) -> Self {
        Self::Transport { cause }
    }
}

fn failure(error: OriginalError) -> Result<Outcome, AcquisitionFailure> {
    use AcquisitionFailure as Failure;
    match error {
        OriginalError::Busy => Ok(Outcome::Busy),
        OriginalError::Cancelled
        | OriginalError::History(HistoryError::StaleOwner)
        | OriginalError::Transport(TransportError::OperationInterrupted)
        | OriginalError::Transfer(FileTransferError::Transport(
            TransportError::OperationInterrupted,
        ))
        | OriginalError::Policy(MobileFilePolicyError::Cancelled) => Ok(Outcome::Cancelled),
        OriginalError::Transport(cause)
        | OriginalError::Transfer(FileTransferError::Transport(cause))
        | OriginalError::Policy(MobileFilePolicyError::Transport(cause)) => Err(cause.into()),
        OriginalError::Transfer(FileTransferError::Server {
            error,
            history_limited,
        }) => Err(Failure::Server {
            error,
            history_limited,
        }),
        OriginalError::Policy(MobileFilePolicyError::Server(error)) => Err(Failure::Server {
            error,
            history_limited: false,
        }),
        OriginalError::Policy(MobileFilePolicyError::UnexpectedStatus(status))
        | OriginalError::Transfer(FileTransferError::UnexpectedStatus(status)) => {
            Err(Failure::UnexpectedStatus { status })
        }
        OriginalError::Policy(MobileFilePolicyError::InvalidResponse) => {
            Err(Failure::InvalidMobilePolicy)
        }
        OriginalError::DownloadDisabled => Err(Failure::MobileDownloadDisabled),
        OriginalError::History(_)
        | OriginalError::Storage(_)
        | OriginalError::Transfer(FileTransferError::Destination(_)) => Err(Failure::Storage),
    }
}

#[tauri::command]
pub(crate) fn prepare_original_acquisition<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    file_id: String,
) -> Result<ResourceId, AcquisitionFailure> {
    if !is_mattermost_id(&file_id) {
        return Err(TransportError::OperationDenied.into());
    }
    let owner = session(&webview, rid)?;
    if owner.http.account_user_id().is_none() {
        return Err(TransportError::SessionUnavailable.into());
    }
    Ok(owner.open_resources()?.add(Acquisition {
        file: file_id,
        cancel: owner.lifetime.child_token(),
        started: AtomicBool::new(false),
    }))
}

#[tauri::command]
pub(crate) fn cancel_original_acquisition<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    operation: ResourceId,
) -> Result<(), AcquisitionFailure> {
    let owner = session(&webview, rid)?;
    if let Ok(acquisition) = owner.open_resources()?.take::<Acquisition>(operation) {
        acquisition.cancel.cancel();
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn receive_original_acquisition<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    operation: ResourceId,
    progress: Option<JavaScriptChannelId>,
    sessions: tauri::State<'_, AccountSessions>,
) -> Result<Outcome, AcquisitionFailure> {
    // Drop the channel even when the owner closed before this IPC reached Rust.
    let progress = progress.map(|id| id.channel_on::<R, Progress>(webview.clone()));
    let owner = session(&webview, rid)?;
    let acquisition = owner
        .open_resources()?
        .get::<Acquisition>(operation)
        .map_err(|_| ExchangeError::UnknownExchange)?;
    if acquisition.started.swap(true, Ordering::AcqRel) {
        return Err(ExchangeError::InvalidExchangeState.into());
    }
    let mut next = Instant::now();
    let receive = async {
        let cache = owner.http.original_cache(&sessions).await?;
        cache
            .obtain_observed(&acquisition.file, &acquisition.cancel, |written, total| {
                let Some(channel) = &progress else { return };
                if acquisition.cancel.is_cancelled() || !due(&mut next, Instant::now()) {
                    return;
                }
                let _ = channel.send(Progress {
                    written_bytes: written.to_string(),
                    total_bytes: total.map(|n| n.to_string()),
                });
            })
            .await
    };
    let result = match receive.await {
        Ok(file) => tokio::fs::File::from_std(file)
            .metadata()
            .await
            .map(|stat| Outcome::Ready {
                size: stat.len().to_string(),
            })
            .map_err(|_| AcquisitionFailure::Storage),
        Err(error) => failure(error),
    };
    let Ok(mut table) = owner.open_resources() else {
        return Ok(Outcome::Cancelled);
    };
    if table
        .get::<Acquisition>(operation)
        .is_ok_and(|entry| Arc::ptr_eq(&entry, &acquisition))
    {
        let _ = table.take::<Acquisition>(operation);
    }
    if acquisition.cancel.is_cancelled() && !matches!(result, Ok(Outcome::Ready { .. })) {
        return Ok(Outcome::Cancelled);
    }
    result
}

fn due(next: &mut Instant, now: Instant) -> bool {
    if now < *next {
        return false;
    }
    *next = now + Duration::from_millis(100);
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn at_most_ten_notifications_per_second_of_continuous_writes() {
        let start = Instant::now();
        let mut next = start;
        let observed: Vec<_> = (0..1000)
            .filter(|&ms| due(&mut next, start + Duration::from_millis(ms)))
            .collect();
        assert_eq!(observed, (0..1000).step_by(100).collect::<Vec<_>>());
        assert!(due(&mut next, start + Duration::from_secs(20)));
        assert!(!due(&mut next, start + Duration::from_secs(20)));
    }

    #[test]
    fn storage_failure_never_becomes_a_ready_receipt() {
        let result = failure(OriginalError::Transfer(FileTransferError::Destination(
            std::io::ErrorKind::StorageFull.into(),
        )));
        assert!(matches!(result, Err(AcquisitionFailure::Storage)));
    }
}
