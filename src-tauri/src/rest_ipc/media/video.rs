//! Revocable media URLs. The player gets bounded byte ranges, never a path or a bearer token.
#[cfg(target_os = "linux")]
mod loopback;

use super::{
    AttachmentOperation, Document, Error, MediaAction, authorize_attachment, selected_source,
};
use crate::{
    history::{AttachmentFormat, AttachmentRequest, DocumentAccess, VideoType},
    rest::video::{BLOCK, VIDEO_TIMEOUT, VideoBlock},
    rest_ipc::{Session, session},
    sessions::AccountSessions,
};
use std::sync::{
    Arc, OnceLock,
    atomic::{AtomicBool, Ordering},
};
use tauri::{
    Manager, ResourceId, Runtime, Webview,
    http::{Response, StatusCode as S, header},
};
use tokio::io::{AsyncReadExt, AsyncSeekExt};
use tokio::sync::OnceCell;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum VideoFailure {
    WholeFile,
    Network,
    Unknown,
}

impl From<crate::native_http::TransportError> for VideoFailure {
    fn from(error: crate::native_http::TransportError) -> Self {
        use crate::native_http::TransportError;
        match error {
            TransportError::RangeUnsupported => Self::WholeFile,
            TransportError::Network => Self::Network,
            _ => Self::Unknown,
        }
    }
}

enum Source {
    Remote(String),
    Cached(tokio::sync::Mutex<tokio::fs::File>),
    Draft(Document),
}
// Keep one range for small adjacent reads. An older in-flight request may finish
// independently after seeking replaces this slot.
#[derive(Default)]
struct BlockSlot {
    start: u64,
    data: Arc<OnceCell<VideoBlock>>,
}

impl From<VideoBlock> for BlockSlot {
    fn from(block: VideoBlock) -> Self {
        Self {
            start: block.start,
            data: Arc::new(OnceCell::new_with(Some(block))),
        }
    }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct VideoStatus {
    pub(super) failure: Option<VideoFailure>,
    pub(super) reading_range: bool,
}

pub(super) struct Video {
    key: Uuid,
    mime: VideoType,
    size: u64,
    source: Source,
    access: Option<(AttachmentRequest, DocumentAccess)>,
    lifetime: CancellationToken,
    failure: OnceLock<VideoFailure>,
    remote_reads: tokio::sync::RwLock<()>,
    block: tokio::sync::Mutex<BlockSlot>,
}

async fn draft_block(doc: &Document, start: u64) -> Result<VideoBlock, Error> {
    let mut file = doc.open_at(start).await.map_err(|_| Error::Unavailable)?;
    let remaining = file.length.ok_or(Error::Unavailable)?;
    let total = start.checked_add(remaining).ok_or(Error::Unavailable)?;
    let mut bytes = vec![0; remaining.min(BLOCK) as usize];
    file.read_exact(&mut bytes)
        .await
        .map_err(|_| Error::Unavailable)?;
    Ok(VideoBlock {
        start,
        total,
        bytes,
    })
}

impl Video {
    // Shared guards allow overlapping reads and drop even when a seek is cancelled.
    pub(super) fn status(&self) -> VideoStatus {
        VideoStatus {
            failure: self.failure.get().copied(),
            reading_range: self.remote_reads.try_write().is_err(),
        }
    }

    async fn published(
        owner: &Session,
        accounts: &AccountSessions,
        file: VideoFile,
        action: &AttachmentOperation,
        mobile_policy: bool,
        reading_range: &AtomicBool,
    ) -> Result<Self, Error> {
        let VideoFile {
            post_id: post,
            file_id: file,
            mime,
            online,
            ..
        } = file;
        let access = authorize_attachment(
            owner,
            accounts,
            post,
            &file,
            online,
            action,
            AttachmentFormat::Video(mime),
        )
        .await?;
        let cache = owner
            .http
            .original_cache(accounts)
            .await
            .map_err(|_| Error::Unavailable)?;
        let local = cache.open(&file).await.map_err(|_| Error::Unavailable)?;
        let (source, size, first) = if let Some(local) = local {
            let size = local.metadata().map_err(|_| Error::Unavailable)?.len();
            (
                Source::Cached(tokio::sync::Mutex::new(tokio::fs::File::from_std(local))),
                size,
                None,
            )
        } else {
            if !online {
                return Err(Error::Unavailable);
            }
            if mobile_policy
                && !owner
                    .http
                    .mobile_file_download_allowed(&action.cancel)
                    .await
                    .map_err(|_| Error::Unavailable)?
            {
                return Err(Error::Disabled);
            }
            reading_range.store(true, Ordering::Relaxed);
            let block = owner
                .http
                .video_block(&file, 0)
                .await
                .map_err(|err| Error::Video(err.into()))?;
            let size = block.total;
            (Source::Remote(file), size, Some(block))
        };
        Ok(Self {
            key: Uuid::new_v4(),
            mime,
            size,
            source,
            access: Some(access),
            lifetime: action.cancel.child_token(),
            failure: OnceLock::new(),
            remote_reads: Default::default(),
            block: tokio::sync::Mutex::new(first.map(BlockSlot::from).unwrap_or_default()),
        })
    }

