use super::{AccountHistory, HistoryError};
use crate::rest::original_cache::OriginalError;
use crate::sessions::Account;
use sha2::{Digest, Sha256};
use std::fmt::Write;
use std::fs::{self, File, OpenOptions};
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};

fn hex(bytes: &[u8]) -> String {
    let mut value = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        write!(value, "{byte:02x}").expect("writing to a string is infallible");
    }
    value
}

pub(crate) struct OriginalLocations {
    cache: PathBuf,
    locks: PathBuf,
}

impl OriginalLocations {
    pub(crate) fn new(private: &Path, cache: &Path, account: &Account) -> Self {
        let mut digest = Sha256::new();
        digest.update(account.installation().as_bytes());
        digest.update([0]);
        digest.update(account.user_id().as_bytes());
        let scope = hex(&digest.finalize());
        Self {
            cache: cache.join("originals").join(&scope),
            // The OS may evict the entire cache while a writer is active. Its reservation must survive.
            locks: private.join("original-writers").join(scope),
        }
    }

    // Call only with the platform credential writer held, after retiring the previous HistoryOwner.
    pub(crate) fn retire(&self) -> io::Result<()> {
        remove_directory(&self.cache.join("pending"))?;
        remove_directory(&self.locks)
    }

    pub(crate) fn purge(&self) -> io::Result<()> {
        remove_directory(&self.cache)?;
        remove_directory(&self.locks)
    }

    fn ready(&self, key: &str) -> PathBuf {
        // Mattermost IDs can differ only in case, including on a case-insensitive filesystem.
        self.cache.join("ready").join(hex(key.as_bytes()))
    }
}

fn remove_directory(path: &Path) -> io::Result<()> {
    match fs::remove_dir_all(path) {
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(()),
        result => result,
    }
}

fn directory(path: &Path) -> io::Result<()> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    builder.create(path)
}

