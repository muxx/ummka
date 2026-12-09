mod keyring;

use super::{
    CredentialError, CredentialStore, Removal, allow_account, bind_history, desktop_write_guard,
    files,
};
use crate::history::{AccountHistory, HistoryDatabase, HistoryError, originals::OriginalLocations};
use crate::sessions::{Account, SessionToken};
use keyring::Keyring;
use std::path::PathBuf;

pub(super) struct LinuxCredentialStore {
    keyring: Keyring,
    root: PathBuf,
}

#[derive(PartialEq)]
enum Cleanup {
    Current,
    InterruptedRenewal,
    Superseded,
    Complete,
}

struct ExpectedLogin<'a> {
    bearer: Option<&'a SessionToken>,
    generation: [u8; 16],
}

impl LinuxCredentialStore {
    pub(super) fn for_user(application: &str) -> Result<Self, CredentialError> {
        let profile = crate::linux_profile::LinuxProfile::open(application)?;
        Ok(Self {
            root: profile.root,
            keyring: Keyring::connect(application, profile.key)?,
        })
    }

    fn writer(&self) -> Result<std::fs::File, CredentialError> {
        desktop_write_guard(&self.root.join("session-writes.lock"))
    }

    pub(super) fn has_other_login(
        &self,
        source: &str,
        installations: impl FnOnce() -> Result<Vec<String>, CredentialError>,
    ) -> Result<bool, CredentialError> {
        let _writer = self.writer()?;
        super::other_login_in_registry(self, source, installations)
    }

    fn purge_unowned_originals(&self, account: &Account) -> Result<(), CredentialError> {
        OriginalLocations::new(&self.root, &self.root, account)
            .purge()
            .map_err(|_| CredentialError::HistoryStorageUnavailable)
    }

    fn save_login(
        &self,
        account: &Account,
        history: super::LoginHistory,
        write: impl FnOnce(keyring::Destination<'_>, [u8; 16]) -> Result<(), CredentialError>,
    ) -> Result<[u8; 16], CredentialError> {
        let _writer = self.writer()?;
        let observe = || {
            super::has_login_for_save(
                &self.root,
                account,
                || self.account_ids(account.installation()),
                || self.keyring.ensure_searchable(),
            )
        };
        history.check(observe)?;
        let destination = self.keyring.destination(account)?;
        let previous = match &destination {
            keyring::Destination::Existing(item) => Some(item.get_secret()?),
            keyring::Destination::New(_) => None,
        };
        if history.is_reset() && previous.is_some() {
            return Err(CredentialError::SessionUnavailable);
        }
        history.publish(&self.root, &self.root, account, || {
            let mut published = None;
            let result = HistoryDatabase::publish_login(
                &self.root,
                account,
                previous.is_some(),
                |generation, had_owner| {
                    if !had_owner {
                        self.purge_unowned_originals(account)?;
                    }
                    write(destination, generation)?;
                    published = Some(generation);
                    if had_owner {
                        OriginalLocations::new(&self.root, &self.root, account)
                            .retire_abandoned()
                            .map_err(|_| CredentialError::HistoryStorageUnavailable)?;
                    }
                    Ok(())
                },
            );
            if result.is_err()
                && let Some(generation) = published
            {
                self.keyring
                    .undo_write(account, generation, previous.as_deref())?;
            }
            result
        })
    }

    // Called with the profile writer held. Only a legacy item can establish an unbound SQLite owner.
    fn bound_token(&self, account: &Account) -> Result<Option<SessionToken>, CredentialError> {
        let Some(item) = self.keyring.item(account)? else {
            return Ok(None);
        };
        let mut token = Keyring::token(&item)?;
        let stored = match HistoryDatabase::stored_generation(&self.root, account) {
            Err(HistoryError::OwnerConflict) => return Ok(None),
            result => result?,
        };
        if let Some(generation) = token.history_generation {
            return Ok((stored == Some(generation)).then_some(token));
        }
        let generation = match stored {
            Some(generation) => generation,
            None => {
                self.purge_unowned_originals(account)?;
                HistoryDatabase::restore_generation(&self.root, account)?
            }
        };
        self.keyring.save(
            keyring::Destination::Existing(item),
            account,
            &token,
            generation,
        )?;
        token.history_generation = Some(generation);
        Ok(Some(token))
    }

    // Called with the profile writer held both when offering device sign-out and when confirming it.
    fn cleanup_state(
        &self,
        account: &Account,
        item: Option<&secret_service::blocking::Item<'_>>,
        expected: ExpectedLogin<'_>,
    ) -> Result<Cleanup, CredentialError> {
        let committed = match HistoryDatabase::stored_generation(&self.root, account) {
            Ok(Some(value)) if value != expected.generation => return Ok(Cleanup::Superseded),
            Err(HistoryError::OwnerConflict) => return Ok(Cleanup::Superseded),
            result => result?,
        };
        if let Some(item) = item {
            let stored = Keyring::token(item)?;
            if stored.history_generation != Some(expected.generation) {
                // SQLite still belongs to this window. The other stamped grant never committed.
                return Ok(
                    if committed.is_some() && stored.history_generation.is_some() {
                        Cleanup::InterruptedRenewal
                    } else {
                        Cleanup::Superseded
                    },
                );
            }
            if expected
                .bearer
                .is_some_and(|bearer| bearer.secret() != stored.secret())
            {
                return Ok(Cleanup::Superseded);
            }
            return Ok(Cleanup::Current);
        }
        if !self.account_ids(account.installation())?.is_empty() {
            return Ok(Cleanup::Superseded);
        }
        let paths = OriginalLocations::new(&self.root, &self.root, account);
        if committed.is_some()
            || paths
                .exists()
                .map_err(|_| CredentialError::HistoryStorageUnavailable)?
            || HistoryDatabase::reclamation_pending(&self.root, account)?
        {
            Ok(Cleanup::Current)
        } else {
            Ok(Cleanup::Complete)
        }
    }

    fn remove_entry(
        &self,
        account: &Account,
        expected: Option<ExpectedLogin<'_>>,
    ) -> Result<Removal, CredentialError> {
        let _writer = self.writer()?;
        let mut item = self.keyring.item(account)?;
        if let Some(expected) = expected {
            match self.cleanup_state(account, item.as_ref(), expected)? {
                Cleanup::Superseded => return Ok(Removal::Superseded),
                Cleanup::InterruptedRenewal => {
                    // Discard the uncommitted grant while SQLite still proves who can finish cleanup.
                    if let Some(staged) = item.take() {
                        staged.delete()?;
                    }
                }
                Cleanup::Current | Cleanup::Complete => {}
            }
        }
        // Even an ownerless database must finish reclamation before explicit removal succeeds.
        files::remove(&self.root, &self.root, account)?;
        if let Some(item) = item {
            item.delete()?;
        }
        Ok(Removal::Removed)
    }
}

impl CredentialStore for LinuxCredentialStore {
    fn persist(
        &self,
        account: &Account,
        token: &SessionToken,
        history: super::LoginHistory,
    ) -> Result<Option<[u8; 16]>, CredentialError> {
        let generation = self.save_login(account, history, |destination, generation| {
            self.keyring.save(destination, account, token, generation)
        })?;
        Ok(Some(generation))
    }

