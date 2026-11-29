use objc2::rc::Retained;
use objc2_foundation::{
    NSFileManager, NSFileManagerItemReplacementOptions, NSSearchPathDirectory,
    NSSearchPathDomainMask, NSURL,
};
use std::{
    fs, io,
    os::unix::fs::OpenOptionsExt,
    path::PathBuf,
    pin::Pin,
    task::{Context, Poll, ready},
};
use tokio::io::AsyncWrite;

pub(super) struct PickedFile {
    url: Retained<NSURL>,
    path: PathBuf,
    replace: bool,
    scoped: bool,
}
impl PickedFile {
    pub(super) fn selected(url: Retained<NSURL>) -> io::Result<Self> {
        let path = url.to_file_path().ok_or_else(inaccessible)?;
        // The system panel returned this URL for the user's selection. Balance every successful access.
        let scoped = unsafe { url.startAccessingSecurityScopedResource() };
        let mut result = Self {
            url,
            path,
            scoped,
            replace: false,
        };
        result.replace = match fs::symlink_metadata(&result.path) {
            Ok(meta) if meta.is_file() => true,
            Ok(_) => return Err(inaccessible()),
            Err(e) if e.kind() == io::ErrorKind::NotFound => false,
            Err(e) => return Err(e),
        };
        Ok(result)
    }
}
impl Drop for PickedFile {
    fn drop(&mut self) {
        if self.scoped {
            // This value owns exactly one successful start from selected().
            unsafe {
                self.url.stopAccessingSecurityScopedResource();
            }
        }
    }
}

/// The user-approved file stays untouched until the successful final flush from the signed transfer.
/// Keep the payload and its system replacement directory private, even if the device runs out of space.
pub(super) struct Destination {
    stream: tokio::fs::File,
    directory: PathBuf,
    partial: PathBuf,
    target: PickedFile,
    published: bool,
}

fn inaccessible() -> io::Error {
    io::Error::other("File destination unavailable")
}

impl Destination {
    pub(super) fn open(target: PickedFile) -> io::Result<Self> {
        let directory = NSFileManager::defaultManager()
            .URLForDirectory_inDomain_appropriateForURL_create_error(
                NSSearchPathDirectory::ItemReplacementDirectory,
                NSSearchPathDomainMask::UserDomainMask,
                Some(&target.url),
                true,
            )
            .map_err(|_| inaccessible())?
            .to_file_path()
            .ok_or_else(inaccessible)?;
        let partial = directory.join("payload");
        let file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&partial)
            .inspect_err(|_| {
                let _ = fs::remove_dir(&directory);
            })?;
        Ok(Self {
            stream: tokio::fs::File::from_std(file),
            directory,
            partial,
            target,
            published: false,
        })
    }
    pub(super) fn staging_stream(&mut self) -> &mut tokio::fs::File {
        &mut self.stream
    }

    pub(super) fn publish(&mut self) -> io::Result<()> {
        if !self.published {
            if self.target.replace {
                let replacement = NSURL::from_file_path(&self.partial).ok_or_else(inaccessible)?;
                NSFileManager::defaultManager()
                    .replaceItemAtURL_withItemAtURL_backupItemName_options_resultingItemURL_error(
                        &self.target.url,
                        &replacement,
                        None,
                        NSFileManagerItemReplacementOptions::empty(),
                        None,
                    )
                    .map_err(|_| inaccessible())?;
            } else {
                rustix::fs::renameat_with(
                    rustix::fs::CWD,
                    &self.partial,
                    rustix::fs::CWD,
                    &self.target.path,
                    rustix::fs::RenameFlags::NOREPLACE,
                )?;
            }
            self.published = true;
        }
        Ok(())
    }
}
impl Drop for Destination {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.partial);
        let _ = fs::remove_dir(&self.directory);
    }
}
impl AsyncWrite for Destination {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        bytes: &[u8],
    ) -> Poll<io::Result<usize>> {
        Pin::new(&mut self.stream).poll_write(cx, bytes)
    }
    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        ready!(Pin::new(&mut self.stream).poll_flush(cx))?;
        // Complete synchronously within the account guard: cancellation cannot report failure after publication.
        Poll::Ready(self.publish())
    }
    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.stream).poll_shutdown(cx)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::AsyncWriteExt;
    fn pick(path: &std::path::Path) -> PickedFile {
        PickedFile::selected(NSURL::from_file_path(path).unwrap()).unwrap()
    }
    #[tokio::test]
    async fn only_a_completed_export_changes_the_selected_file() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("Пример.pdf");
        fs::write(&path, b"keep").unwrap();
        let mut partial = Destination::open(pick(&path)).unwrap();
        let staging = partial.directory.clone();
        partial.write_all(b"incomplete").await.unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"keep");
        drop(partial);
        assert_eq!(fs::read(&path).unwrap(), b"keep");
        assert!(!staging.exists());
        let mut exact = Destination::open(pick(&path)).unwrap();
        exact.write_all(b"new").await.unwrap();
        exact.flush().await.unwrap();
        drop(exact);
        assert_eq!(fs::read(&path).unwrap(), b"new");
        let empty = folder.path().join("empty");
        let mut zero = Destination::open(pick(&empty)).unwrap();
        zero.flush().await.unwrap();
        drop(zero);
        assert!(fs::read(&empty).unwrap().is_empty());
        let raced = folder.path().join("raced");
        let mut first = Destination::open(pick(&raced)).unwrap();
        let stage = first.directory.clone();
        first.write_all(b"loser").await.unwrap();
        fs::write(&raced, b"winner").unwrap();
        assert!(first.flush().await.is_err());
        drop(first);
        assert_eq!(fs::read(&raced).unwrap(), b"winner");
        assert!(!stage.exists());
    }
}
