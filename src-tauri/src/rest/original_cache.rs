//! Account-owned native attachment representations. Paths and files stay outside the WebView.
use super::file_transfer::{FileRepresentation, FileTransferError, TransferEvent};
use super::mobile_file_policy::MobileFilePolicyError;
use super::{RestConnection, TransportError, is_mattermost_id};
use crate::history::{AccountHistory, HistoryError, originals::OriginalStart};
use crate::sessions::{AccountSessions, file_observations::FileRead};
use std::{fmt, fs::File, io, sync::Arc};
use tokio::{io::AsyncWriteExt, sync::Mutex};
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
            Self::Busy => f.write_str("This attachment representation is already being downloaded"),
            Self::DownloadDisabled => f.write_str("Mobile file download is disabled"),
            Self::Cancelled => f.write_str("Attachment file access was cancelled"),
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

#[derive(Clone, Copy)]
enum TransferQueue<'a> {
    Wait,
    ReportBusy,
    Recovery(&'a FileRead),
    Card(&'a FileRead, &'a [u8]),
}

/// Bound to the generation captured when the native consumer opened its signed cache.
pub struct OriginalCache<'a> {
    connection: &'a RestConnection,
    history: Arc<Mutex<AccountHistory>>,
}

/// Keep the opened file alive through decoding and encoding so its identity cannot be reused.
pub(crate) struct DisplayRead<'a> {
    cache: OriginalCache<'a>,
    source: Option<(String, File)>,
}

impl DisplayRead<'_> {
    pub(crate) async fn confirm(self) -> Result<(), OriginalError> {
        self.cache
            .local(move |history| match self.source {
                Some((key, file)) => history
                    .if_current_original(&key, &file, || ())
                    .map_err(OriginalError::History)?
                    .ok_or(OriginalError::Cancelled),
                None => history.read(|_| Ok(())).map_err(OriginalError::History),
            })
            .await
    }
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
    /// The destination is independent of the cache. Only active image views need a rendition.
    pub(crate) fn confirm_external_image(
        self: &Arc<Self>,
        read: FileRead,
        history: Arc<Mutex<AccountHistory>>,
        rendition: Option<(FileRepresentation, Arc<Vec<u8>>)>,
    ) -> bool {
        use crate::sessions::file_observations::Confirmation;
        match read.confirm(None) {
            Confirmation::Outdated => false,
            Confirmation::Available => true,
            Confirmation::NeedsRendition => {
                let Some(connection) = self.for_login_work() else {
                    return false;
                };
                tauri::async_runtime::spawn(async move {
                    let cache = OriginalCache {
                        connection: &connection,
                        history,
                    };
                    let cancel = connection.lifetime();
                    let (variant, source) = match &rendition {
                        Some((variant, bytes)) => (*variant, TransferQueue::Card(&read, bytes)),
                        None => (
                            FileRepresentation::Thumbnail,
                            TransferQueue::Recovery(&read),
                        ),
                    };
                    let _ = cache
                        .obtain_with_progress(&read.id, variant, &cancel, None, source, |_, _| {})
                        .await;
                });
                true
            }
        }
    }
}

impl<'a> OriginalCache<'a> {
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