    fn open_history(
        &self,
        account: &Account,
        expected: &SessionToken,
    ) -> Result<AccountHistory, CredentialError> {
        let _writer = self.writer()?;
        allow_account(account, &self.account_ids(account.installation())?)?;
        let history = bind_history(
            &self.root,
            &self.root,
            account,
            expected,
            self.bound_token(account)?,
        )?;
        if Some(history.generation()) != expected.history_generation {
            return Err(CredentialError::SessionUnavailable);
        }
        Ok(history)
    }

    fn account_ids(&self, installation: &str) -> Result<Vec<String>, CredentialError> {
        self.keyring.ids(installation)
    }

    fn current_account_id(&self, installation: &str) -> Result<Option<String>, CredentialError> {
        let _writer = self.writer()?;
        let Some(user) = super::single_account(self.keyring.ids(installation)?)? else {
            return Ok(None);
        };
        let account =
            Account::new(installation, &user).map_err(|_| CredentialError::InvalidEntry)?;
        Ok(self.bound_token(&account)?.map(|_| user))
    }

    fn read(&self, account: &Account) -> Result<Option<SessionToken>, CredentialError> {
        let _writer = self.writer()?;
        allow_account(account, &self.keyring.ids(account.installation())?)?;
        self.bound_token(account)
    }

    fn remove(&self, account: &Account) -> Result<(), CredentialError> {
        self.remove_entry(account, None).map(|_| ())
    }

    fn remove_matching(
        &self,
        account: &Account,
        expected: &SessionToken,
    ) -> Result<Removal, CredentialError> {
        let Some(generation) = expected.history_generation else {
            return Ok(Removal::Superseded);
        };
        self.remove_entry(
            account,
            Some(ExpectedLogin {
                bearer: Some(expected),
                generation,
            }),
        )
    }

    fn has_retired_cleanup(
        &self,
        account: &Account,
        generation: [u8; 16],
    ) -> Result<bool, CredentialError> {
        let _writer = self.writer()?;
        let item = self.keyring.item(account)?;
        Ok(matches!(
            self.cleanup_state(
                account,
                item.as_ref(),
                ExpectedLogin {
                    bearer: None,
                    generation
                },
            )?,
            Cleanup::Current | Cleanup::InterruptedRenewal
        ))
    }

    fn remove_retired(
        &self,
        account: &Account,
        generation: [u8; 16],
    ) -> Result<Removal, CredentialError> {
        self.remove_entry(
            account,
            Some(ExpectedLogin {
                bearer: None,
                generation,
            }),
        )
    }
}

#[cfg(test)]
mod tests;
