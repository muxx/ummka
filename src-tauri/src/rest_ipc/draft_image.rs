use crate::{device_document::SelectedDocument, pdf};
use std::{fs::File, path::Path, sync::Arc};
use tauri::http::StatusCode as S;
use tokio::io::AsyncReadExt;
use tokio_util::sync::CancellationToken;

// Match the bounded image inputs accepted from message cards.
const MAX_BYTES: u64 = 16 * 1024 * 1024;
const THUMBNAIL: i32 = 128;

pub(super) async fn seekable(
    source: &Arc<SelectedDocument>,
    cache_dir: &Path,
    limit: u64,
) -> Result<File, S> {
    if source.info().size.is_some_and(|size| size > limit) {
        return Err(S::PAYLOAD_TOO_LARGE);
    }
    let input = source.open().await.map_err(|_| S::GONE)?;
    let dir = cache_dir.to_owned();
    // Android providers can expose a pipe or a subregion. Feed the sandbox decoder
    // the same selected byte range as the uploader, in an unlinked, read-only file.
    let (reader, writer) = tokio::task::spawn_blocking(move || {
        std::fs::create_dir_all(&dir)?;
        let temporary = tempfile::NamedTempFile::new_in(dir)?;
        let reader = File::open(temporary.path())?;
        let (writer, path) = temporary.into_parts();
        path.close()?;
        Ok::<_, std::io::Error>((reader, writer))
    })
    .await
    .map_err(|_| S::INTERNAL_SERVER_ERROR)?
    .map_err(|_| S::INTERNAL_SERVER_ERROR)?;
    let mut writer = tokio::fs::File::from_std(writer);
    let len = tokio::io::copy(&mut input.take(limit + 1), &mut writer)
        .await
        .map_err(|_| S::GONE)?;
    if len > limit {
        return Err(S::PAYLOAD_TOO_LARGE);
    }
    tokio::io::AsyncWriteExt::flush(&mut writer)
        .await
        .map_err(|_| S::INTERNAL_SERVER_ERROR)?;
    drop(writer);
    Ok(reader)
}

pub(super) async fn raster(
    source: &Arc<SelectedDocument>,
    cache_dir: &Path,
    cancel: &CancellationToken,
    preview: bool,
) -> Result<(u32, u32, Vec<u8>), S> {
    let reader = seekable(source, cache_dir, MAX_BYTES).await?;
    let limit = if preview { 1536 } else { THUMBNAIL };
    let frame = pdf::decode_image(cancel.clone(), move || {
        pdf::card_image_pixels(reader, limit, limit)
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
        File::create(&path).unwrap().set_len(MAX_BYTES + 1).unwrap();
        let doc = SelectedDocument::from_panel_url(NSURL::from_file_path(&path).unwrap())
            .await
            .unwrap();
        assert_eq!(
            raster(&doc, dir.path(), &CancellationToken::new(), false).await,
            Err(S::PAYLOAD_TOO_LARGE)
        );
        assert_eq!(doc.open().await.unwrap().length, Some(MAX_BYTES + 1));
    }
}
