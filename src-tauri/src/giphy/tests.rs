use super::*;
use serde_json::json;

const KEY: &str = "giphy-fixture-key";

fn query(term: &str, offset: u32) -> GiphyQuery {
    GiphyQuery {
        key: KEY.into(),
        term: term.into(),
        offset,
    }
}

fn rendition(url: &str) -> Value {
    json!({ "url": url, "width": "200", "height": "150" })
}

fn item(id: &str, title: &str) -> Value {
    json!({
        "type": "gif",
        "id": id,
        "title": title,
        "images": {
            "fixed_height": rendition(&format!("https://media2.giphy.com/media/{id}/200.gif?cid=a&rid=200.gif&ct=g")),
            "fixed_width": rendition(&format!("https://media2.giphy.com/media/{id}/200w.gif?cid=a&rid=200w.gif&ct=g")),
            "fixed_width_still": rendition(&format!("https://media2.giphy.com/media/{id}/200w_s.gif")),
        },
    })
}

fn page(data: Vec<Value>, total: u64, count: u64, offset: u64) -> Vec<u8> {
    serde_json::to_vec(&json!({
        "data": data,
        "pagination": { "total_count": total, "count": count, "offset": offset },
        "meta": { "status": 200, "msg": "OK", "response_id": "fixture" },
    }))
    .unwrap()
}

#[test]
fn builds_the_sdk_trending_and_search_addresses_without_analytics() {
    let trending = query("", 20);
    let (key, source, offset) = trending.checked().unwrap();
    assert_eq!(
        source.url(key, offset).as_str(),
        "https://api.giphy.com/v1/gifs/trending?rating=pg-13&offset=20&limit=10&api_key=giphy-fixture-key"
    );
    let search = query("@giphy happy cat", 0);
    let (key, source, offset) = search.checked().unwrap();
    let url = source.url(key, offset);
    assert_eq!(url.path(), "/v1/gifs/search");
    // A channel filter reaches `q` exactly as typed, with only URL encoding.
    assert_eq!(
        url.query(),
        Some("rating=pg-13&offset=0&limit=10&q=%40giphy+happy+cat&api_key=giphy-fixture-key")
    );
    let pairs: Vec<(String, String)> = url.query_pairs().into_owned().collect();
    assert!(pairs.contains(&("q".into(), "@giphy happy cat".into())));
    assert!(!url.as_str().contains("pingback"));
    // Whitespace is a search like in the official picker; only empty text is trending.
    let blank = query(" ", 0);
    assert!(matches!(blank.checked().unwrap().1, Source::Search(" ")));
}

#[test]
fn rejects_unusable_queries_before_sending() {
    for invalid in [
        GiphyQuery {
            key: String::new(),
            term: "cat".into(),
            offset: 0,
        },
        GiphyQuery {
            key: "a b".into(),
            term: "cat".into(),
            offset: 0,
        },
        GiphyQuery {
            key: "k&q=x".into(),
            term: "cat".into(),
            offset: 0,
        },
        GiphyQuery {
            key: "k".repeat(129),
            term: "cat".into(),
            offset: 0,
        },
        query("cat", MAX_OFFSET + 1),
        query(&"c".repeat(MAX_TERM_CHARS + 1), 0),
        query("cat\ndog", 0),
    ] {
        assert_eq!(invalid.checked().err(), Some(GiphyError::InvalidRequest));
    }
    assert!(
        query(&"c".repeat(MAX_TERM_CHARS), MAX_OFFSET)
            .checked()
            .is_ok()
    );
}

#[test]
fn accepts_only_https_giphy_addresses_safe_for_markdown() {
    for valid in [
        "https://giphy.com/a.gif",
        "https://media.giphy.com/media/x/200.gif",
        "https://MEDIA0.Giphy.com/media/x/200.gif?cid=1&rid=200.gif&ct=g",
    ] {
        assert!(giphy_url(valid).is_some(), "{valid}");
    }
    for invalid in [
        "http://media.giphy.com/a.gif",
        "https://giphy.com.example.test/a.gif",
        "https://evilgiphy.com/a.gif",
        "https://giphy.com./a.gif",
        "https://user@media.giphy.com/a.gif",
        "https://u:p@media.giphy.com/a.gif",
        "https://media.giphy.com:8443/a.gif",
        "https://media.giphy.com/a.gif#x",
        "https://media.giphy.com/a(1).gif",
        "https://media.giphy.com/a).gif",
        "https://media.giphy.com/a.gif\n",
        "https://media.giphy.com/a b.gif",
        "https://127.0.0.1/a.gif",
        "data:image/gif;base64,R0lGOD",
        "/media/a.gif",
        "",
    ] {
        assert!(giphy_url(invalid).is_none(), "{invalid}");
    }
    assert!(
        giphy_url(&format!(
            "https://media.giphy.com/{}",
            "a".repeat(MAX_URL_BYTES)
        ))
        .is_none()
    );
}

