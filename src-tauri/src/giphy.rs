//! GIPHY reads for the composer's GIF picker.
//!
//! The WebView's content policy admits neither GIPHY requests nor its images. The
//! host sends anonymous requests to fixed GIPHY addresses, reduces each answer to
//! what the picker shows and returns preview bytes for a local `blob:` image.
//! Requests carry the server's GIPHY key and nothing from the Mattermost account.

use crate::native_http::{BoundedBodyError, NativeHttp, TransportError, bounded_body};
use reqwest::{Method, Request, Response, StatusCode, Url, header::CONTENT_TYPE};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    future::Future,
    sync::{
        OnceLock,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};
use tauri::{Manager, Resource, ResourceId, Runtime, Webview, ipc::Response as IpcResponse};
use tokio_util::sync::CancellationToken;

const API: &str = "https://api.giphy.com/v1/gifs";
// @giphy/js-fetch-api 5.1.0 as used by Mattermost 10.10.1: limit 10 and a pg-13 rating.
const PAGE_SIZE: &str = "10";
// GIPHY's Get GIFs by ID accepts at most 100 IDs.
const MAX_IDS: usize = 100;
const RATING: &str = "pg-13";
/// Ratings at or below `RATING`. GIPHY also rates GIFs `r`.
const ALLOWED_RATINGS: [&str; 4] = ["y", "g", "pg", "pg-13"];
// GIPHY's documented limits for each endpoint:
// https://developers.giphy.com/docs/api/endpoint/
const MAX_TRENDING_OFFSET: u32 = 499;
const MAX_SEARCH_OFFSET: u32 = 4999;
const MAX_TERM_CHARS: usize = 50;
const MAX_PAGE_BYTES: usize = 1 << 20;
const MAX_PREVIEW_BYTES: usize = 8 << 20;
const MAX_URL_BYTES: usize = 2048;
const MAX_TITLE_CHARS: usize = 256;
const MAX_DIMENSION: u32 = 4096;

/// Errors never carry the key, the search term or an address.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum GiphyError {
    InvalidRequest,
    Cancelled,
    Network,
    Refused,
    Unavailable,
    InvalidResponse,
    TooLarge,
}

impl From<TransportError> for GiphyError {
    fn from(error: TransportError) -> Self {
        match error {
            TransportError::Redirect => Self::InvalidResponse,
            _ => Self::Network,
        }
    }
}

/// A GIPHY result ID: ASCII letters and digits, 1 to 64 bytes.
pub(crate) fn is_gif_id(id: &str) -> bool {
    (1..=64).contains(&id.len()) && id.bytes().all(|byte| byte.is_ascii_alphanumeric())
}

fn is_key(key: &str) -> bool {
    (1..=128).contains(&key.len())
        && key
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
}

