use super::PdfError;
use std::sync::{Arc, LazyLock};
use tokio::sync::Semaphore;
use tokio_util::sync::CancellationToken;

// One system image decode at a time, including detached workers finishing a frame.
static DECODER: LazyLock<Arc<Semaphore>> = LazyLock::new(|| Arc::new(Semaphore::new(1)));

pub(crate) async fn decode_image<T: Send + 'static>(
    cancel: CancellationToken,
    decode: impl FnOnce() -> Result<T, PdfError> + Send + 'static,
) -> Result<T, PdfError> {
    decode_in(DECODER.clone(), cancel, decode).await
}

async fn decode_in<T: Send + 'static>(
    queue: Arc<Semaphore>,
    cancel: CancellationToken,
    decode: impl FnOnce() -> Result<T, PdfError> + Send + 'static,
) -> Result<T, PdfError> {
    let owner = cancel.clone();
    let work = async move {
        let permit = queue.acquire_owned().await.map_err(|_| PdfError::Closed)?;
        tauri::async_runtime::spawn_blocking(move || {
            let _permit = permit;
            if owner.is_cancelled() {
                return Err(PdfError::Closed);
            }
            decode()
        })
        .await
        .map_err(|_| PdfError::Storage)?
    };
    tokio::select! {
        biased;
        _ = cancel.cancelled() => Err(PdfError::Closed),
        result = work => result,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_cancelled_worker_keeps_its_slot_and_a_cancelled_waiter_never_decodes() {
        let slot = Arc::new(Semaphore::new(1));
        let owner = CancellationToken::new();
        let (entered, active) = tokio::sync::oneshot::channel();
        let (release, hold) = std::sync::mpsc::channel();
        let first = decode_in(slot.clone(), owner.clone(), move || {
            entered.send(()).unwrap();
            hold.recv().unwrap();
            Ok(100)
        });
        let first = tokio::spawn(first);
        active.await.unwrap();
        owner.cancel();
        assert_eq!(first.await.unwrap(), Err(PdfError::Closed));
        assert_eq!(slot.available_permits(), 0);
        let leave = CancellationToken::new();
        let second = decode_in(slot.clone(), leave.clone(), || -> Result<(), _> {
            panic!("cancelled waiter reached decoder")
        });
        tokio::pin!(second);
        tokio::select! {
            biased;
            _ = &mut second => panic!("running worker lost permit"),
            _ = std::future::ready(()) => {}
        }
        leave.cancel();
        assert_eq!(second.await, Err(PdfError::Closed));

        release.send(()).unwrap();
        assert_eq!(
            decode_in(slot, CancellationToken::new(), || Ok(27)).await,
            Ok(27)
        );
    }
}
