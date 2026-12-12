use std::{
    fs::{self, File, OpenOptions},
    io,
    path::Path,
};

pub(super) fn directory(path: &Path) -> io::Result<()> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    builder.create(path)
}

pub(super) fn private_file() -> OpenOptions {
    let mut options = OpenOptions::new();
    options.read(true).write(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options
}

#[derive(Debug)]
pub(crate) struct FileReservation(File);

impl Drop for FileReservation {
    fn drop(&mut self) {
        // A child starting concurrently can still hold a duplicate descriptor.
        // Release ownership now even if that descriptor hasn't closed on exec yet.
        #[cfg(target_os = "android")]
        let _ = rustix::fs::flock(&self.0, rustix::fs::FlockOperation::Unlock);
        #[cfg(not(target_os = "android"))]
        let _ = self.0.unlock();
    }
}

impl FileReservation {
    pub(super) fn try_open(path: &Path) -> io::Result<Option<Self>> {
        let file = private_file().create(true).truncate(false).open(path)?;
        Ok(try_exclusive(&file)?.then(|| Self(file)))
    }
}

#[cfg(target_os = "android")]
pub(super) fn try_exclusive(file: &File) -> io::Result<bool> {
    // Rust 1.95 reports Unsupported for File::try_lock on Android.
    use rustix::fs::{FlockOperation, flock};
    match flock(file, FlockOperation::NonBlockingLockExclusive) {
        Ok(()) => Ok(true),
        Err(rustix::io::Errno::WOULDBLOCK) => Ok(false),
        Err(error) => Err(error.into()),
    }
}

#[cfg(not(target_os = "android"))]
pub(super) fn try_exclusive(file: &File) -> io::Result<bool> {
    match file.try_lock() {
        Ok(()) => Ok(true),
        Err(std::fs::TryLockError::WouldBlock) => Ok(false),
        Err(std::fs::TryLockError::Error(error)) => Err(error),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dropping_the_writer_unlocks_even_when_a_duplicate_descriptor_is_still_open() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("reservation");
        let writer = FileReservation::try_open(&path).unwrap().unwrap();
        let duplicate = writer.0.try_clone().unwrap();
        assert!(FileReservation::try_open(&path).unwrap().is_none());
        drop(writer);
        let next = FileReservation::try_open(&path).unwrap().unwrap();
        drop(duplicate);
        assert!(FileReservation::try_open(&path).unwrap().is_none());
        drop(next);
        assert!(FileReservation::try_open(&path).unwrap().is_some());
    }
}
