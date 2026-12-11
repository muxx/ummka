use super::{CheckResult, NativeAuthentication, assert_digest};
use crate::rest::{
    TransportError,
    file_transfer::{
        FileRepresentation::{Preview, Thumbnail},
        FileTransferError,
    },
    original_cache::{OriginalCache, OriginalError},
};
use reqwest::{Method, Request};
use std::{fs::File, io::Read};
use tokio_util::sync::CancellationToken;

pub(super) const IMAGE: &str = "vvvvvvvvvvvvvvvvvvvvvvvvvv";

pub(super) async fn signal(http: &NativeAuthentication, base: &str, name: &str) -> CheckResult {
    let target = format!("{base}/cached-original-check/{name}").parse()?;
    http.http
        .send(Request::new(Method::GET, target))
        .await?
        .error_for_status()?;
    Ok(())
}

pub(super) fn expect_text(mut file: File, expected: &str) -> CheckResult {
    let mut text = String::new();
    file.read_to_string(&mut text)?;
    assert_eq!(text, expected);
    Ok(())
}

pub(super) async fn check(
    http: &NativeAuthentication,
    base: &str,
    cache: &OriginalCache<'_>,
) -> CheckResult {
    let cancel = CancellationToken::new();
    let abort = CancellationToken::new();
    let (outcome, observed) =
        tokio::join!(cache.obtain_representation(IMAGE, Preview, &abort), async {
            let _stop = abort.clone().drop_guard();
            signal(http, base, "image-held").await?;
            assert!(cache.open_representation(IMAGE, Preview).await?.is_none());
            let stop_waiter = CancellationToken::new();
            let waiting = cache.obtain_representation(IMAGE, Preview, &stop_waiter);
            tokio::pin!(waiting);
            tokio::select! {
                biased;
                _ = &mut waiting => panic!("second preview did not wait for the transfer"),
                _ = std::future::ready(()) => stop_waiter.cancel(),
            }
            assert!(matches!(waiting.await, Err(OriginalError::Cancelled)));
            let (original, thumbnail) = tokio::join!(
                cache.obtain(IMAGE, &cancel),
                cache.obtain_representation(IMAGE, Thumbnail, &cancel)
            );
            assert_digest(&mut original?)?;
            expect_text(thumbnail?, "Cache/v/thumbnail")?;
            assert!(cache.open_representation(IMAGE, Preview).await?.is_none());
            expect_text(
                cache
                    .open_display_representation(IMAGE, Preview)
                    .await?
                    .ok_or("missing cached thumbnail")?
                    .1,
                "Cache/v/thumbnail",
            )?;
            let queued = cache.obtain_representation(IMAGE, Preview, &cancel);
            tokio::pin!(queued);
            tokio::select! {
                biased;
                _ = &mut queued => panic!("a second transfer started before cancellation"),
                _ = std::future::ready(()) => abort.cancel(),
            }
            expect_text(queued.await?, "Cache/v/preview")?;
            CheckResult::Ok(())
        });
    observed?;
    assert!(matches!(
        outcome,
        Err(OriginalError::Transfer(FileTransferError::Transport(
            TransportError::OperationInterrupted
        )))
    ));
    let (left, right) = tokio::join!(
        cache.obtain_representation(IMAGE, Preview, &cancel),
        cache.obtain_representation(IMAGE, Preview, &cancel),
    );
    expect_text(
        cache
            .open_display_representation(IMAGE, Preview)
            .await?
            .ok_or("missing cached preview")?
            .1,
        "Cache/v/preview",
    )?;
    expect_text(left?, "Cache/v/preview")?;
    expect_text(right?, "Cache/v/preview")?;
    for (representation, text) in [
        (Thumbnail, "Cache/v/thumbnail"),
        (Preview, "Cache/v/preview"),
    ] {
        expect_text(
            cache
                .obtain_representation(IMAGE, representation, &cancel)
                .await?,
            text,
        )?;
    }
    assert_digest(&mut cache.obtain(IMAGE, &cancel).await?)?;

    for (id, text) in [("b".repeat(26), ""), ("s".repeat(26), "same image")] {
        for representation in [Thumbnail, Preview] {
            assert!(
                cache
                    .open_representation(&id, representation)
                    .await?
                    .is_none()
            );
            expect_text(
                cache
                    .obtain_representation(&id, representation, &cancel)
                    .await?,
                text,
            )?;
        }
    }
    for (ch, status) in [('d', 403), ('n', 400)] {
        let id = ch.to_string().repeat(26);
        cache.obtain_representation(&id, Thumbnail, &cancel).await?;
        let denied = cache.obtain_representation(&id, Preview, &cancel).await;
        assert!(
            matches!(denied, Err(OriginalError::Transfer(FileTransferError::Server {error, ..})) if error.status_code == status)
        );
        assert!(cache.open_representation(&id, Preview).await?.is_none());
        let display = cache.open_display_representation(&id, Preview).await?;
        if status == 403 {
            assert!(display.is_none());
            assert!(cache.open_representation(&id, Thumbnail).await?.is_none());
            expect_text(
                cache.obtain_representation(&id, Thumbnail, &cancel).await?,
                "Cache/d/thumbnail",
            )?;
        } else {
            expect_text(display.ok_or("missing thumbnail")?.1, "Cache/n/thumbnail")?;
        }
    }
    let cut = "e".repeat(26);
    assert!(
        cache
            .obtain_representation(&cut, Preview, &cancel)
            .await
            .is_err()
    );
    assert!(cache.open_representation(&cut, Preview).await?.is_none());
    assert_digest(&mut cache.open(IMAGE).await?.ok_or("original lost")?)?;
    Ok(())
}
