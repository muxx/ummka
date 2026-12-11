use super::*;
use reqwest::header::{HeaderMap, HeaderValue};

const INSTALLATION: &str = "https://chat.example.test/workspace/";
const FILE: &str = "abcdef0123456789abcdef0123";
const SOURCE: &str = "https://images.example.test/cover.png?pick=%2Fblue&literal=a+b";

#[test]
fn only_exact_mount_and_registered_file_representations_are_signed() {
    let base = Url::parse(INSTALLATION).unwrap();
    for suffix in ["", "/preview", "/thumbnail"] {
        let route = format!("/workspace/api/v4/files/{FILE}{suffix}");
        let target = selected_target(&base, &route).unwrap();
        assert!(matches!(target, Target::File(kind, id)
            if id == FILE && kind.request(&base, &id).unwrap().url().path() == route));
    }

    for rejected in [
        format!("/api/v4/files/{FILE}"),
        format!("/workspace/files/{FILE}"),
        format!("/workspace-more/api/v4/files/{FILE}"),
        format!("/workspace/api/v4/files/{FILE}/extra"),
        format!("/workspace/api/v4/files/{FILE}/preview?token=secret"),
        format!("/workspace/api/v4/files/{FILE}/thumbnail#fragment"),
        "file:///private/secret.png".into(),
        "https://user:secret@images.example.test/cover.png".into(),
    ] {
        assert!(matches!(
            selected_target(&base, &rejected),
            Err(CardImageDeliveryError::InvalidSource)
        ));
    }
    let target = selected_target(
        &base,
        "https://chat.example.test:444/workspace/api/v4/files/abcdef0123456789abcdef0123",
    )
    .unwrap();
    assert!(matches!(target, Target::External(_)));
}