    async fn load_block(
        &self,
        owner: &Session,
        accounts: &AccountSessions,
        start: u64,
    ) -> Result<VideoBlock, S> {
        let size = BLOCK.min(self.size - start) as usize;
        let bytes = match &self.source {
            Source::Remote(id) => {
                let _reading = self.remote_reads.read().await;
                self.check_access(owner, accounts).await?;
                return owner.http.video_block(id, start).await.map_err(|error| {
                    let _ = self.failure.set(error.into());
                    S::BAD_GATEWAY
                });
            }
            Source::Cached(file) => {
                let mut file = file.lock().await;
                file.seek(std::io::SeekFrom::Start(start))
                    .await
                    .map_err(|_| S::GONE)?;
                let mut bytes = vec![0; size];
                file.read_exact(&mut bytes).await.map_err(|_| S::GONE)?;
                bytes
            }
            Source::Draft(document) => {
                return draft_block(document, start).await.map_err(|_| S::GONE);
            }
        };
        Ok(VideoBlock {
            start,
            total: self.size,
            bytes,
        })
    }

    #[cfg(any(test, not(target_os = "linux")))]
    pub(super) async fn read(
        &self,
        owner: &Session,
        accounts: &AccountSessions,
        requested: Option<&str>,
        head: bool,
    ) -> Result<Response<Vec<u8>>, S> {
        if self.size == 0 {
            return Err(S::UNPROCESSABLE_ENTITY);
        }
        let Some((start, end)) = interval(requested, self.size) else {
            return Ok(Response::builder()
                .status(S::RANGE_NOT_SATISFIABLE)
                .header(header::CONTENT_RANGE, format!("bytes */{}", self.size))
                .header(header::CACHE_CONTROL, "no-store")
                .body(Vec::new())
                .unwrap());
        };
        if !head && requested.is_none() && self.size > BLOCK {
            return Err(S::BAD_REQUEST);
        }
        let end = if head {
            end
        } else {
            end.min(start.saturating_add(BLOCK - 1))
        };
        let bytes = self.read_bytes(owner, accounts, start, end, head).await?;
        Ok(self
            .headers(start, end, requested.is_some())
            .body(bytes)
            .unwrap())
    }

    async fn read_bytes(
        &self,
        owner: &Session,
        accounts: &AccountSessions,
        start: u64,
        end: u64,
        head: bool,
    ) -> Result<Vec<u8>, S> {
        let result = if head {
            Ok(Vec::new())
        } else {
            self.read_interval(owner, accounts, start, end).await
        };
        // A pending transfer can fail while the message changes. Confirm access
        // before reporting either its bytes or its transport error.
        self.check_access(owner, accounts).await?;
        result
    }

    async fn read_interval(
        &self,
        owner: &Session,
        accounts: &AccountSessions,
        start: u64,
        end: u64,
    ) -> Result<Vec<u8>, S> {
        let mut bytes = Vec::new();
        let mut cursor = start;
        while cursor <= end {
            let base = cursor / BLOCK * BLOCK;
            let data = {
                let mut slot = self.block.lock().await;
                if slot.start != base {
                    *slot = BlockSlot {
                        start: base,
                        ..BlockSlot::default()
                    };
                }
                slot.data.clone()
            };
            let block = data
                .get_or_try_init(|| self.load_block(owner, accounts, base))
                .await?;
            if block.total != self.size {
                return Err(S::CONFLICT);
            }
            let offset = (cursor - base) as usize;
            let count = (end - cursor + 1).min((block.bytes.len() - offset) as u64) as usize;
            bytes.extend_from_slice(&block.bytes[offset..offset + count]);
            cursor += count as u64;
        }
        Ok(bytes)
    }

