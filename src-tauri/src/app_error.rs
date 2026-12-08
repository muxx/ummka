use reqwest::{Response, StatusCode};
use serde::Serialize;
use serde_json::Value;

const MAX_ERROR_BYTES: usize = 64 * 1024;

pub(crate) fn retention_marker(status: StatusCode, name: &str, value: &[u8]) -> bool {
    status == StatusCode::FORBIDDEN
        && matches!(
            name,
            "first-inaccessible-post-time" | "first-inaccessible-file-time"
        )
        && value == b"1"
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct PublicError {
    pub status_code: u16,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub request_id: Option<String>,
}

fn project(
    status: StatusCode,
    document: &[u8],
    require_matching_status: bool,
    sensitive: impl Fn(&[u8]) -> bool,
) -> PublicError {
    let parsed = serde_json::from_slice::<Value>(document).ok();
    let field = |key: &str| {
        parsed
            .as_ref()?
            .get(key)?
            .as_str()
            .filter(|s| !sensitive(s.as_bytes()))
            .map(str::to_owned)
    };
    PublicError {
        status_code: status.as_u16(),
        id: field("id").filter(|_| {
            !require_matching_status
                || parsed
                    .as_ref()
                    .and_then(|v| v.get("status_code"))
                    .and_then(Value::as_u64)
                    == Some(u64::from(status.as_u16()))
        }),
        message: field("message"),
        request_id: field("request_id"),
    }
}

pub(crate) async fn read(
    response: &mut Response,
    sensitive: impl Fn(&[u8]) -> bool,
) -> PublicError {
    read_with_presence(response, false, sensitive).await.0
}

/// Only a completed read of zero bytes proves the server sent an empty error.
pub(crate) async fn read_with_presence(
    response: &mut Response,
    require_matching_status: bool,
    sensitive: impl Fn(&[u8]) -> bool,
) -> (PublicError, bool) {
    let status = response.status();
    let is_json = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next())
        .is_some_and(|mime| mime.trim().eq_ignore_ascii_case("application/json"));
    let document = crate::native_http::limited_body(response, MAX_ERROR_BYTES).await;
    let empty = document.as_deref() == Some(&[]);
    let mut public = project(
        status,
        document.as_deref().unwrap_or_default(),
        require_matching_status,
        sensitive,
    );
    if require_matching_status && !is_json {
        public.id = None;
    }
    (public, empty)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sessions::SessionToken;
    use serde_json::json;

    fn token() -> SessionToken {
        SessionToken::new("example-session-ABC123").unwrap()
    }

    #[test]
    fn projects_only_public_fields_and_scrubs_decoded_strings() {
        let document = br#"{"status_code":200,"id":"public.refused","message":"example\u002dsession-ABC123","request_id":"public-id","detailed_error":"internal information","other":{"text":"example-session-ABC123"}}"#;
        let bytes = serde_json::to_vec(&project(StatusCode::FORBIDDEN, document, false, |b| {
            token().appears_in(b)
        }))
        .unwrap();
        assert_eq!(
            serde_json::from_slice::<Value>(&bytes).unwrap(),
            json!({"status_code":403,"id":"public.refused","request_id":"public-id"})
        );
        assert!(!token().appears_in(&bytes));
        for body in [
            b"".as_slice(),
            b"[]",
            b"null",
            b"<html>proxy error</html>",
            b"{",
        ] {
            let bytes = serde_json::to_vec(&project(StatusCode::BAD_GATEWAY, body, false, |b| {
                token().appears_in(b)
            }))
            .unwrap();
            assert_eq!(
                serde_json::from_slice::<Value>(&bytes).unwrap(),
                json!({"status_code":502})
            );
        }
        let body = br#"{"id":[1],"message":"Please try later","request_id":false}"#;
        let bytes = serde_json::to_vec(&project(StatusCode::TOO_MANY_REQUESTS, body, false, |b| {
            token().appears_in(b)
        }))
        .unwrap();
        assert_eq!(
            serde_json::from_slice::<Value>(&bytes).unwrap(),
            json!({"status_code":429,"message":"Please try later"})
        );
    }

    #[tokio::test]
    async fn only_a_complete_zero_byte_body_counts_as_empty() {
        for (body, empty) in [
            (Vec::new(), true),
            (b" ".to_vec(), false),
            (b"not JSON".to_vec(), false),
            (vec![b' '; MAX_ERROR_BYTES + 1], false),
        ] {
            let mut response = Response::from(
                tauri::http::Response::builder()
                    .status(404)
                    .body(body)
                    .unwrap(),
            );
            let (public, observed) = read_with_presence(&mut response, false, |_| false).await;
            assert_eq!(observed, empty);
            assert_eq!(
                serde_json::to_value(public).unwrap(),
                json!({"status_code":404})
            );
        }
    }

    #[tokio::test]
    async fn a_truncated_response_is_never_an_empty_result() {
        use std::io::{BufRead, BufReader, Write};
        use std::net::TcpListener;
        use std::time::Duration;
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let address = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            for line in BufReader::new(&socket).lines() {
                if line.unwrap().is_empty() {
                    break;
                }
            }
            socket
                .write_all(
                    b"HTTP/1.1 404 Not Found\r\nContent-Length: 10\r\nConnection: close\r\n\r\n",
                )
                .unwrap();
        });
        let client = reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(5))
            .build()
            .unwrap();
        let mut response = client
            .get(format!("http://{address}/"))
            .send()
            .await
            .unwrap();
        let (public, empty) = read_with_presence(&mut response, false, |_| false).await;
        server.join().unwrap();
        assert!(!empty);
        assert_eq!(
            serde_json::to_value(public).unwrap(),
            json!({"status_code":404})
        );
    }

    #[tokio::test]
    async fn honors_the_byte_limit_even_for_valid_json() {
        for (length, keep) in [(MAX_ERROR_BYTES, true), (MAX_ERROR_BYTES + 1, false)] {
            let mut body = br#"{"id":"refused"}"#.to_vec();
            body.resize(length, b' ');
            let mut response = Response::from(
                tauri::http::Response::builder()
                    .status(401)
                    .body(body)
                    .unwrap(),
            );
            let bytes =
                serde_json::to_vec(&read(&mut response, |b| token().appears_in(b)).await).unwrap();
            let expected = if keep {
                json!({"status_code":401,"id":"refused"})
            } else {
                json!({"status_code":401})
            };
            assert_eq!(serde_json::from_slice::<Value>(&bytes).unwrap(), expected);
        }
    }
}