#[test]
fn plugin_image_uses_only_the_https_installation_and_its_plugin_mount() {
    let base = Url::parse(INSTALLATION).unwrap();
    for path in [
        "/workspace/plugins/com.mattermost.plugin-scrumer-retailcrm/api/v1/sprint/charts/channel/425/2026-12-09/hours.png",
        "/workspace/plugins/other-plugin/images/board%20cover?size=small",
        "/workspace/plugins/other-plugin/images/board/?size=small",
        "/workspace/plugins/other-plugin/?size=small",
        "/workspace/plugins/other-plugin?size=small",
        "/workspace/%70lugins/other-plugin/images/board?size=small",
        "/%77orkspace/plugins/other-plugin/images/board?size=small",
        "/workspace/plugins/%6Fther-plugin/images/board?size=small",
    ] {
        let url = base.join(path).unwrap();
        let mut wrapped = proxy_route(&base);
        wrapped.query_pairs_mut().append_pair("url", url.as_str());
        let mut relative = proxy_route(&base);
        relative.query_pairs_mut().append_pair("url", path);
        for raw in [path, url.as_str(), wrapped.as_str(), relative.as_str()] {
            assert!(
                matches!(selected_target(&base, raw), Ok(Target::Plugin { url: selected, requires_proxy: false }) if selected == url)
            );
        }
    }

    let mut path_relative = proxy_route(&base);
    path_relative
        .query_pairs_mut()
        .append_pair("url", "workspace/plugins/other-plugin/board?size=small");
    let expected = base
        .join("/workspace/plugins/other-plugin/board?size=small")
        .unwrap();
    assert!(
        matches!(selected_target(&base, path_relative.as_str()), Ok(Target::Plugin { url: selected, requires_proxy: false }) if selected == expected)
    );

    let escaped_proxy = path_relative
        .as_str()
        .replace("/workspace/api/v4/image", "/%77orkspace/api/v4/%69mage");
    assert!(
        matches!(selected_target(&base, &escaped_proxy), Ok(Target::Plugin { url: selected, requires_proxy: false }) if selected == expected)
    );
    let escaped_mount = Url::parse("https://chat.example.test/%77orkspace/").unwrap();
    assert!(
        matches!(selected_target(&escaped_mount, expected.as_str()), Ok(Target::Plugin { url: selected, requires_proxy: false }) if selected == expected)
    );

    assert!(matches!(
        selected_target(&base, "workspace/plugins/other-plugin/board?size=small"),
        Ok(Target::Plugin { url: selected, requires_proxy: true }) if selected == expected
    ));
    assert!(matches!(
        selected_target(&base, "plugins/other-plugin/board"),
        Err(CardImageDeliveryError::InvalidSource)
    ));

    let image = "/workspace/plugins/other-plugin/images/chart";
    for raw in [
        "/plugins/other-plugin/images/chart",
        "/workspaces/plugins/other-plugin/images/chart",
        "/workspace/plugins-other/other-plugin/images/chart",
        "/workspace/plugins",
        "/workspace%2fother/plugins/other-plugin",
        "/workspace/%70lugins%2fother-plugin/board",
        "/workspace/plugins/other-plugin//",
        "/workspace/plugins/other-plugin/images/chart//",
        "/workspace/plugins/other-plugin/images//chart",
        "/workspace/plugins//images/chart",
        "/workspace/plugins/nested%2fid/chart",
        "/workspace/plugins/other-plugin/%252e%252e%252fchart",
        "/workspace/plugins/other-plugin/%2F..%2fother-route",
        "/workspace/plugins/other-plugin/%5c..%5cother-route",
        "/workspace/plugins/other-plugin/..%3b/other-route",
        "/workspace/plugins/other-plugin/chart#fragment",
        "/workspace/plugins/other-plugin/chart?%61ccess_token=posted",
        "https://user@chat.example.test/workspace/plugins/other-plugin/chart",
    ] {
        assert!(
            matches!(
                selected_target(&base, raw),
                Err(CardImageDeliveryError::InvalidSource)
            ),
            "{raw}"
        );
    }
    for raw in [
        "/workspace/plugins/other-plugin/images/%2e%2e/chart",
        "https://chat.example.test/workspace/plugins/other-plugin/images/.%2E/chart",
        "/workspace/plugins/other-plugin/images/../chart",
        "/workspace/plugins/other-plugin/images/%2e%2e ",
        "https://chat.example.test/workspace/plugins/other-plugin/images/%2e%2e ",
    ] {
        let mut wrapped = proxy_route(&base);
        wrapped.query_pairs_mut().append_pair("url", raw);
        assert!(matches!(
            selected_target(&base, raw),
            Err(CardImageDeliveryError::InvalidSource)
        ));
        assert!(matches!(
            selected_target(&base, wrapped.as_str()),
            Err(CardImageDeliveryError::InvalidSource)
        ));
    }
    let mut wrapped = proxy_route(&base);
    wrapped.query_pairs_mut().append_pair("url", image);
    let ambiguous_wrapper = wrapped
        .as_str()
        .replace("/api/v4/image", "/api/v4/unrelated/%2e%2e/image");
    assert!(matches!(
        selected_target(&base, &ambiguous_wrapper),
        Err(CardImageDeliveryError::InvalidSource)
    ));
    let insecure = Url::parse("http://chat.example.test/workspace/").unwrap();
    assert!(matches!(
        selected_target(&insecure, image),
        Err(CardImageDeliveryError::InvalidSource)
    ));
    for origin in [
        "https://other.example.test",
        "https://chat.example.test:444",
    ] {
        assert!(matches!(
            selected_target(&base, &format!("{origin}{image}")),
            Ok(Target::External(_))
        ));
    }
    let mut redirect = HeaderMap::new();
    redirect.insert(LOCATION, HeaderValue::from_static(image));
    assert!(matches!(
        proxy_location(
            &base,
            &proxy_route(&base),
            &Url::parse(SOURCE).unwrap(),
            &redirect
        ),
        Err(CardImageDeliveryError::Redirect)
    ));
}

#[test]
fn exact_existing_wrap_is_opened_once_and_retains_the_original_query() {
    let base = Url::parse(INSTALLATION).unwrap();
    let mut wrapper = proxy_route(&base);
    wrapper.query_pairs_mut().append_pair("url", SOURCE);
    let target = selected_target(&base, wrapper.as_str()).unwrap();
    assert!(matches!(target, Target::External(url) if url.as_str() == SOURCE));
    let mut twice = proxy_route(&base);
    twice.query_pairs_mut().append_pair("url", wrapper.as_str());
    let mut duplicate = wrapper.clone();
    duplicate.query_pairs_mut().append_pair("url", SOURCE);
    for invalid in [twice, duplicate] {
        assert!(matches!(
            selected_target(&base, invalid.as_str()),
            Err(CardImageDeliveryError::InvalidSource)
        ));
    }
}

