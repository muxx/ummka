use super::selected_file::seekable;
use crate::{device_document::SelectedDocument, pdf};
use std::{path::Path, sync::Arc};
use tauri::http::StatusCode as S;
use tokio_util::sync::CancellationToken;

// Match the bounded image inputs accepted from message cards.
const MAX_BYTES: u64 = 16 * 1024 * 1024;
const THUMBNAIL: i32 = 128;

#[cfg(all(test, target_os = "linux"))]
tokio::task_local! {
    pub(super) static AFTER_ORIGINAL: Arc<dyn Fn(&pdf::CardFrame) + Send + Sync>;
}

pub(super) async fn raster(
    source: &Arc<SelectedDocument>,
    cache_dir: &Path,
    cancel: &CancellationToken,
    preview: bool,
    render: impl FnOnce(std::fs::File, i32, i32) -> Result<pdf::CardFrame, pdf::PdfError>
    + Send
    + 'static,
) -> Result<(u32, u32, Vec<u8>), S> {
    let reader = seekable(source, cache_dir, MAX_BYTES).await?;
    let limit = if preview { 1536 } else { THUMBNAIL };
    #[cfg(all(test, target_os = "linux"))]
    let after_original = AFTER_ORIGINAL.try_with(Arc::clone).ok();
    let frame = pdf::decode_image(cancel.clone(), move || {
        let frame = render(reader, limit, limit)?;
        #[cfg(all(test, target_os = "linux"))]
        if let Some(notify) = after_original {
            notify(&frame);
        }
        Ok(frame)
    })
    .await
    .map_err(|_| S::UNPROCESSABLE_ENTITY)?;
    Ok((frame.width, frame.height, frame.rgba))
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;
    use objc2_foundation::NSURL;
    #[tokio::test]
    async fn oversized_photo_keeps_original_available_for_upload() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("photo.jpg");
        std::fs::File::create(&path)
            .unwrap()
            .set_len(MAX_BYTES + 1)
            .unwrap();
        let doc = SelectedDocument::from_panel_url(NSURL::from_file_path(&path).unwrap())
            .await
            .unwrap();
        assert_eq!(
            raster(
                &doc,
                dir.path(),
                &CancellationToken::new(),
                false,
                pdf::card_image_pixels
            )
            .await,
            Err(S::PAYLOAD_TOO_LARGE)
        );
        assert_eq!(doc.open().await.unwrap().length, Some(MAX_BYTES + 1));
    }
}