    async fn check_access(&self, owner: &Session, accounts: &AccountSessions) -> Result<(), S> {
        if let Some((request, access)) = &self.access {
            let request = request.clone();
            let grant = access.clone();
            if !owner
                .with_history(accounts, move |history| {
                    history.video_access_is_current(&request, &grant)
                })
                .await
                .unwrap_or(false)
            {
                return Err(S::FORBIDDEN);
            }
        }
        Ok(())
    }

    fn headers(&self, start: u64, end: u64, partial: bool) -> tauri::http::response::Builder {
        let mut response = Response::builder()
            .header(header::CONTENT_TYPE, self.mime.mime())
            .header(header::ACCEPT_RANGES, "bytes")
            .header(header::CONTENT_LENGTH, end - start + 1)
            .header(header::CACHE_CONTROL, "no-store")
            .header("X-Content-Type-Options", "nosniff");
        if partial {
            response = response.status(S::PARTIAL_CONTENT).header(
                header::CONTENT_RANGE,
                format!("bytes {start}-{end}/{}", self.size),
            );
        }
        response
    }
}

fn interval(range: Option<&str>, size: u64) -> Option<(u64, u64)> {
    let last = size.checked_sub(1)?;
    let Some(range) = range else {
        return Some((0, last));
    };
    let (a, b) = range.strip_prefix("bytes=")?.split_once('-')?;
    if a.is_empty() {
        let suffix = b.parse::<u64>().ok()?;
        return (suffix > 0).then_some((size.saturating_sub(suffix), last));
    }
    let start = a.parse::<u64>().ok()?;
    let end = if b.is_empty() {
        last
    } else {
        last.min(b.parse().ok()?)
    };
    (start <= end).then_some((start, end))
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct VideoFile {
    post_id: Option<String>,
    file_id: String,
    mime: VideoType,
    online: bool,
    workspace: Option<ResourceId>,
    timeout_ms: Option<u64>,
}

#[derive(serde::Serialize)]
pub(crate) struct VideoGrant {
    pub(super) url: String,
    local: bool,
}

#[tauri::command]
pub(crate) async fn open_message_video<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    operation: ResourceId,
    file: VideoFile,
) -> Result<VideoGrant, Error> {
    open_video(webview, rid, operation, file, cfg!(target_os = "android")).await
}

pub(super) async fn open_video<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    operation: ResourceId,
    file: VideoFile,
    mobile_policy: bool,
) -> Result<VideoGrant, Error> {
    if webview.label() != "main" {
        return Err(Error::Unavailable);
    }
    let owner = session(&webview, rid).map_err(|_| Error::Unavailable)?;
    let action = owner
        .open_resources()
        .map_err(|_| Error::Cancelled)?
        .get::<MediaAction>(operation)
        .map_err(|_| Error::Cancelled)?;
    let budget = file
        .timeout_ms
        .map(std::time::Duration::from_millis)
        .unwrap_or(VIDEO_TIMEOUT)
        .min(VIDEO_TIMEOUT);
    let reading_range = AtomicBool::new(false);
    let prepare = async {
        if let Some(workspace) = file.workspace {
            let id = file.file_id.parse().map_err(|_| Error::Unavailable)?;
            let (source, lifetime) = selected_source(&owner, workspace, id)?;
            let info = source.info();
            if !file
                .mime
                .matches(info.mime_type.as_deref(), None, Some(&info.name))
            {
                return Err(Error::Unavailable);
            }
            let first = tokio::select! {
                biased;
                _ = lifetime.cancelled() => return Err(Error::Cancelled),
                block = draft_block(&source, 0) => block?,
            };
            Ok(Video {
                key: Uuid::new_v4(),
                mime: file.mime,
                size: first.total,
                source: Source::Draft(source),
                access: None,
                lifetime,
                failure: OnceLock::new(),
                remote_reads: Default::default(),
                block: tokio::sync::Mutex::new(first.into()),
            })
        } else {
            let accounts = webview.state::<AccountSessions>();
            Video::published(
                &owner,
                &accounts,
                file,
                &action.operation,
                mobile_policy,
                &reading_range,
            )
            .await
        }
    };
    let video = tokio::select! {
        biased;
        _ = action.operation.cancel.cancelled() => return Err(Error::Cancelled),
        result = tokio::time::timeout(budget, prepare) => result.map_err(|_| if reading_range.load(Ordering::Relaxed) { Error::Video(VideoFailure::Network) } else { Error::Unavailable })??,
    };
    let local = !matches!(video.source, Source::Remote(_));
    let path = format!("/{rid}/{operation}/{}", video.key);
    #[cfg(target_os = "linux")]
    let listener = loopback::Listener::bind()
        .await
        .map_err(|_| Error::Unavailable)?;
    action.video.set(video).map_err(|_| Error::Unavailable)?;
    #[cfg(target_os = "linux")]
    let url = listener.serve(
        path,
        owner,
        action,
        webview.state::<AccountSessions>().inner().clone(),
    );
    #[cfg(target_os = "android")]
    let url = format!("http://ummka-video.localhost{path}");
    #[cfg(not(any(target_os = "android", target_os = "linux")))]
    let url = format!("ummka-video://localhost{path}");
    Ok(VideoGrant { url, local })
}

