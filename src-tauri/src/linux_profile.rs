use crate::credentials::CredentialError;
use sha2::{Digest, Sha256};
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};

/// Keyring items and the running window belong to the same canonical data directory.
pub(crate) struct LinuxProfile {
    pub root: PathBuf,
    pub key: String,
}

impl LinuxProfile {
    pub fn open(application: &str) -> Result<Self, CredentialError> {
        if Path::new(application).file_name() != Some(std::ffi::OsStr::new(application)) {
            return Err(CredentialError::InvalidEntry);
        }
        let root = dirs::data_local_dir()
            .ok_or(CredentialError::StorageUnavailable)?
            .join(application);
        std::fs::create_dir_all(&root).map_err(|_| CredentialError::StorageUnavailable)?;
        let root = root
            .canonicalize()
            .map_err(|_| CredentialError::StorageUnavailable)?;
        let key = Sha256::digest(root.as_os_str().as_bytes())
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        Ok(Self { root, key })
    }
}
