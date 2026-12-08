//! Native picker results can reopen just the selected document. The system locator stays native.
use std::{
    fmt, io,
    pin::Pin,
    sync::Arc,
    task::{Context, Poll},
};
use tokio::io::{AsyncRead, ReadBuf};

#[cfg(any(target_os = "android", target_os = "macos", target_os = "linux"))]
pub mod picker;

#[cfg(target_os = "android")]
mod android;
#[cfg(target_os = "android")]
use android::SystemLocation;
#[cfg(all(target_os = "android", feature = "native-http-check"))]
pub(crate) use android::checks::verify as check_android;
#[cfg(any(target_os = "macos", target_os = "linux"))]
mod desktop;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(any(target_os = "macos", target_os = "linux"))]
use desktop::SystemLocation;

#[derive(Clone, Debug, Eq, PartialEq, serde::Deserialize)]
pub struct DocumentInfo {
    pub name: String,
    pub size: Option<u64>,
    pub mime_type: Option<String>,
}

#[derive(Debug, Eq, PartialEq)]
pub struct DocumentUnavailable;
impl fmt::Display for DocumentUnavailable {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("The selected document is no longer available")
    }
}
impl std::error::Error for DocumentUnavailable {}

enum Location {
    #[cfg(any(target_os = "android", target_os = "macos", target_os = "linux"))]
    System(SystemLocation),
    Temporary(tempfile::NamedTempFile),
}

pub struct SelectedDocument {
    info: DocumentInfo,
    location: Location,
}
impl SelectedDocument {
    pub async fn open(self: &Arc<Self>) -> Result<OpenedDocument, DocumentUnavailable> {
        self.reader(None).await
    }

    pub(crate) async fn open_at(
        self: &Arc<Self>,
        start: u64,
    ) -> Result<OpenedDocument, DocumentUnavailable> {
        self.reader(Some(start)).await
    }

    async fn reader(
        self: &Arc<Self>,
        start: Option<u64>,
    ) -> Result<OpenedDocument, DocumentUnavailable> {
        match &self.location {
            #[cfg(target_os = "android")]
            Location::System(location) => location.open(self.clone(), start).await,
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            Location::System(location) => location.open(self.clone(), start.unwrap_or(0)).await,
            Location::Temporary(file) => {
                let start = start.unwrap_or(0);
                let mut file =
                    tokio::fs::File::from_std(file.reopen().map_err(|_| DocumentUnavailable)?);
                if start > 0 {
                    tokio::io::AsyncSeekExt::seek(&mut file, std::io::SeekFrom::Start(start))
                        .await
                        .map_err(|_| DocumentUnavailable)?;
                }
                Ok(OpenedDocument {
                    reader: Box::pin(file),
                    length: self.info.size.map(|size| size.saturating_sub(start)),
                    _source: self.clone(),
                })
            }
        }
    }

    pub async fn from_pasted_image(
        info: DocumentInfo,
        bytes: Vec<u8>,
    ) -> Result<Arc<Self>, DocumentUnavailable> {
        use std::io::Write;
        tokio::task::spawn_blocking(move || {
            let mut file = tempfile::NamedTempFile::new().map_err(|_| DocumentUnavailable)?;
            file.write_all(&bytes).map_err(|_| DocumentUnavailable)?;
            Ok(Arc::new(Self {
                info,
                location: Location::Temporary(file),
            }))
        })
        .await
        .map_err(|_| DocumentUnavailable)?
    }

    #[cfg(target_os = "android")]
    fn from_capture(file: tempfile::NamedTempFile) -> Result<Arc<Self>, DocumentUnavailable> {
        let size = file
            .as_file()
            .metadata()
            .map_err(|_| DocumentUnavailable)?
            .len();
        let name = file
            .path()
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or(DocumentUnavailable)?
            .to_owned();
        Ok(Arc::new(Self {
            info: DocumentInfo {
                name,
                size: Some(size),
                mime_type: Some("image/jpeg".into()),
            },
            location: Location::Temporary(file),
        }))
    }
    pub fn info(&self) -> &DocumentInfo {
        &self.info
    }
}

pub struct OpenedDocument {
    reader: Pin<Box<dyn AsyncRead + Send>>,
    pub length: Option<u64>,
    // The OS grant must outlive the reader, including when its draft removes the selection.
    _source: Arc<SelectedDocument>,
}
impl AsyncRead for OpenedDocument {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        self.reader.as_mut().poll_read(cx, buf)
    }
}

#[cfg(test)]
mod tests;
