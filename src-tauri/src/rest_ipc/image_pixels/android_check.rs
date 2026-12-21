use super::*;
use crate::{rest::RestConnection, rest_ipc::exchange::Session};
use std::sync::Arc;

pub(crate) async fn check_queue(
    source_file: impl Fn(&[u8]) -> std::io::Result<std::fs::File>,
    thumb: &[u8],
    preview: &[u8],
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    let owner = Session::new(RestConnection::new("https://chat.example.test")?);
    let other = Session::new(RestConnection::new("https://chat.example.test")?);
    let first = owner.image_readers.acquire();
    let batch = Arc::downgrade(&first);

    // Cancel with the pipe reader waiting for EOF. The detached worker must
    // retain both the decoder permit and the binding until we close the pipe.
    let source = source_file(thumb)?;
    let (written, draining) = tokio::sync::oneshot::channel();
    let mut written = Some(written);
    let (release, hold) = std::sync::mpsc::channel();
    let active = CancellationToken::new();
    let worker = tokio::spawn(pdf::decode_image(active.clone(), move || {
        first.read_frame(source, 100, 100, &CancellationToken::new(), || {
            written.take().unwrap().send(()).unwrap();
            hold.recv_timeout(std::time::Duration::from_secs(10))
                .unwrap();
        })
    }));
    draining.await?;
    active.cancel();
    assert_eq!(worker.await?, Err(PdfError::Closed));
    assert_eq!(batch.strong_count(), 1);

    let decode = |bytes: &[u8], cancel| {
        decode_attachment(&owner, source_file(bytes).unwrap(), 100, 100, cancel)
    };
    let leave = CancellationToken::new();
    let waiter = decode(thumb, leave.clone());
    tokio::pin!(waiter);
    tokio::select! {
        biased;
        _ = &mut waiter => panic!("worker lost the decoder permit"),
        _ = std::future::ready(()) => {}
    }
    leave.cancel();
    assert_eq!(waiter.await, Err(PdfError::Closed));
    assert_eq!(batch.strong_count(), 1);

    // Poll in FIFO order before releasing the first writer. There is no
    // extra reader owner keeping the batch alive on behalf of the test.
    let (png, second, jpeg, third, invalid, recovered, ()) = tokio::join!(
        biased;
        decode(thumb, CancellationToken::new()),
        decode_attachment(&other, source_file(thumb)?, 100, 100, CancellationToken::new()),
        decode(preview, CancellationToken::new()),
        decode_attachment(&other, source_file(preview)?, 100, 100, CancellationToken::new()),
        decode(b"not a PNG", CancellationToken::new()),
        decode(thumb, CancellationToken::new()),
        async { release.send(()).unwrap() }
    );
    assert_eq!(png, second);
    assert_eq!(jpeg, third);
    let png = png.unwrap();
    let jpeg = jpeg.unwrap();
    assert_eq!(&png[..8], &[4, 0, 0, 0, 2, 0, 0, 0]);
    assert_eq!(&jpeg[..8], &[48, 0, 0, 0, 32, 0, 0, 0]);
    assert_eq!(invalid, Err(PdfError::Invalid));
    assert_eq!(recovered, Ok(png));
    assert!(batch.upgrade().is_none());
    Ok(())
}
