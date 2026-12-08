mod keyring;

use super::{
    CredentialError, CredentialStore, Removal, allow_account, bind_history, desktop_write_guard,
    files,
};
use crate::history::AccountHistory;
use crate::sessions::{Account, SessionToken};
use keyring::Keyring;
use sha2::{Digest, Sha256};
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};

pub(super) struct LinuxCredentialStore {
    keyring: Keyring,
    root: PathBuf,
    cache: PathBuf,
}

impl LinuxCredentialStore {
    pub(super) fn for_user(application: &str) -> Result<Self, CredentialError> {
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
        // The lock, keyring items and cached originals share this data profile, even through symlinks.
        let profile: String = Sha256::digest(root.as_os_str().as_bytes())
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        let cache = dirs::cache_dir()
            .ok_or(CredentialError::StorageUnavailable)?
            .join(application)
            .join(&profile);
        Ok(Self {
            root,
            cache,
            keyring: Keyring::connect(application, profile)?,
        })
    }

    fn writer(&self) -> Result<std::fs::File, CredentialError> {
        desktop_write_guard(&self.root.join("session-writes.lock"))
    }

    fn remove_entry(
        &self,
        account: &Account,
        expected: Option<&SessionToken>,
    ) -> Result<Removal, CredentialError> {
        let _writer = self.writer()?;
        let item = self.keyring.item(account)?;
        if let Some(expected) = expected {
            let Some(current) = &item else {
                return Ok(if self.account_ids(account.installation())?.is_empty() {
                    Removal::Removed
                } else {
                    Removal::Superseded
                });
            };
            if expected.secret() != Keyring::token(current)?.secret() {
                return Ok(Removal::Superseded);
            }
        }
        files::remove(&self.root, &self.cache, account)?;
        if let Some(item) = item {
            item.delete()?;
        }
        Ok(Removal::Removed)
    }
}

impl CredentialStore for LinuxCredentialStore {
    fn save(&self, account: &Account, token: &SessionToken) -> Result<(), CredentialError> {
        let _writer = self.writer()?;
        let ids = self.account_ids(account.installation())?;
        allow_account(account, &ids)?;
        let destination = self.keyring.destination(account)?;
        files::prepare_login(&self.root, &self.cache, account, !ids.is_empty())?;
        self.keyring.save(destination, account, token)
    }

    fn open_history(
        &self,
        account: &Account,
        expected: &SessionToken,
    ) -> Result<AccountHistory, CredentialError> {
        let _writer = self.writer()?;
        allow_account(account, &self.account_ids(account.installation())?)?;
        bind_history(
            &self.root,
            &self.cache,
            account,
            expected,
            self.read(account)?,
        )
    }

    fn account_ids(&self, installation: &str) -> Result<Vec<String>, CredentialError> {
        self.keyring.ids(installation)
    }

    fn read(&self, account: &Account) -> Result<Option<SessionToken>, CredentialError> {
        self.keyring
            .item(account)?
            .as_ref()
            .map(Keyring::token)
            .transpose()
    }

    fn remove(&self, account: &Account) -> Result<(), CredentialError> {
        self.remove_entry(account, None).map(|_| ())
    }

    fn remove_matching(
        &self,
        account: &Account,
        expected: &SessionToken,
    ) -> Result<Removal, CredentialError> {
        self.remove_entry(account, Some(expected))
    }
}

#[cfg(test)]
mod tests;