fn fail(status: S) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header(header::CACHE_CONTROL, "no-store")
        .body(Vec::new())
        .unwrap()
}

#[cfg(not(target_os = "linux"))]
pub(crate) fn serve<R: Runtime>(
    ctx: tauri::UriSchemeContext<'_, R>,
    request: tauri::http::Request<Vec<u8>>,
    responder: tauri::UriSchemeResponder,
) {
    let target = (|| {
        if ctx.webview_label() != "main"
            || !matches!(request.method().as_str(), "GET" | "HEAD")
            || request.uri().query().is_some()
        {
            return None;
        }
        let (rid, id, key) =
            crate::rest_ipc::image_resource::address(request.uri().path().strip_prefix('/')?)?;
        let view = ctx.app_handle().get_webview_window(ctx.webview_label())?;
        let owner = session(view.as_ref(), rid).ok()?;
        let action = owner.open_resources().ok()?.get::<MediaAction>(id).ok()?;
        (action.video.get()?.key == key).then_some((owner, action))
    })();
    let Some((owner, action)) = target else {
        responder.respond(fail(S::FORBIDDEN));
        return;
    };
    let accounts = ctx.app_handle().state::<AccountSessions>().inner().clone();
    #[cfg(target_os = "macos")]
    let app = ctx.app_handle().clone();
    tauri::async_runtime::spawn(async move {
        let video = action.video.get().unwrap();
        let range = request
            .headers()
            .get(header::RANGE)
            .map(|h| h.to_str().unwrap_or(""));
        let read = video.read(&owner, &accounts, range, request.method() == "HEAD");
        let response = tokio::select! {biased; _=action.operation.cancel.cancelled()=>Err(S::FORBIDDEN),_=video.lifetime.cancelled()=>Err(S::FORBIDDEN), result=read=>result};
        let deliver = move || {
            let generation = owner.http.hold_image_delivery();
            let resources = owner.open_resources();
            let live = generation.is_some()
                && resources.is_ok()
                && !action.operation.cancel.is_cancelled()
                && !action.video.get().unwrap().lifetime.is_cancelled();
            responder.respond(if live {
                response.unwrap_or_else(fail)
            } else {
                fail(S::FORBIDDEN)
            });
        };
        #[cfg(target_os = "macos")]
        let _ = app.run_on_main_thread(deliver);
        #[cfg(not(target_os = "macos"))]
        deliver();
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn player_ranges_clip_at_eof_and_reject_invalid_seeks() {
        for (range, expected) in [
            (None, Some((0, 8))),
            (Some("bytes=0-1"), Some((0, 1))),
            (Some("bytes=6-"), Some((6, 8))),
            (Some("bytes=4-99"), Some((4, 8))),
            (Some("bytes=-3"), Some((6, 8))),
            (Some("bytes=9-"), None),
            (Some("bytes=-0"), None),
            (Some("bytes=1-0"), None),
            (Some("bytes=0-1,3-4"), None),
        ] {
            assert_eq!(interval(range, 9), expected);
        }
    }
}
