use super::{Export, ExportError, SaveResult, destination::Destination};
use crate::{
    history::{AccountHistory, HistoryError},
    rest::original_cache::OriginalError,
    rest_ipc::exchange::{ExchangeError, Session},
    sessions::AccountSessions,
};
use std::{fs::File, sync::Arc};
use tauri::ResourceId;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio_util::sync::CancellationToken;

pub(super) struct Original {
    history: AccountHistory,
    file: File,
}

impl Original {
    pub(super) async fn open(
        account: &Session,
        sessions: &AccountSessions,
        file_id: &str,
    ) -> Result<Option<Self>, ExportError> {
        let mut history = account.http.open_history(sessions).await?;
        let id = file_id.to_owned();
        tokio::task::spawn_blocking(move || {
            let file = history.open_original(&id).map_err(|error| match error {
                OriginalError::History(cause) => cause,
                _ => HistoryError::Storage,
            })?;
            Ok(file.map(|file| Self { history, file }))
        })
        .await
        .map_err(|_| ExchangeError::from(HistoryError::Storage))?
        .map_err(|cause: HistoryError| ExchangeError::from(cause).into())
    }

    pub(super) async fn save(
        self,
        mut output: Destination,
        account: Arc<Session>,
        request: Arc<Export>,
        operation: ResourceId,
    ) -> Result<SaveResult, ExportError> {
        let Self { mut history, file } = self;
        let mut input = tokio::fs::File::from_std(file);
        // The staging stream never publishes on flush. Cancellation drops the private partial.
        if !stage(&mut input, output.staging_stream(), &request.cancel).await? {
            return Ok(SaveResult::Cancelled);
        }
        let held = input.into_std().await;
        tokio::task::spawn_blocking(move || {
            let result = history
                .if_current_original(&request.file, &held, || {
                    let resources = account.open_resources()?;
                    if request.cancel.is_cancelled()
                        || !resources
                            .get::<Export>(operation)
                            .is_ok_and(|registered| Arc::ptr_eq(&registered, &request))
                    {
                        return Ok(SaveResult::Cancelled);
                    }
                    output.publish().map_err(|_| ExportError::Destination)?;
                    Ok(SaveResult::Saved)
                })
                .map_err(ExchangeError::from)?;
            result.unwrap_or(Ok(SaveResult::Missing))
        })
        .await
        .map_err(|_| ExportError::Destination)?
    }
}

async fn stage(
    input: &mut (impl AsyncRead + Unpin),
    output: &mut (impl AsyncWrite + Unpin),
    cancel: &CancellationToken,
) -> Result<bool, ExportError> {
    tokio::select! {
        biased;
        _ = cancel.cancelled() => Ok(false),
        copied = async {
            let mut buffer = [0; 32 * 1024];
            loop {
                let length = input
                    .read(&mut buffer)
                    .await
                    .map_err(|_| ExchangeError::from(HistoryError::Storage))?;
                if length == 0 {
                    break;
                }
                output
                    .write_all(&buffer[..length])
                    .await
                    .map_err(|_| ExportError::Destination)?;
            }
            output.flush().await.map_err(|_| ExportError::Destination)?;
            Ok(true)
        } => copied,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sessions::Account;
    use tokio::io::duplex;

    const PEER_ROOT: &str = "UMMKA_TEST_EXPORT_PEER_ROOT";

    fn fixture_account() -> Account {
        Account::new("https://first.example.test", &"a".repeat(26)).unwrap()
    }

    #[test]
    fn retire_export_owner_in_peer() {
        let Some(root) = std::env::var_os(PEER_ROOT) else {
            return;
        };
        crate::history::HistoryDatabase::retire_existing(
            std::path::Path::new(&root),
            &fixture_account(),
            true,
        )
        .unwrap();
    }

    #[tokio::test]
    async fn cancellation_interrupts_a_blocked_copy_before_publication() {
        let mut source = [17_u8; 8192].as_slice();
        let (mut sink, mut reader) = duplex(1);
        let cancellation = CancellationToken::new();
        let (result, ()) = tokio::join!(stage(&mut source, &mut sink, &cancellation), async {
            assert_eq!(reader.read_u8().await.unwrap(), 17);
            cancellation.cancel();
        });
        assert!(!result.unwrap());
        drop(sink);
        let mut remaining = Vec::new();
        reader.read_to_end(&mut remaining).await.unwrap();
        assert!(remaining.len() <= 1);
    }

    #[tokio::test]
    async fn a_second_owner_retires_history_during_copy_without_publishing_the_partial() {
        use super::super::destination::PickedFile;
        use objc2_foundation::NSURL;
        use std::{fs, io::Write, process::Command, time::Duration};

        let folder = tempfile::tempdir().unwrap();
        let account = fixture_account();
        let file_id = "f".repeat(26);
        let mut first = AccountHistory::open(folder.path(), &account).unwrap();
        let crate::history::originals::OriginalStart::Write(attempt, mut bytes) =
            first.start_original(&file_id).unwrap()
        else {
            panic!("first starting a cache write");
        };
        let content = [23; 32 * 1024 + 3];
        bytes.write_all(&content).unwrap();
        drop(bytes);
        let held = first.publish_original(attempt, || Ok(())).unwrap();
        let mut input = tokio::fs::File::from_std(held.try_clone().unwrap());
        let selected = tempfile::tempdir().unwrap();
        let target = selected.path().join("keep.pdf");
        fs::write(&target, b"previous destination").unwrap();
        let pick = PickedFile::selected(NSURL::from_file_path(&target).unwrap()).unwrap();
        let mut output = Destination::open(pick).unwrap();

        // A short pipe stalls the ordinary copy until the peer retires the account.
        let (mut pipe, mut reader) = duplex(256);
        let cancel = CancellationToken::new();
        let peer_root = folder.path().to_owned();
        let (copied, written) = tokio::join!(
            async {
                let result = stage(&mut input, &mut pipe, &cancel).await;
                drop(pipe);
                result
            },
            async {
                let first = reader.read_u8().await.unwrap();
                assert_eq!(first, 23);
                output.staging_stream().write_u8(first).await.unwrap();
                assert_eq!(fs::read(&target).unwrap(), b"previous destination");
                let peer = tokio::task::spawn_blocking(move || {
                    Command::new(std::env::current_exe().unwrap())
                        .args([
                            "--exact",
                            "rest_ipc::file_export::cached::tests::retire_export_owner_in_peer",
                        ])
                        .env(PEER_ROOT, peer_root)
                        .status()
                        .unwrap()
                });
                assert!(
                    tokio::time::timeout(Duration::from_secs(2), peer)
                        .await
                        .expect("the peer must not wait for the copy")
                        .unwrap()
                        .success()
                );
                let count = tokio::io::copy(&mut reader, output.staging_stream())
                    .await
                    .unwrap();
                output.staging_stream().flush().await.unwrap();
                count + 1
            },
        );
        assert!(copied.unwrap());
        assert_eq!(written as usize, content.len());
        assert!(matches!(
            first.if_current_original(&file_id, &held, || output.publish()),
            Err(HistoryError::StaleOwner)
        ));
        drop(output);
        assert_eq!(fs::read(&target).unwrap(), b"previous destination");
        assert_eq!(fs::read_dir(selected.path()).unwrap().count(), 1);
    }
}