#[test]
fn reduces_a_page_to_the_picker_fields_and_skips_nonconforming_results() {
    let mut foreign = item("foreign", "Elsewhere");
    foreign["images"]["fixed_height"]["url"] = json!("https://example.test/a.gif");
    let mut unsized_preview = item("unsized", "No size");
    unsized_preview["images"]["fixed_width"]["width"] = json!("0");
    let mut numeric = item("numeric", "Numbers");
    numeric["images"]["fixed_width"]["width"] = json!(320);
    numeric["images"]["fixed_width"]["height"] = json!(240);
    let mut no_still = item("nostill", "");
    no_still["images"]
        .as_object_mut()
        .unwrap()
        .remove("fixed_width_still");
    let reduced = reduce(&page(
        vec![
            item("abc123", "  Happy\n\tDance  GIF "),
            foreign,
            unsized_preview,
            json!({ "id": "../x", "images": {} }),
            json!("not an object"),
            numeric,
            no_still,
        ],
        100,
        7,
        10,
    ))
    .unwrap();
    assert_eq!(reduced.next_offset, Some(17));
    assert_eq!(
        reduced
            .results
            .iter()
            .map(|gif| gif.id.as_str())
            .collect::<Vec<_>>(),
        ["abc123", "numeric", "nostill"]
    );
    let first = &reduced.results[0];
    assert_eq!(first.title, "Happy Dance GIF");
    assert_eq!(
        first.url,
        "https://media2.giphy.com/media/abc123/200.gif?cid=a&rid=200.gif&ct=g"
    );
    assert_eq!(
        serde_json::to_value(first).unwrap(),
        json!({
            "id": "abc123",
            "title": "Happy Dance GIF",
            "url": "https://media2.giphy.com/media/abc123/200.gif?cid=a&rid=200.gif&ct=g",
            "preview": {
                "url": "https://media2.giphy.com/media/abc123/200w.gif?cid=a&rid=200w.gif&ct=g",
                "width": 200,
                "height": 150,
                "still": "https://media2.giphy.com/media/abc123/200w_s.gif",
            },
        })
    );
    assert_eq!(
        (
            reduced.results[1].preview.width,
            reduced.results[1].preview.height
        ),
        (320, 240)
    );
    assert_eq!(reduced.results[2].preview.still, None);
    assert_eq!(
        serde_json::to_value(&reduced).unwrap()["nextOffset"],
        json!(17)
    );
}

#[test]
fn ends_pagination_at_the_total_an_empty_page_or_the_offset_limit() {
    let next = |total, count, offset| {
        reduce(&page(vec![], total, count, offset))
            .unwrap()
            .next_offset
    };
    assert_eq!(next(25, 10, 10), Some(20));
    assert_eq!(next(20, 10, 10), None);
    assert_eq!(next(100, 0, 10), None);
    assert_eq!(next(100_000, 10, 4990), None);
    assert_eq!(next(100_000, 9, 4990), Some(4999));
}

#[test]
fn refuses_answers_that_are_not_giphy_pages() {
    for document in [
        b"<html>".to_vec(),
        b"{}".to_vec(),
        serde_json::to_vec(&json!({ "data": [], "pagination": { "total_count": 0, "count": 0, "offset": 0 } })).unwrap(),
        serde_json::to_vec(&json!({ "data": [], "pagination": { "total_count": 0, "count": 0, "offset": 0 }, "meta": { "response_id": "" } })).unwrap(),
        serde_json::to_vec(&json!({ "data": {}, "pagination": { "total_count": 0, "count": 0, "offset": 0 }, "meta": { "response_id": "x" } })).unwrap(),
        serde_json::to_vec(&json!({ "data": [], "pagination": { "total_count": "1", "count": 0, "offset": 0 }, "meta": { "response_id": "x" } })).unwrap(),
    ] {
        assert_eq!(reduce(&document), Err(GiphyError::InvalidResponse));
    }
}

#[test]
fn recognizes_image_signatures() {
    assert!(image_signature(b"GIF89a\x01\x00"));
    assert!(image_signature(b"GIF87a"));
    assert!(image_signature(b"RIFF\0\0\0\0WEBPVP8 "));
    assert!(image_signature(b"\x89PNG\r\n\x1a\n"));
    assert!(image_signature(b"\xff\xd8\xff\xe0"));
    assert!(!image_signature(b"<svg xmlns"));
    assert!(!image_signature(b"RIFF\0\0\0\0WAVE"));
    assert!(!image_signature(b""));
}

