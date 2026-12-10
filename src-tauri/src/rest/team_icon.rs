use super::{
    RestConnection,
    file_upload::{SourceError, UploadProgress, stream_file, upload_route},
    is_mattermost_id,
};
use crate::{app_error, device_document::SelectedDocument, native_http::limited_body};
use reqwest::{Request, StatusCode, header::CONTENT_LENGTH, multipart};
use serde::{Deserialize, Serialize};
use std::{io::Cursor, sync::Arc};
use tokio::{io::AsyncReadExt, sync::watch};
use tokio_util::sync::CancellationToken;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum TeamIconWrite {
    Applied,
    Cancelled,
    Refused,
    TooLarge,
    Unauthorized,
    Unavailable,
    Unconfirmed,
    UnsupportedImage,
}

#[derive(Deserialize)]
struct Receipt {
    status: String,
}

fn image_format(header: &[u8; 8]) -> Option<(&'static str, &'static str)> {
    match header {
        b"\x89PNG\r\n\x1a\n" => Some(("image/png", "team-icon.png")),
        [0xFF, 0xD8, 0xFF, ..] => Some(("image/jpeg", "team-icon.jpg")),
        [b'B', b'M', ..] => Some(("image/bmp", "team-icon.bmp")),
        _ => None,
    }
}

