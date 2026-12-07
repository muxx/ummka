use super::*;
use rustix::fs::{Mode, OFlags, open};
#[cfg(target_os = "linux")]
use std::path::PathBuf;
use std::{fs::File, os::unix::fs::MetadataExt, path::Path};

#[cfg(target_os = "macos")]
use super::macos::{ScopedUrl as Locator, selected_path as path};
#[cfg(target_os = "linux")]
type Locator = PathBuf;

pub(super) struct SystemLocation {
    locator: Locator,
    device: u64,
    inode: u64,
}

#[cfg(target_os = "linux")]
fn path(locator: &Path) -> Result<PathBuf, DocumentUnavailable> {
    if !locator.is_absolute() {
        return Err(DocumentUnavailable);
    }
    Ok(locator.to_owned())
}

fn read_file(path: &Path) -> Result<(File, std::fs::Metadata), DocumentUnavailable> {
    // A picker result may have been replaced by a FIFO since selection.
    let fd = open(
        path,
        OFlags::RDONLY | OFlags::CLOEXEC | OFlags::NONBLOCK,
        Mode::empty(),
    )
    .map_err(|_| DocumentUnavailable)?;
    let file = File::from(fd);
    let meta = file.metadata().map_err(|_| DocumentUnavailable)?;
    if !meta.is_file() {
        return Err(DocumentUnavailable);
    }
    Ok((file, meta))
}

pub(super) fn selected(locator: Locator) -> Result<Arc<SelectedDocument>, DocumentUnavailable> {
    let path = path(&locator)?;
    let (_, meta) = read_file(&path)?;
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or(DocumentUnavailable)?;
    if !crate::rest::file_upload::file_name(name) {
        return Err(DocumentUnavailable);
    }
    Ok(Arc::new(SelectedDocument {
        info: DocumentInfo {
            name: name.to_owned(),
            size: Some(meta.len()),
            mime_type: None,
        },
        location: Location::System(SystemLocation {
            locator,
            device: meta.dev(),
            inode: meta.ino(),
        }),
    }))
}

#[cfg(target_os = "linux")]
impl SelectedDocument {
    /// The caller obtains this path from the native desktop selection.
    pub async fn from_selected_path(path: PathBuf) -> Result<Arc<Self>, DocumentUnavailable> {
        tokio::task::spawn_blocking(move || selected(path))
            .await
            .map_err(|_| DocumentUnavailable)?
    }
}

impl SystemLocation {
    pub(super) async fn open(
        &self,
        source: Arc<SelectedDocument>,
    ) -> Result<OpenedDocument, DocumentUnavailable> {
        let path = path(&self.locator)?;
        let device = self.device;
        let inode = self.inode;
        tokio::task::spawn_blocking(move || {
            let (file, meta) = read_file(&path)?;
            if device != meta.dev() || inode != meta.ino() || source.info.size != Some(meta.len()) {
                return Err(DocumentUnavailable);
            }
            Ok(OpenedDocument {
                reader: Box::pin(tokio::fs::File::from_std(file)),
                length: source.info.size,
                _source: source,
            })
        })
        .await
        .map_err(|_| DocumentUnavailable)?
    }
}
