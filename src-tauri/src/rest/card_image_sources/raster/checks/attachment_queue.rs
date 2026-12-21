use super::*;
use std::sync::Arc;

#[jni::jni_mangle("muxx.ummka.HttpCheckInstrumentation")]
pub fn check_attachment_queue<'local>(
    mut env: jni::EnvUnowned<'local>,
    _: jni::objects::JObject<'local>,
    directory: jni::objects::JString<'local>,
) {
    env.with_env(|env| {
        let directory = directory.try_to_string(env)?;
        if let Err(error) = tauri::async_runtime::block_on(check_queue(Path::new(&directory))) {
            env.throw_new(
                jni::jni_str!("java/lang/AssertionError"),
                jni::strings::JNIString::from(error.to_string()),
            )?;
        }
        Ok::<(), jni::errors::Error>(())
    })
    .resolve::<jni::errors::ThrowRuntimeExAndDefault>();
}

async fn check_queue(directory: &Path) -> Check<()> {
    let readers = pdf::ImageReaders::default();
    let first = readers.acquire();
    let batch = Arc::downgrade(&first);
    assert!(!Arc::ptr_eq(
        &first,
        &pdf::ImageReaders::default().acquire()
    ));

    // Cancel with the pipe reader waiting for EOF. The detached worker must
    // retain both the decoder permit and the binding until we close the pipe.
    let source = private_descriptor(directory, THUMB)?;
    let (written, draining) = tokio::sync::oneshot::channel();
    let (release, hold) = std::sync::mpsc::channel();
    let active = CancellationToken::new();
    let worker = tokio::spawn(pdf::decode_image(active.clone(), move || {
        first.read_frame(source, 100, 100, || {
            written.send(()).unwrap();
            hold.recv_timeout(std::time::Duration::from_secs(10))
                .unwrap();
        })
    }));
    draining.await?;
    active.cancel();
    assert_eq!(worker.await?, Err(PdfError::Closed));
    assert_eq!(batch.strong_count(), 1);

    let decode = |bytes: &[u8], cancel| {
        let reader = readers.acquire();
        let file = private_descriptor(directory, bytes).unwrap();
        pdf::decode_image(cancel, move || reader.read(file, 100, 100))
    };
    let leave = CancellationToken::new();
    let waiter = decode(THUMB, leave.clone());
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
    let (png, jpeg, invalid, recovered, ()) = tokio::join!(
        biased;
        decode(THUMB, CancellationToken::new()),
        decode(PREVIEW, CancellationToken::new()),
        decode(b"not a PNG", CancellationToken::new()),
        decode(THUMB, CancellationToken::new()),
        async { release.send(()).unwrap() }
    );
    let png = png.map_err(CardImageRasterError::from)?;
    let jpeg = jpeg.map_err(CardImageRasterError::from)?;
    assert_eq!(&png[..8], &[4, 0, 0, 0, 2, 0, 0, 0]);
    assert_eq!(&jpeg[..8], &[48, 0, 0, 0, 32, 0, 0, 0]);
    assert_eq!(invalid, Err(PdfError::Invalid));
    assert_eq!(recovered, Ok(png));
    assert!(batch.upgrade().is_none());
    Ok(())
}
