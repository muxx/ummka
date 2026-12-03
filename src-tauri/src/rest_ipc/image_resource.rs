//! Internal URLs are scoped to a WebView, a signed connection, and one grant.
use super::{
    exchange::{ExchangeError, Session},
    session,
};
use crate::rest::is_mattermost_id;
use serde::Deserialize;
use std::sync::Arc;
use tauri::{
    Manager, Resource, ResourceId, Runtime, Webview,
    http::{Request, Response, StatusCode},
};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

#[derive(Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum ImageSource {
    Team { id: String, version: u64 },
    Profile { id: String, version: Option<i64> },
    Emoji { id: String },
}

impl ImageSource {
    fn route(&self) -> Option<String> {
        match self {
            Self::Team { id, version } => (is_mattermost_id(id)
                && (1..(1 << 53)).contains(version))
            .then(|| format!("teams/{id}/image?_={version}")),
            Self::Profile { id, version } => {
                let version = version.unwrap_or_default();
                if !is_mattermost_id(id) || version.unsigned_abs() >= 1 << 53 {
                    return None;
                }
                Some(if version == 0 {
                    format!("users/{id}/image")
                } else {
                    format!("users/{id}/image?_={version}")
                })
            }
            Self::Emoji { id } => is_mattermost_id(id).then(|| format!("emoji/{id}/image")),
        }
    }
}

struct Grant {
    nonce: Uuid,
    route: String,
    source: ImageSource,
    lifetime: CancellationToken,
}
impl Resource for Grant {}

#[tauri::command]
pub(crate) fn grant_image_source<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    source: ImageSource,
) -> Result<String, ExchangeError> {
    let owner = session(&webview, rid)?;
    if owner.http.account().is_none() {
        return Err(ExchangeError::UnknownConnection);
    }
    let route = source.route().ok_or(ExchangeError::Transport(
        crate::rest::TransportError::OperationDenied,
    ))?;
    let nonce = Uuid::new_v4();
    let grant = owner.open_resources()?.add(Grant {
        nonce,
        route,
        source,
        lifetime: owner.lifetime.child_token(),
    });
    Ok(format!("{rid}/{grant}/{nonce}"))
}

fn address(path: &str) -> Option<(ResourceId, ResourceId, Uuid)> {
    let mut parts = path.split('/');
    let rid = parts.next()?.parse().ok()?;
    let grant = parts.next()?.parse().ok()?;
    let nonce = parts.next()?.parse().ok()?;
    (parts.next().is_none()).then_some((rid, grant, nonce))
}

#[tauri::command]
pub(crate) fn revoke_image_source<R: Runtime>(
    webview: Webview<R>,
    path: String,
) -> Result<(), ExchangeError> {
    let (rid, id, nonce) = address(&path).ok_or(ExchangeError::UnknownExchange)?;
    let owner = session(&webview, rid)?;
    let mut resources = owner.open_resources()?;
    if let Ok(grant) = resources.get::<Grant>(id)
        && grant.nonce == nonce
    {
        grant.lifetime.cancel();
        let _ = resources.take::<Grant>(id);
    }
    Ok(())
}

fn failure(status: StatusCode) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header("Cache-Control", "no-store")
        .body(Vec::new())
        .unwrap()
}

fn resolve<R: Runtime>(view: &Webview<R>, path: &str) -> Option<(Arc<Session>, Arc<Grant>)> {
    let (rid, id, nonce) = address(path)?;
    let owner = session(view, rid).ok()?;
    let grant = owner.open_resources().ok()?.get::<Grant>(id).ok()?;
    (grant.nonce == nonce).then_some((owner, grant))
}

pub(crate) fn serve<R: Runtime>(
    ctx: tauri::UriSchemeContext<'_, R>,
    request: Request<Vec<u8>>,
    responder: tauri::UriSchemeResponder,
) {
    let resource = (|| {
        if ctx.webview_label() != "main"
            || request.method() != "GET"
            || request.uri().query().is_some()
        {
            return None;
        }
        let view = ctx.app_handle().get_webview_window(ctx.webview_label())?;
        resolve(view.as_ref(), request.uri().path().strip_prefix('/')?)
    })();
    let Some((owner, grant)) = resource else {
        responder.respond(failure(StatusCode::FORBIDDEN));
        return;
    };
    tauri::async_runtime::spawn(async move {
        let response = tokio::select! {
            biased;
            _ = grant.lifetime.cancelled() => Err(StatusCode::FORBIDDEN),
            response = read_image(&owner.http, &grant.route, &grant.source) => response,
        };
        let response = if grant.lifetime.is_cancelled() {
            Err(StatusCode::FORBIDDEN)
        } else {
            response
        };
        responder.respond(response.unwrap_or_else(failure));
    });
}