#[test]
fn signed_proxy_location_accepts_only_exact_file_or_https_camo_for_that_source() {
    let base = Url::parse(INSTALLATION).unwrap();
    let proxy = proxy_route(&base);
    let source = Url::parse(SOURCE).unwrap();
    let encoded: String = source
        .as_str()
        .bytes()
        .map(|byte| format!("{byte:02x}"))
        .collect::<Vec<_>>()
        .join("");
    let digest = "f".repeat(40);
    let path = format!("/proxy/{digest}/{encoded}");
    let camo = format!("https://camo.example.test{path}");
    let route = |locations: &[String]| {
        let mut headers = HeaderMap::new();
        for location in locations {
            headers.append(LOCATION, HeaderValue::from_str(location).unwrap());
        }
        proxy_location(&base, &proxy, &source, &headers)
    };
    assert!(
        matches!(route(std::slice::from_ref(&camo)), Ok(Target::External(url)) if url.as_str() == camo)
    );
    for mount in ["/edge/camo", "/workspace/camo"] {
        let same_origin = format!("https://chat.example.test{mount}{path}");
        assert!(
            matches!(route(std::slice::from_ref(&same_origin)), Ok(Target::External(url)) if url.as_str() == same_origin)
        );
    }
    assert!(matches!(
        route(&[format!("/workspace/api/v4/files/{FILE}/preview")]),
        Ok(Target::File(_, _))
    ));
    for invalid in [
        vec![],
        vec![camo.clone(), camo.clone()],
        vec![format!("{camo}?extra=1")],
        vec![format!("{camo}#fragment")],
        vec![format!("http://camo.example.test{path}")],
        vec![format!("https://user:secret@camo.example.test{path}")],
        vec![format!(
            "https://camo.example.test/proxy/{digest}/{encoded}00"
        )],
        vec![format!(
            "https://camo.example.test/proxy/{digest}/{}",
            encoded.replacen("61", "62", 1)
        )],
        vec!["https://camo.example.test/no-binding".into()],
        vec![format!("/api/v4/files/{FILE}")],
        vec!["/workspace/api/v4/image".into()],
    ] {
        assert!(matches!(
            route(&invalid),
            Err(CardImageDeliveryError::Redirect)
        ));
    }
}

#[test]
fn only_a_confirmed_explicit_flag_selects_the_transport() {
    assert_eq!(
        image_proxy_enabled(br#"{"HasImageProxy":"true"}"#),
        Ok(true)
    );
    assert_eq!(
        image_proxy_enabled(br#"{"HasImageProxy":"false","other":true}"#),
        Ok(false)
    );
    for bad in [
        r#"["false"]"#,
        "{}",
        r#"{"HasImageProxy":false}"#,
        r#"{"HasImageProxy":"yes"}"#,
        r#"{"HasImageProxy":"false","HasImageProxy":"true"}"#,
        r#"{"HasImageProxy":"true"} []"#,
    ] {
        assert_eq!(
            image_proxy_enabled(bad.as_bytes()),
            Err(CardImageDeliveryError::InvalidConfiguration)
        );
    }
}

async fn serve<F: std::future::Future<Output = ()> + Send>(
    write: impl FnOnce(tokio::net::TcpStream) -> F + Send + 'static,
) -> (Response, tokio::task::JoinHandle<()>) {
    use tokio::{io::AsyncReadExt, net::TcpListener};

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap())
        .parse()
        .unwrap();
    let worker = tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        let mut headers = Vec::new();
        while !headers.ends_with(b"\r\n\r\n") {
            headers.push(stream.read_u8().await.unwrap());
        }
        write(stream).await;
    });
    // Calling the body reader separately leaves network trust to the normal signed
    // compatibility fixture and avoids cleartext exceptions in the production route.
    let response = reqwest::Client::builder()
        .no_proxy()
        .build()
        .unwrap()
        .execute(Request::new(Method::GET, url))
        .await
        .unwrap();
    (response, worker)
}

