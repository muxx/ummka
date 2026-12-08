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
    // This descriptor keeps the selected inode allocated between independent reads.
    original: Arc<File>,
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
    let (original, meta) = read_file(&path)?;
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
            original: Arc::new(original),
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
        start: u64,
    ) -> Result<OpenedDocument, DocumentUnavailable> {
        let path = path(&self.locator)?;
        let original = self.original.clone();
        tokio::task::spawn_blocking(move || {
            let (mut file, meta) = read_file(&path)?;
            let selected = original.metadata().map_err(|_| DocumentUnavailable)?;
            if selected.dev() != meta.dev()
                || selected.ino() != meta.ino()
                || source.info.size != Some(meta.len())
            {
                return Err(DocumentUnavailable);
            }
            if start > 0 {
                std::io::Seek::seek(&mut file, std::io::SeekFrom::Start(start))
                    .map_err(|_| DocumentUnavailable)?;
            }
            Ok(OpenedDocument {
                reader: Box::pin(tokio::fs::File::from_std(file)),
                length: Some(meta.len().saturating_sub(start)),
                _source: source,
            })
        })
        .await
        .map_err(|_| DocumentUnavailable)?
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn selection_retains_the_original_file_even_without_a_reader() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("selected.txt");
        std::fs::write(&path, b"selected").unwrap();
        #[cfg(target_os = "linux")]
        let source = SelectedDocument::from_selected_path(path.clone())
            .await
            .unwrap();
        #[cfg(target_os = "macos")]
        let source = SelectedDocument::from_panel_url(
            objc2_foundation::NSURL::from_file_path(&path).unwrap(),
        )
        .await
        .unwrap();

        std::fs::remove_file(&path).unwrap();
        let Location::System(location) = &source.location else {
            panic!("native selection expected")
        };
        // The unlinked original is still held even before the first upload starts.
        assert_eq!(location.original.metadata().unwrap().nlink(), 0);
        assert!(source.open().await.is_err());
        std::fs::write(&path, b"new file").unwrap();
        assert!(source.open().await.is_err());
    }
}
