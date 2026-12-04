//! Both platform hosts use their real credential store and a disposable signed HTTPS installation.
mod images;

use super::{CheckResult, NativeAuthentication, Path, USER, sessions};
use crate::credentials::Removal;
use crate::rest::{
    RestConnection, TransportError,
    file_transfer::{
        FileRepresentation::{Original, Preview, Thumbnail},
        FileTransferError,
    },
    original_cache::OriginalError,
};
use crate::sessions::AccountSessions;
use reqwest::{Method, Request};
use sha2::{Digest, Sha256};
use std::{fs, io, path::PathBuf};
use tokio_util::sync::CancellationToken;

type Check<T> = Result<T, Box<dyn std::error::Error + Send + Sync>>;
const SIZE: u64 = 2 * 1024 * 1024 + 37;

fn cache_scope(root: &Path) -> Check<PathBuf> {
    #[cfg(target_os = "macos")]
    let name = "history.cache";
    #[cfg(target_os = "android")]
    let name = "fixture-credentials.cache";
    let accounts =
        fs::read_dir(root.join(name).join("originals"))?.collect::<io::Result<Vec<_>>>()?;
    assert_eq!(accounts.len(), 1);
    Ok(accounts[0].path())
}

fn eviction(scope: &Path) -> CheckResult {
    let files = fs::read_dir(scope.join("ready"))?.collect::<io::Result<Vec<_>>>()?;
    let large = files
        .iter()
        .filter(|file| file.metadata().is_ok_and(|stat| stat.len() == SIZE))
        .collect::<Vec<_>>();
    assert_eq!(large.len(), 1);
    fs::remove_file(large[0].path())?;
    Ok(())
}

async fn connection(
    client: &NativeAuthentication,
    vault: &AccountSessions,
    base: &str,
) -> Check<RestConnection> {
    Ok(
        RestConnection::with_client(base, || Ok(client.http.clone()))?
            .for_account(vault, USER)
            .await?,
    )
}

fn assert_digest(file: &mut fs::File) -> CheckResult {
    let mut actual = Sha256::new();
    let mut buffer = [0; 8192];
    let mut total = 0;
    loop {
        let read = io::Read::read(file, &mut buffer)?;
        if read == 0 {
            break;
        }
        actual.update(&buffer[..read]);
        total += read as u64;
    }
    assert_eq!(total, SIZE);
    let pattern: Vec<u8> = (0..239).collect();
    let mut expected = Sha256::new();
    for _ in 0..SIZE / 239 {
        expected.update(&pattern);
    }
    expected.update(&pattern[..(SIZE % 239) as usize]);
    assert_eq!(actual.finalize(), expected.finalize());
    Ok(())
}