#[tokio::test]
async fn interrupted_proxy_configuration_is_a_transport_failure() {
    use tokio::io::AsyncWriteExt;
    let (response, worker) = serve(async |mut stream| {
        stream
            .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 40\r\n\r\n{")
            .await
            .unwrap();
    })
    .await;
    assert_eq!(
        read_proxy_configuration(response).await,
        Err(TransportError::Network.into())
    );
    worker.await.unwrap();
}

#[tokio::test]
async fn delayed_body_cannot_displace_a_newer_cached_response() {
    use std::time::{Duration, SystemTime};
    use tokio::{io::AsyncWriteExt, sync::oneshot};

    let url = Url::parse(SOURCE).unwrap();
    let request = || Request::new(Method::GET, url.clone());
    let date = SystemTime::now() - Duration::from_secs(30);
    for (held_date_offset, expected) in [(0, b"new"), (1, b"new"), (2, b"old")] {
        let cache = CardImageCache::default();
        let held_date = httpdate::fmt_http_date(date + Duration::from_secs(held_date_offset));
        let (release, wait) = oneshot::channel();
        let (response, worker) = serve(async move |mut stream| {
            let headers = format!(
                "HTTP/1.1 200 OK\r\nCache-Control: max-age=600\r\nDate: {held_date}\r\nContent-Length: 3\r\n\r\n"
            );
            stream.write_all(headers.as_bytes()).await.unwrap();
            wait.await.unwrap();
            stream.write_all(b"old").await.unwrap();
        })
        .await;
        let held = DeliveredImage::read(request(), response, Some(&cache), Instant::now());
        tokio::pin!(held);
        tokio::select! {
            biased;
            _ = &mut held => panic!("body completed before release"),
            () = std::future::ready(()) => {}
        }

        let response = tauri::http::Response::builder()
            .header("cache-control", "max-age=600")
            .header(
                "date",
                httpdate::fmt_http_date(date + Duration::from_secs(1)),
            )
            .body(b"new".to_vec())
            .unwrap()
            .into();
        let ready = DeliveredImage::read(request(), response, Some(&cache), Instant::now())
            .await
            .unwrap();
        let install = |image: DeliveredImage| {
            let (key, policy) = image.cache_entry.unwrap();
            cache.insert(&key, policy, image.bytes);
        };
        install(ready);
        release.send(()).unwrap();
        install(held.await.unwrap());
        worker.await.unwrap();
        assert_eq!(cache.get(&request()).unwrap().as_slice(), expected);
    }
}

#[tokio::test]
async fn streams_stop_at_the_announced_or_observed_limit_without_reading_the_tail() {
    use tokio::io::AsyncWriteExt;

    for chunked in [false, true] {
        let (response, worker) = serve(async move |mut stream| {
            if chunked {
                stream
                    .write_all(b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n")
                    .await
                    .unwrap();
                let mut left = MAX_IMAGE_BYTES + 1;
                let bytes = vec![1; 64 * 1024];
                while left > 0 {
                    let n = left.min(bytes.len());
                    stream
                        .write_all(format!("{n:x}\r\n").as_bytes())
                        .await
                        .unwrap();
                    stream.write_all(&bytes[..n]).await.unwrap();
                    stream.write_all(b"\r\n").await.unwrap();
                    left -= n;
                }
            } else {
                let header = format!(
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n",
                    MAX_IMAGE_BYTES + 1
                );
                stream.write_all(header.as_bytes()).await.unwrap();
            }
            // A completing reader would wait forever for bytes or the terminating chunk.
            std::future::pending::<()>().await;
        })
        .await;
        let result = tokio::time::timeout(std::time::Duration::from_secs(5), image_bytes(response))
            .await
            .unwrap();
        assert_eq!(result, Err(CardImageDeliveryError::TooLarge));
        worker.abort();
    }
}

#[tokio::test]
async fn content_controls_image_acceptance_even_when_the_mime_disagrees() {
    use tokio::io::AsyncWriteExt;

    let png = b"\x89\x50\x4e\x47\x0d\x0a\x1a\x0a\x00\x00\x00\x0d\x49\x48\x44\x52\x00\x00\x00\x01\x00\x00\x00\x01\x08\x04\x00\x00\x00\xb5\x1c\x0c\
        \x02\x00\x00\x00\x0b\x49\x44\x41\x54\x78\x9c\x63\x68\xf8\x0f\x00\x02\x02\x01\x80\x6e\x56\x8b\x13\x00\x00\x00\x00\x49\x45\x4e\x44\
        \xae\x42\x60\x82";
    for (body, mime, accepted) in [
        (&png[..], "image/jpeg", true),
        (&png[..png.len() - 1], "application/octet-stream", true),
        (
            b"\xff\xd8\xff\xd9trailing bytes",
            "application/octet-stream",
            true,
        ),
        (b"<html>login</html>", "image/png", false),
        (b"\xef\xbb\xbf  \n<!doctype html><html>", "image/png", false),
        (b"\xff\xfe<\0h\0t\0m\0l\0>\0", "image/png", false),
        (b"", "image/png", false),
        (b"\t \n", "image/png", false),
    ] {
        let outgoing = body.to_vec();
        let (response, worker) = serve(async move |mut stream| {
            let header = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: {mime}\r\nContent-Length: {}\r\n\r\n",
                outgoing.len()
            );
            stream.write_all(header.as_bytes()).await.unwrap();
            stream.write_all(&outgoing).await.unwrap();
        })
        .await;
        assert_eq!(
            image_bytes(response).await,
            if accepted {
                Ok(body.to_vec())
            } else {
                Err(CardImageDeliveryError::InvalidImage)
            },
        );
        worker.await.unwrap();
    }
}
