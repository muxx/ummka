use super::destination::{Destination, PickedFile};
use crate::{
    native_http::NativeHttp,
    rest::{
        RestConnection, TransportError,
        file_transfer::{FileRepresentation::Original, FileTransferError},
    },
    sessions::fixture::{TestVault, using},
};
use objc2_foundation::NSURL;
use reqwest::{Method, Request};
use sha2::{Digest, Sha256};
use std::{fs, path::Path, sync::Arc};
use tokio_util::sync::CancellationToken;
fn destination(path: &Path) -> std::io::Result<Destination> {
    Destination::open(PickedFile::selected(NSURL::from_file_path(path).unwrap())?)
}
type Check = Result<(), Box<dyn std::error::Error + Send + Sync>>;

pub(in crate::rest_ipc) async fn wire(client: &NativeHttp, base: &str) -> Check {
    const USER: &str = "Abc01234567890123456789012";
    let folder = tempfile::tempdir()?;
    let target = folder.path().join("Проверка.pdf");
    let cancel = CancellationToken::new();
    let address = format!("{base}/Files%20Site//A%2FB");
    let accounts = using(Arc::new(TestVault::default()));
    accounts
        .activate(&address, USER, "file-fixture-Files")
        .await?;
    let signed = RestConnection::with_client(&address, || Ok(client.clone()))?
        .for_account(&accounts, USER)
        .await?;
    let (_, size) = signed
        .write_attachment(&"a".repeat(26), Original, destination(&target)?, &cancel)
        .await?;
    assert_eq!(size, 2_097_169);
    assert_eq!(
        Sha256::digest(fs::read(&target)?).as_slice(),
        &crate::rest_ipc::attachment_check::ORIGINAL_SHA256
    );
    for key in ["g", "e"] {
        let before = fs::read(&target)?;
        let result = signed
            .write_attachment(&key.repeat(26), Original, destination(&target)?, &cancel)
            .await;
        if key == "g" {
            assert!(matches!(
                result,
                Err(FileTransferError::Transport(TransportError::Network))
            ))
        } else {
            assert!(matches!(
                result,
                Err(FileTransferError::Server {
                    history_limited: true,
                    ..
                })
            ))
        }
        assert_eq!(fs::read(&target)?, before);
    }
    signed
        .write_attachment(&"b".repeat(26), Original, destination(&target)?, &cancel)
        .await?;
    assert!(fs::read(&target)?.is_empty());
    for key in ["i", "j"] {
        fs::write(&target, b"existing file")?;
        let id = key.repeat(26);
        let token = CancellationToken::new();
        let operation = signed.write_attachment(&id, Original, destination(&target)?, &token);
        let (result, control) = tokio::join!(operation, async {
            let path = format!("{base}/file-export-check/{key}").parse()?;
            assert!(
                client
                    .send(Request::new(Method::GET, path))
                    .await?
                    .status()
                    .is_success()
            );
            assert_eq!(fs::read(&target)?, b"existing file");
            if key == "i" {
                token.cancel();
            } else {
                signed.lifetime().cancel();
            }
            Check::Ok(())
        });
        control?;
        assert!(matches!(
            result,
            Err(FileTransferError::Transport(
                TransportError::OperationInterrupted | TransportError::SessionUnavailable
            ))
        ));
        assert_eq!(fs::read(&target)?, b"existing file");
    }
    // A second live connection owns an independent close token but the same signed account.
    let other = RestConnection::with_client(&address, || Ok(client.clone()))?
        .for_account(&accounts, USER)
        .await?;
    let id = "k".repeat(26);
    let (result, ended) = tokio::join!(
        other.write_attachment(&id, Original, destination(&target)?, &cancel),
        async {
            let path = format!("{base}/file-export-check/k").parse()?;
            assert!(
                client
                    .send(Request::new(Method::GET, path))
                    .await?
                    .status()
                    .is_success()
            );
            accounts.forget(&address, USER).await?;
            Check::Ok(())
        }
    );
    ended?;
    assert!(matches!(
        result,
        Err(FileTransferError::Transport(
            TransportError::OperationInterrupted | TransportError::SessionUnavailable
        ))
    ));
    assert_eq!(fs::read(&target)?, b"existing file");
    assert_eq!(fs::read_dir(folder.path())?.count(), 1);
    Ok(())
}