#[cfg(all(feature = "native-http-check", any(test, target_os = "android")))]
pub(super) async fn check_signed_image(http: &crate::rest::RestConnection) {
    for version in 27..=31 {
        let source = ImageSource::Team {
            id: "t".repeat(26),
            version,
        };
        let response = read_image(http, &source.route().unwrap(), &source).await;
        match version {
            27 => {
                let response = response.unwrap();
                assert_eq!(
                    response.headers()["cache-control"],
                    "no-store, private, max-age=86400"
                );
                assert!(valid_png(response.body()));
            }
            28 | 29 => assert_eq!(response.unwrap_err(), StatusCode::CONFLICT),
            30 => assert_eq!(response.unwrap_err(), StatusCode::UNSUPPORTED_MEDIA_TYPE),
            31 => assert_eq!(response.unwrap_err(), StatusCode::FORBIDDEN),
            _ => unreachable!(),
        }
    }
    let profile = ImageSource::Profile {
        id: "p".repeat(26),
        version: Some(32),
    };
    let png = read_image(http, &profile.route().unwrap(), &profile)
        .await
        .unwrap();
    assert!(valid_png(png.body()));
    assert_eq!(png.headers()["cache-control"], "private");
    for (id, status) in [
        ("a", StatusCode::OK),
        ("b", StatusCode::UNSUPPORTED_MEDIA_TYPE),
        ("c", StatusCode::PAYLOAD_TOO_LARGE),
        ("d", StatusCode::NOT_FOUND),
        ("e", StatusCode::NOT_IMPLEMENTED),
        ("f", StatusCode::BAD_GATEWAY),
    ] {
        let source = ImageSource::Emoji { id: id.repeat(26) };
        let response = read_image(http, &source.route().unwrap(), &source).await;
        if status == StatusCode::OK {
            assert_eq!(response.unwrap().body(), png.body());
        } else {
            assert_eq!(response.unwrap_err(), status);
        }
    }
}

async fn read_image(
    http: &crate::rest::RestConnection,
    route: &str,
    source: &ImageSource,
) -> Result<Response<Vec<u8>>, StatusCode> {
    let account = http.account().ok_or(StatusCode::FORBIDDEN)?;
    let url = format!(
        "{}/api/v4/{}",
        account.installation().trim_end_matches('/'),
        route
    )
    .parse()
    .map_err(|_| StatusCode::BAD_REQUEST)?;
    let request = reqwest::Request::new(reqwest::Method::GET, url);
    let mut raw = http
        .exchange(request, |mut raw, auth, _| {
            let safe = auth.is_some_and(|(_, token)| {
                [
                    "cache-control",
                    "expires",
                    "date",
                    "age",
                    "vary",
                    "etag",
                    "last-modified",
                ]
                .iter()
                .all(|name| {
                    raw.headers()
                        .get_all(*name)
                        .iter()
                        .all(|value| !token.appears_in(value.as_bytes()))
                })
            });
            if !safe {
                return Err(StatusCode::BAD_GATEWAY);
            }
            // Never allow a response with account cookies to become shareable.
            if raw.headers().contains_key("set-cookie") {
                raw.headers_mut().insert(
                    "cache-control",
                    tauri::http::HeaderValue::from_static("no-store"),
                );
            }
            Ok(raw)
        })
        .await
        .map_err(|_| StatusCode::BAD_GATEWAY)??;
    if matches!(source, ImageSource::Emoji { .. })
        && matches!(
            raw.status(),
            StatusCode::NOT_FOUND | StatusCode::NOT_IMPLEMENTED
        )
    {
        let status = raw.status();
        let body = crate::native_http::bounded_body(&mut raw, 16 * 1024)
            .await
            .map_err(|_| StatusCode::BAD_GATEWAY)?;
        let error: serde_json::Value =
            serde_json::from_slice(&body).map_err(|_| StatusCode::BAD_GATEWAY)?;
        let expected = if status == StatusCode::NOT_FOUND {
            "app.emoji.get.no_result"
        } else {
            "api.emoji.disabled.app_error"
        };
        return Err(
            if error["id"].as_str() == Some(expected)
                && error["status_code"].as_u64() == Some(u64::from(status.as_u16()))
            {
                status
            } else {
                StatusCode::BAD_GATEWAY
            },
        );
    }
    if raw.status() != StatusCode::OK {
        return Err(if raw.status().is_client_error() {
            raw.status()
        } else {
            StatusCode::BAD_GATEWAY
        });
    }
    let mime = raw
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let limit = match source {
        ImageSource::Emoji { .. }
            if matches!(
                mime.as_str(),
                "image/png"
                    | "image/jpeg"
                    | "image/gif"
                    | "image/webp"
                    | "image/bmp"
                    | "image/tiff"
            ) =>
        {
            16 * 1024 * 1024
        }
        ImageSource::Profile { .. } | ImageSource::Team { .. } if mime == "image/png" => {
            1024 * 1024
        }
        _ => return Err(StatusCode::UNSUPPORTED_MEDIA_TYPE),
    };
    if let ImageSource::Team { version, .. } = source {
        let mut validators = raw.headers().get_all("etag").iter();
        if validators.next().and_then(|v| v.to_str().ok()) != Some(version.to_string().as_str())
            || validators.next().is_some()
        {
            return Err(StatusCode::CONFLICT);
        }
    }
    if raw.content_length().is_some_and(|n| n > limit as u64) {
        return Err(StatusCode::PAYLOAD_TOO_LARGE);
    }
    let mut response = Response::builder()
        .header("Content-Type", mime)
        .header("X-Content-Type-Options", "nosniff")
        .header("Content-Security-Policy", "sandbox; default-src 'none'");
    // Only the caching policy crosses into the WebView. No upstream cookies or tokens.
    for name in ["cache-control", "vary"] {
        let values = raw
            .headers()
            .get_all(name)
            .iter()
            .map(|v| v.to_str().map_err(|_| StatusCode::BAD_GATEWAY))
            .collect::<Result<Vec<_>, _>>()?;
        if !values.is_empty() {
            response = response.header(name, values.join(", "));
        }
    }
    for name in ["expires", "date", "age", "etag", "last-modified"] {
        for value in raw.headers().get_all(name) {
            response = response.header(name, value);
        }
    }
    use crate::native_http::{BoundedBodyError, bounded_body};
    let body = bounded_body(&mut raw, limit)
        .await
        .map_err(|error| match error {
            BoundedBodyError::TooLarge => StatusCode::PAYLOAD_TOO_LARGE,
            BoundedBodyError::Network => StatusCode::BAD_GATEWAY,
        })?;
    if body.is_empty() || (!matches!(source, ImageSource::Emoji { .. }) && !valid_png(&body))
    {
        return Err(StatusCode::UNSUPPORTED_MEDIA_TYPE);
    }
    Ok(response.body(body).expect("validated response headers"))
}