/// A source of results. Each one shares the response checks and reduction.
enum Source<'a> {
    Trending,
    Search(&'a str),
    /// Favorites, read again by ID. The answer has no continuation.
    Ids(&'a [String]),
}

impl Source<'_> {
    /// The largest offset the endpoint accepts. A read by ID has no offset.
    fn max_offset(&self) -> u32 {
        match self {
            Self::Trending => MAX_TRENDING_OFFSET,
            Self::Search(_) => MAX_SEARCH_OFFSET,
            Self::Ids(_) => 0,
        }
    }

    fn url(&self, key: &str, offset: u32) -> Url {
        let mut url = Url::parse(API).unwrap();
        // Same parameters and order as the SDK, without its pingback analytics ID.
        let (path, term) = match self {
            Self::Trending => ("trending", None),
            Self::Search(term) => ("search", Some(*term)),
            Self::Ids(ids) => {
                // `GiphyFetch.gifs(ids)` sends only the joined IDs and the key. The
                // picker's rating applies here too, so a favorite or a pasted link
                // cannot bring back a GIF that search would not show.
                url.query_pairs_mut()
                    .append_pair("ids", &ids.join(","))
                    .append_pair("rating", RATING)
                    .append_pair("api_key", key);
                return url;
            }
        };
        url.path_segments_mut().unwrap().push(path);
        {
            let mut query = url.query_pairs_mut();
            query
                .append_pair("rating", RATING)
                .append_pair("offset", &offset.to_string())
                .append_pair("limit", PAGE_SIZE);
            if let Some(term) = term {
                query.append_pair("q", term);
            }
            query.append_pair("api_key", key);
        }
        url
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct GiphyQuery {
    key: String,
    term: String,
    offset: u32,
}

impl GiphyQuery {
    fn checked(&self) -> Result<(&str, Source<'_>, u32), GiphyError> {
        // The term reaches `q` unchanged, including an @channel filter.
        let source = if self.term.is_empty() {
            Source::Trending
        } else {
            Source::Search(&self.term)
        };
        if !is_key(&self.key)
            || self.offset > source.max_offset()
            || self.term.chars().count() > MAX_TERM_CHARS
            || self.term.chars().any(char::is_control)
        {
            return Err(GiphyError::InvalidRequest);
        }
        Ok((&self.key, source, self.offset))
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct GiphyIdsQuery {
    key: String,
    ids: Vec<String>,
}

impl GiphyIdsQuery {
    fn checked(&self) -> Result<(&str, Source<'_>), GiphyError> {
        let mut seen = std::collections::HashSet::new();
        if !is_key(&self.key)
            || !(1..=MAX_IDS).contains(&self.ids.len())
            || !self
                .ids
                .iter()
                .all(|id| is_gif_id(id) && seen.insert(id.as_str()))
        {
            return Err(GiphyError::InvalidRequest);
        }
        Ok((&self.key, Source::Ids(&self.ids)))
    }
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GiphyPreview {
    url: String,
    width: u32,
    height: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    still: Option<String>,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GiphyGif {
    id: String,
    title: String,
    /// The `fixed_height` rendition that the official picker inserts.
    url: String,
    preview: GiphyPreview,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct GiphyPage {
    results: Vec<GiphyGif>,
    next_offset: Option<u32>,
}

/// Accept only an HTTPS address on giphy.com or one of its subdomains whose text
/// can sit inside a Markdown image destination unchanged.
fn giphy_url(raw: &str) -> Option<Url> {
    if raw.len() > MAX_URL_BYTES || raw.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return None;
    }
    let url = Url::parse(raw).ok()?;
    // A domain only: an IP address has no domain.
    let host = url.domain()?;
    let giphy = host == "giphy.com" || host.ends_with(".giphy.com");
    let safe = !url
        .as_str()
        .contains(['(', ')', '<', '>', '\\', '[', ']', ' ']);
    (url.scheme() == "https"
        && url.username().is_empty()
        && url.password().is_none()
        && url.port().is_none()
        && url.fragment().is_none()
        && giphy
        && safe)
        .then_some(url)
}

fn dimension(value: Option<&Value>) -> Option<u32> {
    let number = match value? {
        Value::String(text) => text.parse::<u32>().ok()?,
        Value::Number(number) => u32::try_from(number.as_u64()?).ok()?,
        _ => return None,
    };
    (1..=MAX_DIMENSION).contains(&number).then_some(number)
}

fn rendition_url(images: &Value, name: &str) -> Option<String> {
    giphy_url(images.get(name)?.get("url")?.as_str()?).map(String::from)
}

fn title(value: Option<&Value>) -> String {
    let text = value.and_then(Value::as_str).unwrap_or_default();
    let words: Vec<&str> = text
        .split(|c: char| c.is_whitespace() || c.is_control())
        .filter(|word| !word.is_empty())
        .collect();
    words.join(" ").chars().take(MAX_TITLE_CHARS).collect()
}

/// GIPHY can ignore the requested rating or rate a GIF again later, so every
/// result must carry a rating within the picker's limit.
fn within_rating(item: &Value) -> bool {
    item.get("rating")
        .and_then(Value::as_str)
        .is_some_and(|rating| ALLOWED_RATINGS.contains(&rating))
}

fn gif(item: &Value) -> Option<GiphyGif> {
    let id = item.get("id")?.as_str()?;
    if !is_gif_id(id) || !within_rating(item) {
        return None;
    }
    let images = item.get("images")?;
    let thumbnail = images.get("fixed_width")?;
    Some(GiphyGif {
        id: id.into(),
        title: title(item.get("title")),
        url: rendition_url(images, "fixed_height")?,
        preview: GiphyPreview {
            url: rendition_url(images, "fixed_width")?,
            width: dimension(thumbnail.get("width"))?,
            height: dimension(thumbnail.get("height"))?,
            still: rendition_url(images, "fixed_width_still"),
        },
    })
}

fn count(pagination: &Value, field: &str) -> Option<u64> {
    pagination.get(field)?.as_u64()
}

/// The results of a GIPHY answer. The SDK treats a missing response ID as a
/// synthetic response, so an answer without data or a response ID is refused.
fn results(page: &Value) -> Result<&Vec<Value>, GiphyError> {
    let response_id = page
        .get("meta")
        .and_then(|meta| meta.get("response_id"))
        .and_then(Value::as_str);
    match (page.get("data").and_then(Value::as_array), response_id) {
        (Some(data), Some(id)) if !id.is_empty() => Ok(data),
        _ => Err(GiphyError::InvalidResponse),
    }
}

/// Reduce a GIPHY page to the picker's fields. Results that fail a check are
/// skipped; an answer without data, pagination or a response ID is refused.
/// The continuation stops at the endpoint's `max_offset`.
fn reduce(document: &[u8], max_offset: u32) -> Result<GiphyPage, GiphyError> {
    let page: Value = serde_json::from_slice(document).map_err(|_| GiphyError::InvalidResponse)?;
    let data = results(&page)?;
    let Some(pagination) = page.get("pagination") else {
        return Err(GiphyError::InvalidResponse);
    };
    let (Some(total), Some(returned), Some(offset)) = (
        count(pagination, "total_count"),
        count(pagination, "count"),
        count(pagination, "offset"),
    ) else {
        return Err(GiphyError::InvalidResponse);
    };
    // Like the SDK paginator, continue from offset + count until the total.
    let next = offset.saturating_add(returned);
    let next_offset =
        (returned > 0 && next < total && next <= u64::from(max_offset)).then_some(next as u32);
    Ok(GiphyPage {
        results: data.iter().filter_map(gif).collect(),
        next_offset,
    })
}

/// Reduce an answer by ID to the requested GIFs in the requested order. Pagination
/// is optional here; GIFs that GIPHY no longer returns are simply absent.
fn reduce_ids(document: &[u8], ids: &[String]) -> Result<Vec<GiphyGif>, GiphyError> {
    let page: Value = serde_json::from_slice(document).map_err(|_| GiphyError::InvalidResponse)?;
    let mut found: std::collections::HashMap<String, GiphyGif> = results(&page)?
        .iter()
        .filter_map(gif)
        .map(|gif| (gif.id.clone(), gif))
        .collect();
    Ok(ids.iter().filter_map(|id| found.remove(id)).collect())
}

fn status(response: &Response) -> Result<(), GiphyError> {
    match response.status() {
        StatusCode::OK => Ok(()),
        status if status.is_client_error() => Err(GiphyError::Refused),
        status if status.is_redirection() => Err(GiphyError::InvalidResponse),
        _ => Err(GiphyError::Unavailable),
    }
}

async fn body(mut response: Response, limit: usize) -> Result<Vec<u8>, GiphyError> {
    bounded_body(&mut response, limit)
        .await
        .map_err(|cause| match cause {
            BoundedBodyError::TooLarge => GiphyError::TooLarge,
            BoundedBodyError::Network => GiphyError::Network,
        })
}

async fn read_page(http: &NativeHttp, query: &GiphyQuery) -> Result<GiphyPage, GiphyError> {
    let (key, source, offset) = query.checked()?;
    let response = http
        .send(Request::new(Method::GET, source.url(key, offset)))
        .await?;
    status(&response)?;
    reduce(&body(response, MAX_PAGE_BYTES).await?, source.max_offset())
}

async fn read_ids(http: &NativeHttp, query: &GiphyIdsQuery) -> Result<Vec<GiphyGif>, GiphyError> {
    let (key, source) = query.checked()?;
    let response = http
        .send(Request::new(Method::GET, source.url(key, 0)))
        .await?;
    status(&response)?;
    reduce_ids(&body(response, MAX_PAGE_BYTES).await?, &query.ids)
}

fn image_signature(bytes: &[u8]) -> bool {
    bytes.starts_with(b"GIF87a")
        || bytes.starts_with(b"GIF89a")
        || bytes.starts_with(b"\x89PNG\r\n\x1a\n")
        || bytes.starts_with(b"\xff\xd8\xff")
        || (bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP")
}

async fn read_preview(http: &NativeHttp, raw: &str) -> Result<Vec<u8>, GiphyError> {
    let url = giphy_url(raw).ok_or(GiphyError::InvalidRequest)?;
    let response = http.send(Request::new(Method::GET, url)).await?;
    status(&response)?;
    let image = response
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| {
            value
                .trim_start()
                .to_ascii_lowercase()
                .starts_with("image/")
        });
    if !image {
        return Err(GiphyError::InvalidResponse);
    }
    let bytes = body(response, MAX_PREVIEW_BYTES).await?;
    if !image_signature(&bytes) {
        return Err(GiphyError::InvalidResponse);
    }
    Ok(bytes)
}

fn client() -> Result<&'static NativeHttp, GiphyError> {
    static CLIENT: OnceLock<NativeHttp> = OnceLock::new();
    if let Some(client) = CLIENT.get() {
        return Ok(client);
    }
    // No cookie store, Referer, credentials or redirects; independent of every account.
    let built =
        NativeHttp::with_policy(|builder| builder.referer(false).timeout(Duration::from_secs(30)))?;
    Ok(CLIENT.get_or_init(|| built))
}

#[derive(Default)]
struct GiphyOperation {
    cancel: CancellationToken,
    started: AtomicBool,
}

impl Resource for GiphyOperation {}

async fn until_cancelled<T>(
    cancel: &CancellationToken,
    work: impl Future<Output = Result<T, GiphyError>>,
) -> Result<T, GiphyError> {
    tokio::select! {
        biased;
        () = cancel.cancelled() => Err(GiphyError::Cancelled),
        result = work => result,
    }
}

async fn run<R: Runtime, T>(
    webview: &Webview<R>,
    operation: ResourceId,
    work: impl Future<Output = Result<T, GiphyError>>,
) -> Result<T, GiphyError> {
    let pending = webview
        .resources_table()
        .get::<GiphyOperation>(operation)
        .map_err(|_| GiphyError::Cancelled)?;
    if pending.started.swap(true, Ordering::AcqRel) {
        return Err(GiphyError::Cancelled);
    }
    let result = until_cancelled(&pending.cancel, work).await;
    let _ = webview.resources_table().take::<GiphyOperation>(operation);
    result
}

#[tauri::command]
pub(crate) fn prepare_giphy_request<R: Runtime>(webview: Webview<R>) -> ResourceId {
    webview.resources_table().add(GiphyOperation::default())
}

#[tauri::command]
pub(crate) fn cancel_giphy_request<R: Runtime>(webview: Webview<R>, operation: ResourceId) {
    if let Ok(pending) = webview.resources_table().take::<GiphyOperation>(operation) {
        pending.cancel.cancel();
    }
}

#[tauri::command]
pub(crate) async fn read_giphy_page<R: Runtime>(
    webview: Webview<R>,
    operation: ResourceId,
    query: GiphyQuery,
) -> Result<GiphyPage, GiphyError> {
    run(&webview, operation, async {
        read_page(client()?, &query).await
    })
    .await
}

#[tauri::command]
pub(crate) async fn read_giphy_gifs<R: Runtime>(
    webview: Webview<R>,
    operation: ResourceId,
    query: GiphyIdsQuery,
) -> Result<Vec<GiphyGif>, GiphyError> {
    run(&webview, operation, async {
        read_ids(client()?, &query).await
    })
    .await
}

#[tauri::command]
pub(crate) async fn read_giphy_preview<R: Runtime>(
    webview: Webview<R>,
    operation: ResourceId,
    url: String,
) -> Result<IpcResponse, GiphyError> {
    run(&webview, operation, async {
        read_preview(client()?, &url).await.map(IpcResponse::new)
    })
    .await
}

#[cfg(test)]
mod tests;
