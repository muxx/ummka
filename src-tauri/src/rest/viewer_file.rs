//! The file-specific grant used before an Android handoff. The server owns identity, name and MIME.
use crate::history::DocumentPost;
use serde::Deserialize;

#[derive(Deserialize)]
struct Descriptor {
    id: String,
    #[serde(default)]
    post_id: String,
    channel_id: String,
    name: String,
    extension: Option<String>,
    #[serde(default)]
    archived: bool,
    #[serde(default)]
    mime_type: String,
}

pub(crate) struct ViewerFile {
    pub(crate) channel: String,
    pub(crate) name: String,
    pub(crate) mime: String,
    pub(crate) extension: Option<String>,
}

fn descriptor(raw: &[u8], post: &str, file: &str) -> Option<ViewerFile> {
    if raw.iter().find(|byte| !byte.is_ascii_whitespace()) != Some(&b'{') {
        return None;
    }
    let parsed: Descriptor = serde_json::from_slice(raw).ok()?;
    if parsed.archived
        || parsed.id != file
        || parsed.post_id != post
        || !super::is_mattermost_id(&parsed.channel_id)
        || parsed.name.trim().is_empty()
        || matches!(parsed.name.as_str(), "." | "..")
        || parsed.name.len() > 255
        || parsed
            .name
            .chars()
            .any(|c| c.is_control() || matches!(c, '/' | '\\'))
    {
        return None;
    }
    let mime = if parsed.mime_type.is_empty() {
        "application/octet-stream".to_owned()
    } else {
        let value = parsed.mime_type.parse::<mime::Mime>().ok()?;
        if value.type_() == mime::STAR || value.subtype() == mime::STAR {
            return None;
        }
        value.essence_str().to_owned()
    };
    Some(ViewerFile {
        channel: parsed.channel_id,
        name: parsed.name,
        extension: parsed.extension,
        mime,
    })
}

pub(crate) enum ViewerFileError {
    Transport(super::TransportError),
    Server {
        error: crate::app_error::PublicError,
        history_limited: bool,
    },
    UnexpectedStatus(u16),
    InvalidFile,
    Cancelled,
}
impl std::fmt::Display for ViewerFileError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Transport(error) => error.fmt(f),
            Self::Server {
                error,
                history_limited,
            } => write!(
                f,
                "File information refused (HTTP {}, history limited: {history_limited})",
                error.status_code
            ),
            Self::UnexpectedStatus(status) => {
                write!(f, "Unexpected file information status {status}")
            }
            Self::InvalidFile => f.write_str("Invalid file information"),
            Self::Cancelled => f.write_str("File information read cancelled"),
        }
    }
}

impl From<super::TransportError> for ViewerFileError {
    fn from(cause: super::TransportError) -> Self {
        Self::Transport(cause)
    }
}

async fn read(
    mut response: reqwest::Response,
    token: &crate::sessions::SessionToken,
    post: &str,
    file: &str,
) -> Result<ViewerFile, ViewerFileError> {
    use crate::{app_error, native_http::limited_body};
    use reqwest::StatusCode;
    let status = response.status();
    if status.is_client_error() || status.is_server_error() {
        const RETENTION: &str = "first-inaccessible-file-time";
        let history_limited = response.headers().get_all(RETENTION).iter().any(|value| {
            app_error::retention_marker(status, RETENTION, value.as_bytes())
                && !token.appears_in(value.as_bytes())
        });
        return Err(ViewerFileError::Server {
            error: app_error::read(&mut response, |bytes| token.appears_in(bytes)).await,
            history_limited,
        });
    }
    if status != StatusCode::OK {
        return Err(ViewerFileError::UnexpectedStatus(status.as_u16()));
    }
    limited_body(&mut response, 1024 * 1024)
        .await
        .and_then(|data| descriptor(&data, post, file))
        .filter(|item| {
            !token.appears_in(item.name.as_bytes()) && !token.appears_in(item.mime.as_bytes())
        })
        .ok_or(ViewerFileError::InvalidFile)
}

#[derive(Deserialize)]
struct AttachmentPost {
    id: String,
    channel_id: String,
    root_id: String,
    delete_at: i64,
    create_at: i64,
    file_ids: Vec<String>,
}

impl AttachmentPost {
    fn checked_post(
        self,
        channel: &str,
        post: &str,
        file: &str,
    ) -> Result<DocumentPost, ViewerFileError> {
        if self.id != post
            || self.channel_id != channel
            || self.create_at <= 0
            || self.delete_at != 0
            || !self.file_ids.iter().any(|id| id == file)
        {
            return Err(ViewerFileError::InvalidFile);
        }
        if !self.root_id.is_empty()
            && (!super::is_mattermost_id(&self.root_id) || self.root_id == post)
        {
            return Err(ViewerFileError::InvalidFile);
        }
        Ok(DocumentPost {
            created: self.create_at,
            root: (!self.root_id.is_empty()).then_some(self.root_id),
        })
    }
}

