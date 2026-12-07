use objc2::rc::Retained;
use objc2_foundation::{
    NSFileManager, NSFileManagerItemReplacementOptions, NSSearchPathDirectory,
    NSSearchPathDomainMask, NSURL,
};
use std::{fs, io, os::unix::fs::OpenOptionsExt, path::PathBuf};

pub(in crate::rest_ipc::file_export) struct PickedFile {
    url: Retained<NSURL>,
    path: PathBuf,
    replace: bool,
    scoped: bool,
}
impl PickedFile {
    #[cfg(test)]
    pub(in crate::rest_ipc::file_export) fn for_test(path: &std::path::Path) -> io::Result<Self> {
        Self::selected(NSURL::from_file_path(path).ok_or_else(inaccessible)?)
    }

    pub(in crate::rest_ipc::file_export) fn selected(url: Retained<NSURL>) -> io::Result<Self> {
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

/// The user-approved file stays untouched until the signed operation publishes the finished stream.
/// Keep the payload and its system replacement directory private, even if the device runs out of space.
pub(in crate::rest_ipc::file_export) struct Destination {
    stream: tokio::fs::File,
    directory: PathBuf,
    partial: PathBuf,
    target: PickedFile,
}

fn inaccessible() -> io::Error {
    io::Error::other("File destination unavailable")
}

impl Destination {
    pub(in crate::rest_ipc::file_export) fn open(target: PickedFile) -> io::Result<Self> {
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
        })
    }
    #[cfg(test)]
    pub(super) fn staging_path(&self) -> PathBuf {
        self.directory.clone()
    }
    pub(in crate::rest_ipc::file_export) fn staging_stream(&mut self) -> &mut tokio::fs::File {
        &mut self.stream
    }

    pub(in crate::rest_ipc::file_export) fn publish(self) -> io::Result<()> {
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
        Ok(())
    }
}
impl Drop for Destination {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.partial);
        let _ = fs::remove_dir(&self.directory);
    }
}