impl RestConnection {
    pub(crate) async fn upload_team_icon(
        &self,
        team_id: &str,
        max_bytes: u64,
        source: Arc<SelectedDocument>,
        cancel: &CancellationToken,
    ) -> TeamIconWrite {
        let Some(account) = self.account.as_ref() else {
            return TeamIconWrite::Unauthorized;
        };
        if !is_mattermost_id(team_id) {
            return TeamIconWrite::Unavailable;
        }
        if source.info().size.is_some_and(|size| size > max_bytes) {
            return TeamIconWrite::TooLarge;
        }
        let selected = async {
            let mut reader = source.open().await.ok()?;
            let mut header = [0; 8];
            reader.read_exact(&mut header).await.ok()?;
            Some((reader, header))
        };
        let Some((reader, header)) = (tokio::select! {
            biased;
            _ = cancel.cancelled() => return TeamIconWrite::Cancelled,
            _ = self.owner.cancelled() => return TeamIconWrite::Cancelled,
            selected = selected => selected,
        }) else {
            return TeamIconWrite::Unavailable;
        };
        let Some((mime, name)) = image_format(&header) else {
            return TeamIconWrite::UnsupportedImage;
        };
        let length = reader.length;
        let stop = cancel.child_token();
        let _stop_when_done = stop.clone().drop_guard();
        let (progress, _) = watch::channel(UploadProgress::Reading(0));
        let (body, mut consumed) = stream_file(
            Cursor::new(header).chain(reader),
            length,
            max_bytes,
            stop.clone(),
            progress,
        );
        let part = match length {
            Some(length) => multipart::Part::stream_with_length(body, length),
            None => multipart::Part::stream(body),
        }
        .file_name(name)
        .mime_str(mime)
        .expect("a supported team icon media type");
        let route = upload_route("SetTeamIcon");
        let mut url = self.base.clone();
        url.path_segments_mut()
            .expect("canonical installation")
            .pop_if_empty()
            .extend(
                route
                    .path
                    .trim_start_matches('/')
                    .split('/')
                    .map(|segment| {
                        if segment == "{team_id}" {
                            team_id
                        } else {
                            segment
                        }
                    }),
            );
        let Ok(mut request) = self
            .http
            .prepare(Request::new(
                route
                    .method
                    .parse()
                    .expect("verified team icon upload method"),
                url,
            ))
            .multipart(multipart::Form::new().part("image", part))
            .build()
        else {
            return TeamIconWrite::Unavailable;
        };
        if request
            .headers()
            .get(CONTENT_LENGTH)
            .and_then(|length| length.to_str().ok()?.parse::<u64>().ok())
            .is_some_and(|length| length > max_bytes)
        {
            return TeamIconWrite::TooLarge;
        }
        tokio::select! {
            biased;
            _ = cancel.cancelled() => TeamIconWrite::Unconfirmed,
            _ = self.owner.cancelled() => TeamIconWrite::Unconfirmed,
            reply = account.dispatch(|token| async move {
                token.authorize(&mut request);
                let response = self.http.send(request).await;
                stop.cancel();
                let completed = match consumed.try_recv() {
                    Ok(Err(SourceError::TooLarge)) => return Ok(TeamIconWrite::TooLarge),
                    Ok(Ok(())) => true,
                    _ => false,
                };
                let Ok(mut response) = response else {
                    return Ok(TeamIconWrite::Unconfirmed);
                };
                Ok(match response.status() {
                    StatusCode::UNAUTHORIZED => TeamIconWrite::Unauthorized,
                    StatusCode::FORBIDDEN => TeamIconWrite::Refused,
                    StatusCode::PAYLOAD_TOO_LARGE => TeamIconWrite::TooLarge,
                    StatusCode::BAD_REQUEST => {
                        let (error, _) = app_error::read_with_presence(
                            &mut response,
                            true,
                            |bytes| token.appears_in(bytes),
                        ).await;
                        if error.id.as_deref() == Some("api.team.set_team_icon.too_large.app_error") {
                            TeamIconWrite::TooLarge
                        } else {
                            TeamIconWrite::Unconfirmed
                        }
                    }
                    StatusCode::OK if completed => {
                        let confirmed = limited_body(&mut response, 4096)
                            .await
                            .and_then(|bytes| serde_json::from_slice::<Receipt>(&bytes).ok())
                            .is_some_and(|receipt| receipt.status == "OK");
                        if confirmed { TeamIconWrite::Applied } else { TeamIconWrite::Unconfirmed }
                    }
                    _ => TeamIconWrite::Unconfirmed,
                })
            }) => reply.unwrap_or(TeamIconWrite::Unauthorized),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn team_icon_multipart_metadata_uses_image_bytes() {
        assert_eq!(
            image_format(b"\x89PNG\r\n\x1a\n"),
            Some(("image/png", "team-icon.png"))
        );
        assert_eq!(
            image_format(b"\xff\xd8\xffstart"),
            Some(("image/jpeg", "team-icon.jpg"))
        );
        assert_eq!(
            image_format(b"BMheader"),
            Some(("image/bmp", "team-icon.bmp"))
        );
        assert_eq!(image_format(b"GIF89a00"), None);
    }

    #[cfg(not(target_os = "android"))]
    #[tokio::test]
    async fn uploads_one_signed_image_and_reports_size_failures() {
        use crate::{
            device_document::DocumentInfo,
            native_http::NativeHttp,
            sessions::fixture::{TestVault, using},
        };
        use tokio::{
            io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
            net::TcpListener,
        };
        use tokio_rustls::{
            TlsAcceptor,
            rustls::{ServerConfig, pki_types::PrivatePkcs8KeyDer},
        };

        let team_id = "t".repeat(26);
        let address = format!("/install/api/v4/teams/{team_id}/image");
        let image = b"\x89PNG\r\n\x1a\nfixture";
        let identity = rcgen::generate_simple_self_signed(vec!["127.0.0.1".into()]).unwrap();
        let cert = identity.cert.der();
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
        let base = format!("https://{}/install", listener.local_addr().unwrap());
        let fixture = tokio::spawn(async move {
            let saved = br#"{"status":"OK"}"#;
            let too_large =
                br#"{"id":"api.team.set_team_icon.too_large.app_error","status_code":400}"#;
            for (status, receipt) in [
                ("200 OK", saved.as_slice()),
                ("400 Bad Request", too_large.as_slice()),
            ] {
                let (socket, _) = listener.accept().await.unwrap();
                let mut socket = acceptor.accept(socket).await.unwrap();
                let mut reader = BufReader::new(&mut socket);
                let mut line = String::new();
                reader.read_line(&mut line).await.unwrap();
                assert_eq!(line, format!("POST {address} HTTP/1.1\r\n"));
                let mut length = 0;
                let mut signed = false;
                loop {
                    line.clear();
                    assert!(reader.read_line(&mut line).await.unwrap() > 0);
                    if line == "\r\n" {
                        break;
                    }
                    let (header, value) = line.trim_end().split_once(": ").unwrap();
                    if header.eq_ignore_ascii_case("content-length") {
                        length = value.parse::<usize>().unwrap();
                    }
                    if header.eq_ignore_ascii_case("authorization") {
                        signed = value == "Bearer team-icon-fixture-session";
                    }
                }
                assert!(signed);
                let mut body = vec![0; length];
                reader.read_exact(&mut body).await.unwrap();
                assert!(body.windows(image.len()).any(|part| part == image));
                let form = String::from_utf8_lossy(&body).to_ascii_lowercase();
                assert!(form.contains("name=\"image\"; filename=\"team-icon.png\""));
                assert!(form.contains("content-type: image/png"));
                assert_eq!(form.matches("content-disposition:").count(), 1);
                socket
                    .write_all(
                        format!(
                            "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                            receipt.len()
                        )
                        .as_bytes(),
                    )
                    .await
                    .unwrap();
                socket.write_all(receipt).await.unwrap();
            }
            let (socket, _) = listener.accept().await.unwrap();
            let mut socket = acceptor.accept(socket).await.unwrap();
            let mut incomplete = Vec::new();
            let _ = socket.read_to_end(&mut incomplete).await;
        });
        let accounts = using(Arc::new(TestVault::default()));
        let signed_user = "a".repeat(26);
        accounts
            .activate(&base, &signed_user, "team-icon-fixture-session")
            .await
            .unwrap();
        let ca = reqwest::Certificate::from_der(cert).unwrap();
        let connection = RestConnection::with_client(&base, || {
            NativeHttp::with_policy(move |builder| builder.no_proxy().tls_certs_only([ca.clone()]))
        })
        .unwrap()
        .for_account(&accounts, &signed_user)
        .await
        .unwrap();
        let choose = |size| {
            SelectedDocument::from_pasted_image(
                DocumentInfo {
                    name: "chosen.png".into(),
                    size,
                    mime_type: None,
                },
                image.to_vec(),
            )
        };
        let cancel = CancellationToken::new();
        let size = image.len() as u64;
        let known = choose(Some(size)).await.unwrap();
        assert_eq!(
            connection
                .upload_team_icon(&team_id, size, known.clone(), &cancel)
                .await,
            TeamIconWrite::TooLarge,
        );
        assert_eq!(
            connection
                .upload_team_icon(&team_id, 4096, known.clone(), &cancel)
                .await,
            TeamIconWrite::Applied,
        );
        assert_eq!(
            connection
                .upload_team_icon(&team_id, 4096, known, &cancel)
                .await,
            TeamIconWrite::TooLarge,
        );
        assert_eq!(
            connection
                .upload_team_icon(&team_id, size - 1, choose(None).await.unwrap(), &cancel)
                .await,
            TeamIconWrite::TooLarge,
        );
        tokio::time::timeout(std::time::Duration::from_secs(3), fixture)
            .await
            .unwrap()
            .unwrap();
    }
}
