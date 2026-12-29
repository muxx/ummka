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
    #[cfg(any(test, target_os = "linux", target_os = "ios"))]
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

    #[cfg(any(target_os = "linux", target_os = "macos", target_os = "android"))]
    pub(crate) fn private_directory(&self) -> &Path {
        &self.database.directory
    }
}

// A password login alone cannot adopt local history whose saved credential is gone.
fn check_login_continuity(had_owner: bool, credential_exists: bool) -> Result<(), HistoryError> {
    if had_owner && !credential_exists {
        return Err(HistoryError::OwnerConflict);
    }
    Ok(())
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

    #[cfg(any(test, not(target_os = "ios")))]
    pub(crate) fn retire_existing(
        root: &Path,
        account: &Account,
        credential_exists: bool,
    ) -> Result<(), HistoryError> {
        let Some(mut database) = Self::existing(root, account)? else {
            return Ok(());
        };
        database.retire(account, credential_exists)
    }

    #[cfg(any(test, not(target_os = "ios")))]
    pub(super) fn retire(
        &mut self,
        account: &Account,
        credential_exists: bool,
    ) -> Result<(), HistoryError> {
        let had_owner = stored_owner(&self.connection)?.is_some();
        check_login_continuity(had_owner, credential_exists)?;
        if had_owner {
            self.new_login(account)?;
        }
        Ok(())
    }

    #[cfg(any(test, target_os = "linux", target_os = "ios"))]
    pub(crate) fn publish_login<E: From<HistoryError>>(
        root: &Path,
        account: &Account,
        credential_exists: bool,
        publish: impl FnOnce([u8; 16], bool) -> Result<(), E>,
    ) -> Result<[u8; 16], E> {
        let mut database = Self::open(root, account.installation())?;
        let tx = database.transaction(rusqlite::TransactionBehavior::Immediate)?;
        let (owner, had_owner) = Self::bind_owner(&tx, account, super::Login::New)?;
        check_login_continuity(had_owner, credential_exists)?;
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

    #[cfg(any(test, target_os = "macos", target_os = "linux", target_os = "ios"))]
    pub(crate) fn stored_generation(
        root: &Path,
        account: &Account,
    ) -> Result<Option<[u8; 16]>, HistoryError> {
        use super::schema;
        use rusqlite::{Connection, OpenFlags};
        let path = root.join("history").join(filename(account.installation()));
        if !path.try_exists().map_err(|_| HistoryError::Storage)? {
            return Ok(None);
        }
        // Consent can be declined. Inspect the existing format without upgrading it.
        let mut connection = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        connection.busy_timeout(schema::LOCK_WAIT)?;
        let snapshot = connection.transaction()?;
        if schema::inspect(&snapshot, account.installation(), schema::MIGRATIONS)? == 0 {
            return Ok(None);
        }
        match stored_owner(&snapshot)? {
            None => Ok(None),
            Some((url, user, generation))
                if url == account.installation() && user == account.user_id() =>
            {
                Ok(Some(generation))
            }
            Some(_) => Err(HistoryError::OwnerConflict),
        }
    }

    // A committed owner deletion can precede both incremental vacuum and WAL truncation.
    #[cfg(target_os = "linux")]
    pub(crate) fn reclamation_pending(
        root: &Path,
        account: &Account,
    ) -> Result<bool, HistoryError> {
        let Some(database) = Self::existing(root, account)? else {
            return Ok(false);
        };
        let free: i64 = database
            .connection
            .pragma_query_value(None, "freelist_count", |row| row.get(0))?;
        let path = database
            .directory
            .join(filename(account.installation()))
            .with_extension("sqlite-wal");
        let wal_size = match std::fs::metadata(path) {
            Ok(meta) => meta.len(),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => 0,
            Err(_) => return Err(HistoryError::Storage),
        };
        Ok(free > 0 || wal_size > 0)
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