pub(super) async fn check(client: &NativeAuthentication, base: &str, root: &Path) -> CheckResult {
    let site = format!("{base}/Cache%20Site");
    let one = sessions(root);
    one.activate(&site, USER, "original-fixture-Cache").await?;
    let first = connection(client, &one, &site).await?;
    let first_cache = first.original_cache(&one).await?;
    let cancel = CancellationToken::new();
    let file = "a".repeat(26);
    let empty = "b".repeat(26);
    assert!(matches!(
        first_cache.obtain("../other", &cancel).await,
        Err(OriginalError::Transport(TransportError::OperationDenied))
    ));
    assert!(first_cache.open(&file).await?.is_none());
    assert_digest(&mut first_cache.obtain(&file, &cancel).await?)?;
    assert_eq!(
        first_cache.obtain(&empty, &cancel).await?.metadata()?.len(),
        0
    );
    drop(first_cache);
    drop(first);
    drop(one);
    // Restore from durable platform credentials into a fresh native session manager and HTTP pool.
    let restored = sessions(root);
    let current = connection(client, &restored, &site).await?;
    let current_cache = current.original_cache(&restored).await?;
    assert_digest(&mut current_cache.open(&file).await?.ok_or("cold cache miss")?)?;
    assert_digest(&mut current_cache.obtain(&file, &cancel).await?)?;
    let own_scope = cache_scope(root)?;
    eviction(&own_scope)?;
    assert!(current_cache.open(&file).await?.is_none());
    assert_digest(&mut current_cache.obtain(&file, &cancel).await?)?;
    // Each consumer keeps its own limit and cancellation. The current account
    // issues one signed original GET, regardless of which action started first.
    for (id, preview_first) in [("m".repeat(26), true), ("n".repeat(26), false)] {
        let preview = current_cache.obtain_text_preview(&id, &cancel, 512 * 1024);
        let download = current_cache.obtain(&id, &cancel);
        let (preview, download) = if preview_first {
            tokio::join!(biased; preview, download)
        } else {
            let (download, preview) = tokio::join!(biased; download, preview);
            (preview, download)
        };
        for mut file in [preview?, download?] {
            let mut text = String::new();
            io::Read::read_to_string(&mut file, &mut text)?;
            assert_eq!(text, "# Title");
        }
    }
    let denied_read = "d".repeat(26);
    assert!(matches!(
        current_cache.obtain(&denied_read, &cancel).await,
        Err(OriginalError::Transfer(FileTransferError::Server { error, .. }))
            if error.status_code == 403
    ));
    assert!(current_cache.open(&denied_read).await?.is_none());
    let cut = "e".repeat(26);
    assert!(matches!(
        current_cache.obtain(&cut, &cancel).await,
        Err(OriginalError::Transfer(_))
    ));
    assert!(current_cache.open(&cut).await?.is_none());
    let hold = "h".repeat(26);
    let abort = CancellationToken::new();
    let (ended, observation) = tokio::join!(current_cache.obtain(&hold, &abort), async {
        let signal = format!("{base}/cached-original-check/held").parse()?;
        assert!(
            client
                .http
                .send(Request::new(Method::GET, signal))
                .await?
                .status()
                .is_success()
        );
        let other_process = sessions(root);
        let other = connection(client, &other_process, &site).await?;
        let other_cache = other.original_cache(&other_process).await?;
        assert!(other_cache.open(&hold).await?.is_none());
        assert!(matches!(
            other_cache.obtain(&hold, &cancel).await,
            Err(OriginalError::Busy)
        ));
        other
            .open_history(&other_process)
            .await?
            .read(|tx| tx.query_row("SELECT 1", [], |_| Ok(())))?;
        abort.cancel();
        CheckResult::Ok(())
    });
    observation?;
    assert!(ended.is_err());
    assert!(current_cache.open(&hold).await?.is_none());
    assert_digest(&mut current_cache.obtain(&hold, &cancel).await?)?;
    images::check(client, base, &current_cache).await?;
    let image = images::IMAGE;
    let other_user = "Ubc01234567890123456789012";
    assert!(matches!(
        RestConnection::with_client(&site, || Ok(client.http.clone()))?
            .for_account(&restored, other_user)
            .await,
        Err(TransportError::SessionUnavailable)
    ));
    let peer_site = format!("{base}/PeerCache%20Site");
    restored
        .activate(&peer_site, USER, "original-fixture-PeerCache")
        .await?;
    let peer = connection(client, &restored, &peer_site).await?;
    let peer_cache = peer.original_cache(&restored).await?;
    assert!(peer_cache.open(&file).await?.is_none());
    for representation in [Original, Thumbnail, Preview] {
        assert!(
            peer_cache
                .open_representation(image, representation)
                .await?
                .is_none()
        );
    }
    images::expect_text(
        peer_cache
            .obtain_representation(image, Thumbnail, &cancel)
            .await?,
        "PeerCache/v/thumbnail",
    )?;
    assert_digest(&mut peer_cache.obtain(&file, &cancel).await?)?;
    let late = "z".repeat(26);
    let (old_result, ()) = tokio::try_join!(
        async {
            Check::Ok(
                current_cache
                    .obtain_representation(&late, Preview, &cancel)
                    .await,
            )
        },
        async {
            images::signal(client, base, "stale-image").await?;
            restored
                .activate(&site, USER, "original-fixture-Cache")
                .await?;
            images::signal(client, base, "release-image").await
        },
    )?;
    assert!(old_result.is_err());
    assert!(current_cache.open(&file).await.is_err());
    let replacement = connection(client, &restored, &site).await?;
    let replacement_cache = replacement.original_cache(&restored).await?;
    assert!(
        replacement_cache
            .open_representation(&late, Preview)
            .await?
            .is_none()
    );
    images::expect_text(
        replacement_cache
            .obtain_representation(&late, Preview, &cancel)
            .await?,
        "Cache/z/preview",
    )?;
    assert_digest(
        &mut replacement_cache
            .open(&file)
            .await?
            .ok_or("same user lost file")?,
    )?;
    assert_digest(
        &mut replacement_cache
            .open(image)
            .await?
            .ok_or("same user lost image original")?,
    )?;
    for representation in [Thumbnail, Preview] {
        assert!(
            current_cache
                .open_representation(image, representation)
                .await
                .is_err()
        );
    }
    images::expect_text(
        replacement_cache
            .open_representation(image, Thumbnail)
            .await?
            .ok_or("same user lost thumbnail")?,
        "Cache/v/thumbnail",
    )?;
    let borrowed_preview = replacement_cache
        .open_representation(image, Preview)
        .await?
        .ok_or("same user lost preview")?;
    // Keep the credential when original cleanup fails, so the same explicit sign-out can finish.
    let blocked = root
        .join("original-writers")
        .join(own_scope.file_name().ok_or("cache scope")?);
    // Acquiring the preview in the new generation left an empty reservation directory.
    fs::remove_dir(&blocked)?;
    fs::write(&blocked, "a file prevents removing the lock directory")?;
    assert_eq!(
        replacement.sign_out_on_device(&restored).await,
        Err(TransportError::HistoryStorageUnavailable)
    );
    assert_eq!(
        restored.current_account_id(&site).await?.as_deref(),
        Some(USER)
    );
    assert!(matches!(
        replacement_cache.open(&file).await,
        Err(OriginalError::History(
            crate::history::HistoryError::StaleOwner
        ))
    ));
    fs::remove_file(&blocked)?;
    assert_eq!(
        replacement.sign_out_on_device(&restored).await?,
        Removal::Removed
    );
    images::expect_text(borrowed_preview, "Cache/v/preview")?;
    restored
        .activate(&site, other_user, "original-fixture-other-user")
        .await?;
    let other = RestConnection::with_client(&site, || Ok(client.http.clone()))?
        .for_account(&restored, other_user)
        .await?;
    let other_cache = other.original_cache(&restored).await?;
    for representation in [Original, Thumbnail, Preview] {
        assert!(
            other_cache
                .open_representation(image, representation)
                .await?
                .is_none()
        );
    }
    other.sign_out_on_device(&restored).await?;
    restored
        .activate(&site, USER, "original-fixture-Cache")
        .await?;
    let fresh = connection(client, &restored, &site).await?;
    let fresh_cache = fresh.original_cache(&restored).await?;
    assert!(fresh_cache.open(&file).await?.is_none());
    for representation in [Original, Thumbnail, Preview] {
        assert!(
            fresh_cache
                .open_representation(image, representation)
                .await?
                .is_none()
        );
    }
    assert!(replacement_cache.open(&file).await.is_err());
    assert_digest(&mut peer_cache.open(&file).await?.ok_or("peer lost file")?)?;
    images::expect_text(
        peer_cache
            .open_representation(image, Thumbnail)
            .await?
            .ok_or("peer lost thumbnail")?,
        "PeerCache/v/thumbnail",
    )?;
    fresh.sign_out_on_device(&restored).await?;
    peer.sign_out_on_device(&restored).await?;
    #[cfg(target_os = "android")]
    for provider in ["NoCache", "InvalidCache"] {
        let url = format!("{base}/{provider}%20Site");
        restored
            .activate(&url, USER, &format!("original-fixture-{provider}"))
            .await?;
        let denied = connection(client, &restored, &url).await?;
        let denied_cache = denied.original_cache(&restored).await?;
        let result = denied_cache.obtain(&file, &cancel).await;
        assert!(matches!(
            (provider, result),
            ("NoCache", Err(OriginalError::DownloadDisabled))
                | ("InvalidCache", Err(OriginalError::Policy(_)))
        ));
        assert!(denied_cache.open(&file).await?.is_none());
        if provider == "NoCache" {
            images::expect_text(
                denied_cache
                    .obtain_representation(&file, Thumbnail, &cancel)
                    .await?,
                "NoCache/a/thumbnail",
            )?;
        }
        denied.sign_out_on_device(&restored).await?;
    }
    Ok(())
}