impl super::RestConnection {
    pub(crate) async fn attachment_post(
        &self,
        channel: &str,
        post: &str,
        file: &str,
    ) -> Result<DocumentPost, ViewerFileError> {
        let mut response = self.signed_post(post).await?;
        if response.status() != reqwest::StatusCode::OK {
            return Err(ViewerFileError::UnexpectedStatus(
                response.status().as_u16(),
            ));
        }
        let bytes = crate::native_http::limited_body(&mut response, super::MAX_POST_BYTES)
            .await
            .ok_or(ViewerFileError::InvalidFile)?;
        let source: AttachmentPost =
            serde_json::from_slice(&bytes).map_err(|_| ViewerFileError::InvalidFile)?;
        source.checked_post(channel, post, file)
    }

    pub(crate) async fn viewer_file(
        &self,
        post: &str,
        file: &str,
        cancel: &tokio_util::sync::CancellationToken,
    ) -> Result<ViewerFile, ViewerFileError> {
        use super::TransportError;
        use reqwest::{Method, Request};
        let account = self
            .account
            .as_ref()
            .ok_or(TransportError::SessionUnavailable)?;
        let mut url = self.base.clone();
        url.path_segments_mut()
            .map_err(|_| TransportError::OutsideInstallation)?
            .pop_if_empty()
            .extend(["api", "v4", "files", file, "info"]);
        let mut request = Request::new(Method::GET, url);
        self.check_request(&request)?;
        tokio::select! {
            biased;
            _ = cancel.cancelled() => Err(ViewerFileError::Cancelled),
            result = account.dispatch(|token| async move {
                token.authorize(&mut request);
                Ok(read(self.http.send(request).await?, &token, post, file).await)
            }) => result?,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn published_text_requires_a_live_post_with_the_selected_attachment() {
        let post = "p".repeat(26);
        let channel = "c".repeat(26);
        let file = "f".repeat(26);
        let root = "r".repeat(26);
        let source = json!({"id":post,"channel_id":channel,"file_ids":[file],"root_id":root,"create_at":100,"delete_at":0});
        let check = |value| {
            serde_json::from_value::<AttachmentPost>(value)
                .ok()?
                .checked_post(&channel, &post, &file)
                .ok()
        };
        assert_eq!(
            check(source.clone()),
            Some(DocumentPost {
                root: Some(root),
                created: 100
            })
        );
        let mut top = source.clone();
        top["root_id"] = json!("");
        assert_eq!(
            check(top),
            Some(DocumentPost {
                root: None,
                created: 100
            })
        );
        for (field, invalid) in [
            ("id", json!(channel)),
            ("channel_id", json!(post)),
            ("file_ids", json!([])),
            ("delete_at", json!(1)),
            ("root_id", json!(post)),
            ("root_id", json!("invalid")),
        ] {
            let mut item = source.clone();
            item[field] = invalid;
            assert_eq!(check(item), None);
        }
    }

    #[test]
    fn only_the_selected_published_file_has_a_usable_display_name_and_media_type() {
        let post = "p".repeat(26);
        let file = "f".repeat(26);
        let source = json!({"id":file,"post_id":post,"channel_id":"c".repeat(26),"name":"Чек (1).pdf","mime_type":"application/pdf; charset=binary"});
        let parse = |value: &serde_json::Value| {
            descriptor(&serde_json::to_vec(value).unwrap(), &post, &file)
        };
        assert!(
            parse(&json!([
                file,
                post,
                "c".repeat(26),
                "wrong.pdf",
                "application/pdf"
            ]))
            .is_none()
        );
        let normal = parse(&source).unwrap();
        assert_eq!(
            (normal.name.as_str(), normal.mime.as_str()),
            ("Чек (1).pdf", "application/pdf")
        );
        for (key, value) in [
            ("id", "else"),
            ("post_id", ""),
            ("channel_id", "/path"),
            ("name", "../report"),
            ("name", ""),
            ("mime_type", "text/*"),
            ("mime_type", "broken"),
        ] {
            let mut wrong = source.clone();
            wrong[key] = json!(value);
            assert!(parse(&wrong).is_none(), "{key}");
        }
        let mut sparse = source.clone();
        sparse["name"] = json!("notes");
        sparse["extension"] = json!("md");
        sparse["mime_type"] = json!("application/octet-stream");
        let text = parse(&sparse).unwrap();
        assert!(crate::history::text_document(
            Some(&text.mime),
            text.extension.as_deref(),
            Some(&text.name)
        ));
        let mut unknown = source;
        unknown.as_object_mut().unwrap().remove("mime_type");
        assert_eq!(parse(&unknown).unwrap().mime, "application/octet-stream");
    }
}