fn private_file() -> OpenOptions {
    let mut options = OpenOptions::new();
    options.read(true).write(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options
}

#[cfg(target_os = "android")]
fn reserve(file: &File) -> Result<(), OriginalError> {
    // Rust 1.95 exposes File::try_lock on Android but always returns Unsupported there.
    // Android's kernel supports the same open-file-description lock as macOS.
    use rustix::fs::{FlockOperation, flock};
    match flock(file, FlockOperation::NonBlockingLockExclusive) {
        Ok(()) => Ok(()),
        Err(rustix::io::Errno::WOULDBLOCK) => Err(OriginalError::Busy),
        Err(error) => Err(io::Error::from(error).into()),
    }
}

#[cfg(not(target_os = "android"))]
fn reserve(file: &File) -> Result<(), OriginalError> {
    match file.try_lock() {
        Ok(()) => Ok(()),
        Err(std::fs::TryLockError::WouldBlock) => Err(OriginalError::Busy),
        Err(std::fs::TryLockError::Error(error)) => Err(error.into()),
    }
}

fn reserve_named(file: &File, path: &Path) -> Result<(), OriginalError> {
    reserve(file)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        // A dropping writer may have unlinked the file after this caller opened it.
        // An exclusive lock on that former inode would not exclude a third writer.
        let named = match fs::metadata(path) {
            Ok(named) => named,
            Err(error) if error.kind() == ErrorKind::NotFound => {
                return Err(OriginalError::Busy);
            }
            Err(error) => return Err(error.into()),
        };
        let acquired = file.metadata()?;
        if (named.dev(), named.ino()) != (acquired.dev(), acquired.ino()) {
            return Err(OriginalError::Busy);
        }
    }
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

fn cached(path: &Path) -> io::Result<Option<File>> {
    match File::open(path) {
        Ok(file) if file.metadata()?.is_file() => Ok(Some(file)),
        Ok(_) => Err(io::Error::from(ErrorKind::InvalidData)),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

pub(crate) struct OriginalAttempt {
    _guard: File,
    lock: PathBuf,
    partial: PathBuf,
    ready: PathBuf,
}

impl Drop for OriginalAttempt {
    fn drop(&mut self) {
        // Names include the generation. An old transfer's cleanup cannot remove a new login's files.
        let _ = fs::remove_file(&self.partial);
        let _ = fs::remove_file(&self.lock);
    }
}

pub(crate) enum OriginalStart {
    Cached(File),
    Write(OriginalAttempt, File),
}

impl AccountHistory {
    fn with_originals<T>(
        &mut self,
        operation: impl FnOnce(&OriginalLocations, &[u8; 16]) -> Result<T, OriginalError>,
    ) -> Result<T, OriginalError> {
        let paths = &self.originals;
        let owner = &self.owner;
        self.database
            .write(owner, |_| Ok(operation(paths, &owner.generation)))?
    }

    // Originals use the plain File ID. Representations use a disjoint key from the same cache.
    pub(crate) fn open_original(&mut self, key: &str) -> Result<Option<File>, OriginalError> {
        self.with_originals(|paths, _| Ok(cached(&paths.ready(key))?))
    }

    /// Inspect current ready bytes under the same owner guard as a native reader.
    pub(crate) fn has_cached_original(&mut self, id: &str) -> Result<bool, HistoryError> {
        match self.open_original(id) {
            Ok(file) => Ok(file.is_some()),
            Err(OriginalError::History(error)) => Err(error),
            Err(_) => Err(HistoryError::Storage),
        }
    }

    /// Commit an external copy only while the original descriptor still names this owner's ready file.
    #[cfg(target_os = "macos")]
    pub(crate) fn if_current_original<T>(
        &mut self,
        id: &str,
        held: &File,
        publish: impl FnOnce() -> T,
    ) -> Result<Option<T>, HistoryError> {
        use std::os::unix::fs::MetadataExt;
        let path = self.originals.ready(id);
        let previous = held.metadata().map_err(|_| HistoryError::Storage)?;
        let mut publication = None;
        let checked = self.database.access(
            &self.owner,
            rusqlite::TransactionBehavior::Immediate,
            |_| {
                let current = cached(&path).map_err(|_| HistoryError::Storage)?;
                if let Some(current) = current {
                    let now = current.metadata().map_err(|_| HistoryError::Storage)?;
                    // Holding the old descriptor keeps its inode from being reused after eviction.
                    if (previous.dev(), previous.ino()) == (now.dev(), now.ino()) {
                        publication = Some(publish());
                    }
                }
                Ok(())
            },
        );
        // This guard performs no SQL writes. The filesystem publication is definitive.
        match publication {
            Some(result) => Ok(Some(result)),
            None => checked.map(|()| None),
        }
    }

    pub(crate) fn start_original(&mut self, key: &str) -> Result<OriginalStart, OriginalError> {
        self.with_originals(|paths, generation| {
            let ready = paths.ready(key);
            if let Some(file) = cached(&ready)? {
                return Ok(OriginalStart::Cached(file));
            }
            let pending = paths.cache.join("pending");
            directory(&pending)?;
            directory(&paths.cache.join("ready"))?;
            directory(&paths.locks)?;
            let name = format!("{}-{}", hex(generation), hex(key.as_bytes()));
            let lock = paths.locks.join(&name);
            let guard = private_file().create(true).truncate(false).open(&lock)?;
            reserve_named(&guard, &lock)?;
            let attempt = OriginalAttempt {
                _guard: guard,
                lock,
                partial: pending.join(name),
                ready,
            };
            // A prior process can have died holding this name. Unlink before creating a new inode.
            if let Err(error) = fs::remove_file(&attempt.partial)
                && error.kind() != ErrorKind::NotFound
            {
                return Err(error.into());
            }
            let file = private_file().create_new(true).open(&attempt.partial)?;
            Ok(OriginalStart::Write(attempt, file))
        })
    }

    pub(crate) fn publish_original(
        &mut self,
        attempt: OriginalAttempt,
        check_active: impl FnOnce() -> Result<(), OriginalError>,
    ) -> Result<File, OriginalError> {
        self.with_originals(|_, _| {
            let file = File::open(&attempt.partial)?;
            check_active()?;
            fs::rename(&attempt.partial, &attempt.ready)?;
            Ok(file)
        })
    }
}

impl From<HistoryError> for OriginalError {
    fn from(error: HistoryError) -> Self {
        Self::History(error)
    }
}

#[cfg(test)]
mod tests;
