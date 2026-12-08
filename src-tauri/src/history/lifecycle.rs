use super::{HistoryDatabase, HistoryError, HistoryOwner, filename, stored_owner};
use crate::sessions::Account;
use rusqlite::Transaction;
use std::path::Path;

/// An open native history view. Each operation checks the generation captured at opening.
pub struct AccountHistory {
    pub(super) database: HistoryDatabase,
    pub(super) owner: HistoryOwner,
    pub(super) originals: super::originals::OriginalLocations,
}

impl AccountHistory {
    #[cfg(target_os = "linux")]
    pub(crate) fn generation(&self) -> [u8; 16] {
        self.owner.generation
    }

    #[cfg(any(
        test,
        feature = "webview-check",
        all(target_os = "android", feature = "native-http-check")
    ))]
    pub(crate) fn open(root: &Path, account: &Account) -> Result<Self, HistoryError> {
        Self::open_with_cache(root, &root.join("cache"), account)
    }

    pub(crate) fn open_with_cache(
        root: &Path,
        cache: &Path,
        account: &Account,
    ) -> Result<Self, HistoryError> {
        let mut database = HistoryDatabase::open(root, account.installation())?;
        let owner = database.restore(account)?;
        Ok(Self {
            database,
            owner,
            originals: super::originals::OriginalLocations::new(root, cache, account),
        })
    }

    pub fn read<T>(
        &mut self,
        operation: impl FnOnce(&Transaction<'_>) -> rusqlite::Result<T>,
    ) -> Result<T, HistoryError> {
        self.database.read(&self.owner, operation)
    }

    pub fn write<T>(
        &mut self,
        operation: impl FnOnce(&Transaction<'_>) -> rusqlite::Result<T>,
    ) -> Result<T, HistoryError> {
        self.database.write(&self.owner, operation)
    }

    #[cfg(any(target_os = "macos", target_os = "android"))]
    pub(crate) fn private_directory(&self) -> &Path {
        &self.database.directory
    }
}

impl HistoryDatabase {
    // All lifecycle callers hold the installation's credential writer. History files stay in place.
    fn existing(root: &Path, account: &Account) -> Result<Option<Self>, HistoryError> {
        let path = root.join("history").join(filename(account.installation()));
        if !path.try_exists().map_err(|_| HistoryError::Storage)? {
            return Ok(None);
        }
        Self::open(root, account.installation()).map(Some)
    }

    /// Rotate the generation only if this installation already has a matching history owner.
    pub(crate) fn retire_existing(root: &Path, account: &Account) -> Result<bool, HistoryError> {
        let Some(mut database) = Self::existing(root, account)? else {
            return Ok(false);
        };
        database.retire(account)
    }

    pub(super) fn retire(&mut self, account: &Account) -> Result<bool, HistoryError> {
        if stored_owner(&self.connection)?.is_none() {
            return Ok(false);
        }
        self.new_login(account)?;
        Ok(true)
    }

    #[cfg(target_os = "linux")]
    pub(crate) fn publish_login<E: From<HistoryError>>(
        root: &Path,
        account: &Account,
        publish: impl FnOnce([u8; 16], bool) -> Result<(), E>,
    ) -> Result<[u8; 16], E> {
        let mut database = Self::open(root, account.installation())?;
        let tx = database.transaction(rusqlite::TransactionBehavior::Immediate)?;
        let (owner, had_owner) = Self::bind_owner(&tx, account, super::Login::New)?;
        publish(owner.generation, had_owner)?;
        tx.commit().map_err(HistoryError::from)?;
        Ok(owner.generation)
    }

    #[cfg(target_os = "linux")]
    pub(crate) fn restore_generation(
        root: &Path,
        account: &Account,
    ) -> Result<[u8; 16], HistoryError> {
        Ok(Self::open(root, account.installation())?
            .restore(account)?
            .generation)
    }

    #[cfg(target_os = "linux")]
    pub(crate) fn stored_generation(
        root: &Path,
        account: &Account,
    ) -> Result<Option<[u8; 16]>, HistoryError> {
        let Some(database) = Self::existing(root, account)? else {
            return Ok(None);
        };
        match stored_owner(&database.connection)? {
            None => Ok(None),
            Some((url, user, generation))
                if url == account.installation() && user == account.user_id() =>
            {
                Ok(Some(generation))
            }
            Some(_) => Err(HistoryError::OwnerConflict),
        }
    }

    // An already completed purge may be retried under the same writer.
    #[cfg(target_os = "linux")]
    pub(crate) fn can_remove_generation(
        root: &Path,
        account: &Account,
        expected: [u8; 16],
    ) -> Result<bool, HistoryError> {
        match Self::stored_generation(root, account) {
            Ok(generation) => Ok(generation.is_none_or(|value| value == expected)),
            Err(HistoryError::OwnerConflict) => Ok(false),
            Err(error) => Err(error),
        }
    }

    pub(crate) fn purge_account(root: &Path, account: &Account) -> Result<(), HistoryError> {
        let Some(mut database) = Self::existing(root, account)? else {
            return Ok(());
        };
        match stored_owner(&database.connection)? {
            Some((_, user, generation)) if user == account.user_id() => {
                database.purge(&HistoryOwner {
                    account: account.clone(),
                    generation,
                })
            }
            // A legacy installation can still hold several credentials. Forget only this account.
            Some(_) => Ok(()),
            None => database.reclaim(None),
        }
    }
}