    pub(crate) fn display_read(
        self,
        file_id: &str,
        source: Option<(FileRepresentation, File)>,
    ) -> Result<DisplayRead<'a>, OriginalError> {
        let source = source
            .map(|(variant, file)| Ok::<_, OriginalError>((cache_key(file_id, variant)?, file)))
            .transpose()?;
        Ok(DisplayRead {
            cache: self,
            source,
        })
    }

    /// Open a finished original without a network request. The consumer releases the file on logout.
    pub async fn open(&self, file_id: &str) -> Result<Option<File>, OriginalError> {
        self.open_representation(file_id, FileRepresentation::Original)
            .await
    }

    pub(crate) async fn open_display_representation(
        &self,
        file_id: &str,
        representation: FileRepresentation,
    ) -> Result<Option<(FileRepresentation, File)>, OriginalError> {
        if let Some(file) = self.open_representation(file_id, representation).await? {
            return Ok(Some((representation, file)));
        }
        let fresh = self
            .connection
            .file_access(file_id)
            .and_then(|state| state.borrow().ready);
        if let Some(fresh) = fresh.filter(|fresh| *fresh != representation)
            && let Some(file) = self.open_representation(file_id, fresh).await?
        {
            return Ok(Some((fresh, file)));
        }
        if representation == FileRepresentation::Preview
            && fresh != Some(FileRepresentation::Thumbnail)
        {
            let thumbnail = FileRepresentation::Thumbnail;
            return Ok(self
                .open_representation(file_id, thumbnail)
                .await?
                .map(|file| (thumbnail, file)));
        }
        Ok(None)
    }

    /// Open the ready bytes for this exact representation without contacting the server.
    pub async fn open_representation(
        &self,
        file_id: &str,
        representation: FileRepresentation,
    ) -> Result<Option<File>, OriginalError> {
        let key = cache_key(file_id, representation)?;
        self.local(move |history| history.open_original(&key)).await
    }

    #[cfg(target_os = "android")]
    pub(crate) async fn viewer_grant(&self, id: &str) -> Result<Option<String>, OriginalError> {
        let original = cache_key(id, FileRepresentation::Original)?;
        self.local(move |history| history.viewer_grant(&original))
            .await
    }

    /// An explicit fetch. Only a cache miss performs a signed transfer and Android policy check.
    pub async fn obtain(
        &self,
        file_id: &str,
        cancel: &CancellationToken,
    ) -> Result<File, OriginalError> {
        self.obtain_representation(file_id, FileRepresentation::Original, cancel)
            .await
    }

    /// Obtain the chosen representation. A miss requests exactly that signed route.
    pub async fn obtain_representation(
        &self,
        file_id: &str,
        representation: FileRepresentation,
        cancel: &CancellationToken,
    ) -> Result<File, OriginalError> {
        self.obtain_image_read(file_id, representation, cancel)
            .await
            .map(|(file, _)| file)
    }

    pub(crate) async fn obtain_image_read(
        &self,
        file_id: &str,
        representation: FileRepresentation,
        cancel: &CancellationToken,
    ) -> Result<(File, FileRead), OriginalError> {
        self.obtain_with_progress(
            file_id,
            representation,
            cancel,
            None,
            TransferQueue::Wait,
            |_, _| {},
        )
        .await
    }

    pub(crate) async fn obtain_observed(
        &self,
        file_id: &str,
        cancel: &CancellationToken,
        progress: impl FnMut(u64, Option<u64>),
    ) -> Result<File, OriginalError> {
        self.obtain_with_progress(
            file_id,
            FileRepresentation::Original,
            cancel,
            None,
            TransferQueue::ReportBusy,
            progress,
        )
        .await
        .map(|(file, _)| file)
    }

    pub(crate) async fn obtain_text_preview(
        &self,
        file_id: &str,
        cancel: &CancellationToken,
        max_bytes: u64,
    ) -> Result<File, OriginalError> {
        self.obtain_with_progress(
            file_id,
            FileRepresentation::Original,
            cancel,
            Some(max_bytes),
            TransferQueue::Wait,
            |_, _| {},
        )
        .await
        .map(|(file, _)| file)
    }

    async fn obtain_with_progress(
        &self,
        file_id: &str,
        representation: FileRepresentation,
        cancel: &CancellationToken,
        max_bytes: Option<u64>,
        queue: TransferQueue<'_>,
        progress: impl FnMut(u64, Option<u64>),
    ) -> Result<(File, FileRead), OriginalError> {
        let key = cache_key(file_id, representation)?;
        let owner = self.connection.lifetime();
        let session = self
            .connection
            .account
            .as_ref()
            .ok_or(OriginalError::Cancelled)?;
        let lock = session.representation_transfer(key.clone());
        active(&owner, cancel)?;
        let turn = match queue {
            // Explicit acquisition exposes a Busy state to other observers.
            TransferQueue::ReportBusy => lock.try_lock_owned().map_err(|_| OriginalError::Busy)?,
            TransferQueue::Wait | TransferQueue::Recovery(_) | TransferQueue::Card(_, _) => {
                tokio::select! {
                    biased;
                    _ = cancel.cancelled() => return Err(OriginalError::Cancelled),
                    _ = owner.cancelled() => return Err(OriginalError::Cancelled),
                    turn = lock.lock_owned() => turn,
                }
            }
        };
        active(&owner, cancel)?;
        let read = match queue {
            TransferQueue::Card(read, _) => {
                if !read.rendition_is_wanted() || read.publication_guard().is_none() {
                    return Err(OriginalError::Cancelled);
                }
                read.clone()
            }
            TransferQueue::Recovery(read) => {
                read.begin_thumbnail().ok_or(OriginalError::Cancelled)?
            }
            TransferQueue::Wait | TransferQueue::ReportBusy => self
                .connection
                .begin_file_read(file_id, cancel)
                .await
                .map_err(OriginalError::Transport)?,
        };
        let replace = matches!(queue, TransferQueue::Card(_, _));
        let start = self
            .local(move |history| {
                let mut start = if replace {
                    history.stage_representation(&key, true)?
                } else {
                    history.start_original(&key)?
                };
                if let OriginalStart::Write(attempt, _) = &mut start {
                    attempt.transfer_turn = Some(turn);
                }
                Ok(start)
            })
            .await?;
        active(&owner, cancel)?;
        let (mut attempt, file) = match start {
            OriginalStart::Cached(file) => return Ok((file, read)),
            OriginalStart::Write(attempt, file) => (attempt, file),
        };
        #[cfg(target_os = "android")]
        if representation == FileRepresentation::Original {
            let allowed = tokio::select! {
                biased;
                _ = owner.cancelled() => return Err(OriginalError::Cancelled),
                result = self.connection.mobile_file_download_allowed(cancel) => result.map_err(OriginalError::Policy)?,
            };
            if !allowed {
                return Err(OriginalError::DownloadDisabled);
            }
        }
        let mut file = tokio::fs::File::from_std(file);
        let (file, bytes) = match queue {
            TransferQueue::Card(_, bytes) => {
                file.write_all(bytes).await?;
                (file, bytes.len() as u64)
            }
            _ => {
                self.write_to(&read, representation, file, cancel, max_bytes, progress)
                    .await?
            }
        };
        if bytes == 0 && representation != FileRepresentation::Original {
            // HTTP can return an empty rendition. Leave no ready file that would mask a usable image.
            return Ok((file.into_std().await, read));
        }
        file.sync_all().await?;
        let cancel = cancel.clone();
        let publication = read.clone();
        let ready = self
            .local(move |history| {
                // Keep the transfer slot until both the rename and its notification complete.
                let _turn = attempt.transfer_turn.take();
                let file = history.publish_original(attempt, || {
                    active(&owner, &cancel)?;
                    publication
                        .publication_guard()
                        .ok_or(OriginalError::Cancelled)
                })?;
                if bytes > 0 && !publication.publish(Some(representation)) {
                    return Err(OriginalError::Cancelled);
                }
                Ok(file)
            })
            .await?;
        Ok((ready, read))
    }

    /// Final export publication reuses this opened history and its account generation.
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    pub(crate) fn into_history(self) -> Arc<Mutex<AccountHistory>> {
        self.history
    }

    pub(crate) async fn write_to<W: tokio::io::AsyncWrite + Unpin>(
        &self,
        read: &crate::sessions::file_observations::FileRead,
        representation: FileRepresentation,
        destination: W,
        cancel: &CancellationToken,
        max_bytes: Option<u64>,
        mut progress: impl FnMut(u64, Option<u64>),
    ) -> Result<(W, u64), OriginalError> {
        let session = self
            .connection
            .account
            .as_ref()
            .ok_or(OriginalError::Cancelled)?;
        let mut cleanup = None;
        let transfer = self
            .connection
            .write_observed_attachment(
                read,
                representation,
                destination,
                cancel,
                max_bytes,
                |event| match event {
                    TransferEvent::Progress(written, expected) => progress(written, expected),
                    TransferEvent::Refused(cleaned) => {
                        cleanup = Some(withdraw_refused(session, &self.history, &read.id, cleaned));
                    }
                },
            )
            .await;
        if let Some(cleanup) = cleanup {
            cleanup
                .await
                .map_err(|_| OriginalError::History(HistoryError::Storage))??;
        }
        transfer.map_err(OriginalError::Transfer)
    }
}