fn valid_png(body: &[u8]) -> bool {
    body.len() >= 33
        && body.starts_with(b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR")
        && [16, 20]
            .iter()
            .all(|i| (1..=512).contains(&u32::from_be_bytes(body[*i..*i + 4].try_into().unwrap())))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_known_image_routes_and_exact_versions_are_admitted() {
        let id = "u".repeat(26);
        assert_eq!(
            ImageSource::Team {
                id: id.clone(),
                version: 1
            }
            .route(),
            Some(format!("teams/{id}/image?_=1"))
        );
        assert!(
            ImageSource::Profile {
                id: id.clone(),
                version: Some(1 << 53)
            }
            .route()
            .is_none()
        );
        assert!(
            ImageSource::Emoji {
                id: format!("../{id}")
            }
            .route()
            .is_none()
        );
        assert!(address("1/2/not-a-uuid").is_none());
        assert!(address(&format!("1/2/{}/extra", Uuid::new_v4())).is_none());
    }
    #[cfg(desktop)]
    #[test]
    fn source_is_scoped_to_its_window_and_revocation_cancels_active_reads() {
        use crate::sessions::fixture;
        use tauri::WebviewWindowBuilder;
        let app = crate::build(tauri::test::mock_builder(), crate::context()).unwrap();
        let main = WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        let other = WebviewWindowBuilder::new(&app, "other", Default::default())
            .build()
            .unwrap();
        let base = "https://chat.example.test";
        let user = "a".repeat(26);
        let sessions = fixture::using(Arc::new(fixture::TestVault::default()));
        tauri::async_runtime::block_on(sessions.activate(base, &user, "fixture-token")).unwrap();
        let anon = crate::rest::RestConnection::new(base).unwrap();
        let rid = main.resources_table().add(Session::new(anon));
        let source = ImageSource::Team {
            id: "t".repeat(26),
            version: 3,
        };
        assert!(grant_image_source(main.as_ref().clone(), rid, source.clone()).is_err());
        let signed = tauri::async_runtime::block_on(
            crate::rest::RestConnection::new(base)
                .unwrap()
                .for_account(&sessions, &user),
        )
        .unwrap();
        let rid = main.resources_table().add(Session::new(signed));
        let path = grant_image_source(main.as_ref().clone(), rid, source.clone()).unwrap();
        let (_, active) = resolve(main.as_ref(), &path).unwrap();
        assert!(resolve(other.as_ref(), &path).is_none());
        revoke_image_source(main.as_ref().clone(), path.clone()).unwrap();
        assert!(active.lifetime.is_cancelled());
        assert!(resolve(main.as_ref(), &path).is_none());
        let path = grant_image_source(main.as_ref().clone(), rid, source).unwrap();
        let (_, active) = resolve(main.as_ref(), &path).unwrap();
        super::super::close_rest_connection(main.as_ref().clone(), rid).unwrap();
        assert!(active.lifetime.is_cancelled());
        assert!(resolve(main.as_ref(), &path).is_none());
    }
    #[test]
    fn checks_signature_and_limits_before_serving_a_profile_or_team_image() {
        let mut bytes = vec![0; 33];
        bytes[..16].copy_from_slice(b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR");
        bytes[16..20].copy_from_slice(&512u32.to_be_bytes());
        bytes[20..24].copy_from_slice(&1u32.to_be_bytes());
        assert!(valid_png(&bytes));
        assert!(!valid_png(&bytes[..32]));
        bytes[19] = 1;
        assert!(!valid_png(&bytes));
    }
}
