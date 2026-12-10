use crate::device_document::SelectedDocument;
use std::{fs::File, path::Path, sync::Arc};
use tauri::http::StatusCode as S;
use tokio::io::AsyncReadExt;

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