/// A signed refusal owns its cleanup even after the requesting view is closed.
pub(super) fn withdraw_refused(
    session: &Arc<crate::sessions::AccountSession>,
    history: &Arc<Mutex<AccountHistory>>,
    id: &str,
    cleaned: tokio_util::sync::DropGuard,
) -> tauri::async_runtime::JoinHandle<Result<(), OriginalError>> {
    let history = history.clone();
    let session = session.clone();
    let id = id.to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let _finished = cleaned;
        session.image_deliveries.withdraw_with(&id, || {
            let keys = [
                cache_key(&id, FileRepresentation::Thumbnail)?,
                cache_key(&id, FileRepresentation::Preview)?,
            ];
            history.blocking_lock().withdraw_representations(&keys)
        })
    })
}

fn cache_key(id: &str, representation: FileRepresentation) -> Result<String, OriginalError> {
    if !is_mattermost_id(id) {
        return Err(OriginalError::Transport(TransportError::OperationDenied));
    }
    // The original keeps its existing path. An ID cannot include the representation separator.
    Ok(match representation {
        FileRepresentation::Original => id.to_owned(),
        FileRepresentation::Thumbnail => format!("thumbnail:{id}"),
        FileRepresentation::Preview => format!("preview:{id}"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_representation_has_a_distinct_key_and_originals_keep_their_key() {
        const ID: &str = "Abc01234567890123456789012";
        let original = cache_key(ID, FileRepresentation::Original).unwrap();
        let thumbnail = cache_key(ID, FileRepresentation::Thumbnail).unwrap();
        let preview = cache_key(ID, FileRepresentation::Preview).unwrap();
        assert_eq!(original, ID);
        assert_ne!(thumbnail, original);
        assert_ne!(preview, original);
        assert_ne!(thumbnail, preview);
        for representation in [
            FileRepresentation::Original,
            FileRepresentation::Thumbnail,
            FileRepresentation::Preview,
        ] {
            assert!(matches!(
                cache_key("../preview", representation),
                Err(OriginalError::Transport(TransportError::OperationDenied))
            ));
        }
    }
}