#[test]
fn errors_name_only_their_kind() {
    assert_eq!(
        serde_json::to_value(GiphyError::Refused).unwrap(),
        "refused"
    );
    assert_eq!(
        GiphyError::from(TransportError::Redirect),
        GiphyError::InvalidResponse
    );
    assert_eq!(
        GiphyError::from(TransportError::Network),
        GiphyError::Network
    );
}

#[tokio::test]
async fn cancellation_ends_a_pending_read() {
    let cancel = CancellationToken::new();
    let pending = until_cancelled(&cancel, std::future::pending::<Result<(), GiphyError>>());
    cancel.cancel();
    assert_eq!(pending.await, Err(GiphyError::Cancelled));
    let done = CancellationToken::new();
    assert_eq!(until_cancelled(&done, async { Ok(3) }).await, Ok(3));
}

#[cfg(not(target_os = "android"))]
mod network {
    use super::*;
    use std::{net::SocketAddr, sync::Arc};
    use tokio::{
        io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
        net::TcpListener,
        task::JoinHandle,
    };
    use tokio_rustls::{
        TlsAcceptor,
        rustls::{ServerConfig, pki_types::PrivatePkcs8KeyDer},
    };

    struct Reply {
        status: &'static str,
        content_type: &'static str,
        body: Vec<u8>,
    }

    fn reply(status: &'static str, content_type: &'static str, body: Vec<u8>) -> Reply {
        Reply {
            status,
            content_type,
            body,
        }
    }

    /// A local TLS server presenting GIPHY host names. It records each request head.
    async fn serve(replies: Vec<Reply>) -> (NativeHttp, JoinHandle<Vec<String>>) {
        let identity = rcgen::generate_simple_self_signed(vec![
            "api.giphy.com".into(),
            "media.giphy.com".into(),
        ])
        .unwrap();
        let cert = identity.cert.der().clone();
        let key = PrivatePkcs8KeyDer::from(identity.signing_key.serialize_der());
        let tls = ServerConfig::builder_with_provider(Arc::new(
            tokio_rustls::rustls::crypto::aws_lc_rs::default_provider(),
        ))
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_no_client_auth()
        .with_single_cert(vec![cert.clone()], key.into())
        .unwrap();
        let acceptor = TlsAcceptor::from(Arc::new(tls));
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address: SocketAddr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let mut heads = Vec::new();
            for reply in replies {
                let (socket, _) = listener.accept().await.unwrap();
                let mut socket = acceptor.accept(socket).await.unwrap();
                let mut reader = BufReader::new(&mut socket);
                let mut head = String::new();
                loop {
                    let mut line = String::new();
                    assert!(reader.read_line(&mut line).await.unwrap() > 0);
                    if line == "\r\n" {
                        break;
                    }
                    head.push_str(&line);
                }
                heads.push(head);
                socket
                    .write_all(
                        format!(
                            "HTTP/1.1 {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                            reply.status,
                            reply.content_type,
                            reply.body.len()
                        )
                        .as_bytes(),
                    )
                    .await
                    .unwrap();
                // The client stops reading an oversized body.
                socket.write_all(&reply.body).await.ok();
                socket.shutdown().await.ok();
            }
            heads
        });
        let ca = reqwest::Certificate::from_der(&cert).unwrap();
        let http = NativeHttp::with_policy(move |builder| {
            builder
                .no_proxy()
                .referer(false)
                .tls_certs_only([ca.clone()])
                .resolve("api.giphy.com", address)
                .resolve("media.giphy.com", address)
        })
        .unwrap();
        (http, server)
    }

    fn assert_anonymous(head: &str) {
        let lower = head.to_ascii_lowercase();
        for header in [
            "cookie:",
            "authorization:",
            "referer:",
            "user-agent:",
            "x-requested-with:",
        ] {
            assert!(!lower.contains(header), "{header} in {head}");
        }
    }

    #[tokio::test]
    async fn reads_pages_from_the_fixed_api_and_reports_failures() {
        let (http, server) = serve(vec![
            reply(
                "200 OK",
                "application/json",
                page(vec![item("abc", "Cat")], 30, 10, 0),
            ),
            reply("200 OK", "application/json", page(vec![], 0, 0, 0)),
            reply(
                "403 Forbidden",
                "application/json",
                br#"{"message":"Invalid authentication credentials"}"#.to_vec(),
            ),
            reply("429 Too Many Requests", "application/json", b"{}".to_vec()),
            reply("503 Service Unavailable", "text/plain", b"down".to_vec()),
            reply("200 OK", "application/json", vec![b' '; MAX_PAGE_BYTES + 1]),
            reply("302 Found", "text/plain", Vec::new()),
        ])
        .await;
        let first = read_page(&http, &query("", 0)).await.unwrap();
        assert_eq!(first.results.len(), 1);
        assert_eq!(first.next_offset, Some(10));
        let filtered = read_page(&http, &query("@giphy cat", 10)).await.unwrap();
        assert_eq!(
            filtered,
            GiphyPage {
                results: vec![],
                next_offset: None
            }
        );
        for expected in [
            GiphyError::Refused,
            GiphyError::Refused,
            GiphyError::Unavailable,
            GiphyError::TooLarge,
            GiphyError::InvalidResponse,
        ] {
            assert_eq!(read_page(&http, &query("", 0)).await, Err(expected));
        }
        let heads = server.await.unwrap();
        assert!(heads[0].starts_with(
            "GET /v1/gifs/trending?rating=pg-13&offset=0&limit=10&api_key=giphy-fixture-key HTTP/1.1\r\n"
        ));
        assert!(heads[1].starts_with(
            "GET /v1/gifs/search?rating=pg-13&offset=10&limit=10&q=%40giphy+cat&api_key=giphy-fixture-key HTTP/1.1\r\n"
        ));
        for head in &heads {
            assert!(
                head.to_ascii_lowercase()
                    .contains("host: api.giphy.com\r\n")
            );
            assert_anonymous(head);
        }
        // A refused query never opens a connection.
        assert_eq!(
            read_page(&http, &query("cat", MAX_OFFSET + 1)).await,
            Err(GiphyError::InvalidRequest)
        );
    }

    #[tokio::test]
    async fn reads_bounded_preview_images_from_giphy_hosts_only() {
        let gif = b"GIF89a\x01\x00\x01\x00fixture".to_vec();
        let (http, server) = serve(vec![
            reply("200 OK", "image/gif", gif.clone()),
            reply("200 OK", "text/html", gif.clone()),
            reply("200 OK", "image/gif", b"<svg/>".to_vec()),
            reply("404 Not Found", "image/gif", Vec::new()),
            reply("200 OK", "image/gif", vec![b'G'; MAX_PREVIEW_BYTES + 1]),
        ])
        .await;
        let url = "https://media.giphy.com/media/abc/200w.gif?cid=a";
        assert_eq!(read_preview(&http, url).await, Ok(gif));
        for expected in [
            GiphyError::InvalidResponse,
            GiphyError::InvalidResponse,
            GiphyError::Refused,
            GiphyError::TooLarge,
        ] {
            assert_eq!(read_preview(&http, url).await, Err(expected));
        }
        for outside in ["https://example.test/a.gif", "http://media.giphy.com/a.gif"] {
            assert_eq!(
                read_preview(&http, outside).await,
                Err(GiphyError::InvalidRequest)
            );
        }
        let heads = server.await.unwrap();
        assert_eq!(heads.len(), 5);
        for head in &heads {
            assert!(head.starts_with("GET /media/abc/200w.gif?cid=a HTTP/1.1\r\n"));
            assert_anonymous(head);
        }
    }
}

