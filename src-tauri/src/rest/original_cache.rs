//! Account-owned native originals. Paths and file handles stay outside the WebView.
use super::file_transfer::{FileRepresentation, FileTransferError};
use super::mobile_file_policy::MobileFilePolicyError;
use super::{RestConnection, TransportError, is_mattermost_id};
use crate::history::{AccountHistory, HistoryError, originals::OriginalStart};
use crate::sessions::AccountSessions;
use std::{fmt, fs::File, io, sync::Arc};
use tokio::sync::Mutex;
use tokio_util::sync::CancellationToken;

#[derive(Debug)]
pub enum OriginalError {
    Busy,
    DownloadDisabled,
    Cancelled,
    History(HistoryError),
    Transport(TransportError),
    Transfer(FileTransferError),
    Policy(MobileFilePolicyError),
    Storage(io::Error),
}

impl fmt::Display for OriginalError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Busy => f.write_str("This original is already being downloaded"),
            Self::DownloadDisabled => f.write_str("Mobile file download is disabled"),
            Self::Cancelled => f.write_str("Original file access was cancelled"),
            Self::History(error) => error.fmt(f),
            Self::Transport(error) => error.fmt(f),
            Self::Transfer(error) => error.fmt(f),
            Self::Policy(error) => error.fmt(f),
            Self::Storage(_) => f.write_str("Could not access the private file cache"),
        }
    }
}
impl std::error::Error for OriginalError {}

impl From<io::Error> for OriginalError {
    fn from(error: io::Error) -> Self {
        Self::Storage(error)
    }
}

fn active(owner: &CancellationToken, cancel: &CancellationToken) -> Result<(), OriginalError> {
    if cancel.is_cancelled() || owner.is_cancelled() {
        Err(OriginalError::Cancelled)
    } else {
        Ok(())
    }
}

/// Bound to the generation captured when the native consumer opened its signed cache.
pub struct OriginalCache<'a> {
    connection: &'a RestConnection,
    history: Arc<Mutex<AccountHistory>>,
}

impl RestConnection {
    pub async fn original_cache<'a>(
        &'a self,
        sessions: &AccountSessions,
    ) -> Result<OriginalCache<'a>, OriginalError> {
        let history = self
            .open_history(sessions)
            .await
            .map_err(OriginalError::Transport)?;
        Ok(OriginalCache {
            connection: self,
            history: Arc::new(Mutex::new(history)),
        })
    }
}

impl OriginalCache<'_> {
    // Queue outside the blocking pool. The worker holds this guard only for a short local operation.
    async fn local<T: Send + 'static>(
        &self,
        operation: impl FnOnce(&mut AccountHistory) -> Result<T, OriginalError> + Send + 'static,
    ) -> Result<T, OriginalError> {
        let mut history = self.history.clone().lock_owned().await;
        let owner = self.connection.lifetime();
        tauri::async_runtime::spawn_blocking(move || {
            if owner.is_cancelled() {
                return Err(OriginalError::Cancelled);
            }
            operation(&mut history)
        })
        .await
        .map_err(|_| OriginalError::History(HistoryError::Storage))?
    }

    /// Open a finished original without a network request. The consumer releases the file on logout.
    pub async fn open(&self, file_id: &str) -> Result<Option<File>, OriginalError> {
        let id = checked_id(file_id)?;
        self.local(move |history| history.open_original(&id)).await
    }

    /// An explicit fetch. Only a cache miss performs a signed transfer and Android policy check.
    pub async fn obtain(
        &self,
        file_id: &str,
        cancel: &CancellationToken,
    ) -> Result<File, OriginalError> {
        self.obtain_observed(file_id, cancel, |_, _| {}).await
    }

    pub(crate) async fn obtain_observed(
        &self,
        file_id: &str,
        cancel: &CancellationToken,
        progress: impl FnMut(u64, Option<u64>),
    ) -> Result<File, OriginalError> {
        let id = checked_id(file_id)?;
        let owner = self.connection.lifetime();
        active(&owner, cancel)?;
        let start = self
            .local(move |history| history.start_original(&id))
            .await?;
        active(&owner, cancel)?;
        let (attempt, file) = match start {
            OriginalStart::Cached(file) => return Ok(file),
            OriginalStart::Write(attempt, file) => (attempt, file),
        };
        #[cfg(target_os = "android")]
        {
            let allowed = tokio::select! {
                biased;
                _ = owner.cancelled() => return Err(OriginalError::Cancelled),
                result = self.connection.mobile_file_download_allowed(cancel) => result.map_err(OriginalError::Policy)?,
            };
            if !allowed {
                return Err(OriginalError::DownloadDisabled);
            }
        }
        let (file, _) = self
            .connection
            .write_observed_attachment(
                file_id,
                FileRepresentation::Original,
                tokio::fs::File::from_std(file),
                cancel,
                progress,
            )
            .await
            .map_err(OriginalError::Transfer)?;
        file.sync_all().await?;
        let cancel = cancel.clone();
        self.local(move |history| history.publish_original(attempt, || active(&owner, &cancel)))
            .await
    }
}

fn checked_id(id: &str) -> Result<String, OriginalError> {
    if is_mattermost_id(id) {
        Ok(id.to_owned())
    } else {
        Err(OriginalError::Transport(TransportError::OperationDenied))
    }
}