#[cfg(desktop)]
#[test]
fn only_the_local_main_webview_can_read_giphy() {
    use crate::ipc_test::{LOCAL, invoke, sibling};
    use tauri::{WebviewWindowBuilder, test::mock_builder, utils::config::AppDirectoriesOverride};
    let dir = tempfile::tempdir().unwrap();
    let mut context = crate::context();
    context.config_mut().app.app_directories_override =
        Some(AppDirectoriesOverride::Root(dir.path().into()));
    let app = crate::build(mock_builder(), context).unwrap();
    let window = WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    let main = window.as_ref();
    // Invalid input fails before any request, including if an ACL regresses.
    let invalid = json!({ "operation": 0, "query": { "key": "", "term": "", "offset": 0 } });
    let other = sibling(main);
    for command in [
        "prepare_giphy_request",
        "cancel_giphy_request",
        "read_giphy_page",
        "read_giphy_preview",
    ] {
        for (view, origin) in [(&other, LOCAL), (main, "https://remote.example.test")] {
            let error = invoke(view, command, origin, invalid.clone()).unwrap_err();
            assert!(error.as_str().unwrap().contains("not allowed"), "{command}");
        }
    }
    let operation = invoke(main, "prepare_giphy_request", LOCAL, json!({})).unwrap();
    let tauri::ipc::InvokeResponseBody::Json(operation) = operation else {
        panic!("operation ID")
    };
    let operation: u32 = serde_json::from_str(&operation).unwrap();
    let error = invoke(
        main,
        "read_giphy_page",
        LOCAL,
        json!({ "operation": operation, "query": { "key": "", "term": "", "offset": 0 } }),
    )
    .unwrap_err();
    assert_eq!(error, "invalid_request");
    // The finished operation is gone; a repeated read cannot start.
    let error = invoke(
        main,
        "read_giphy_preview",
        LOCAL,
        json!({ "operation": operation, "url": "https://media.giphy.com/a.gif" }),
    )
    .unwrap_err();
    assert_eq!(error, "cancelled");
}
