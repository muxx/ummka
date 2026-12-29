//! One generic-password item per app profile and canonical installation.
//! Call from a blocking worker. Only the app process has access to these items.
use super::{Account, CredentialError, CredentialStore, LoginHistory, Removal, SessionToken};
use crate::history::{AccountHistory, HistoryDatabase, HistoryError, originals::OriginalLocations};
use crate::rest::is_mattermost_id;
use crate::sessions::validate_installation;
use sha2::{Digest, Sha256};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

#[cfg(all(target_os = "ios", target_env = "sim", feature = "ios-keychain-check"))]
pub(crate) mod checks;
#[cfg(target_os = "ios")]
mod security;
#[cfg(test)]
mod tests;

static WRITER: Mutex<()> = Mutex::new(());

fn digest(value: &str) -> String {
    Sha256::digest(value)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

struct Key {
    service: String,
    installation: String,
}

impl Key {
    fn new(profile: &str, installation: &str) -> Result<Self, CredentialError> {
        validate_installation(installation).map_err(|_| CredentialError::InvalidInstallation)?;
        if profile.is_empty()
            || !profile
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b".-".contains(&b))
        {
            return Err(CredentialError::InvalidEntry);
        }
        Ok(Self {
            service: format!("{profile}.mattermost.sessions"),
            installation: digest(installation),
        })
    }
}

trait Items: Sync {
    fn load(&self, key: &Key) -> Result<Option<Vec<u8>>, CredentialError>;
    fn store(&self, key: &Key, value: &[u8], replace: bool) -> Result<(), CredentialError>;
    fn delete(&self, key: &Key) -> Result<(), CredentialError>;
}

struct Login {
    user_id: String,
    token: SessionToken,
}

impl Login {
    fn encode(account: &Account, token: &SessionToken, generation: [u8; 16]) -> Vec<u8> {
        let mut value = b"2\n".to_vec();
        value.extend_from_slice(&generation);
        value.extend_from_slice(account.user_id().as_bytes());
        value.push(b'\n');
        value.extend_from_slice(token.secret());
        value
    }

    fn decode(value: &[u8]) -> Result<Self, CredentialError> {
        let (generation, payload) = value
            .strip_prefix(b"2\n")
            .and_then(|bytes| bytes.split_first_chunk::<16>())
            .ok_or(CredentialError::InvalidEntry)?;
        let (user_id, secret) = std::str::from_utf8(payload)
            .ok()
            .and_then(|s| s.split_once('\n'))
            .filter(|(id, _)| is_mattermost_id(id))
            .ok_or(CredentialError::InvalidEntry)?;
        let mut token = SessionToken::new(secret).map_err(|_| CredentialError::InvalidEntry)?;
        token.history_generation = Some(*generation);
        Ok(Self {
            user_id: user_id.to_owned(),
            token,
        })
    }
}

pub(super) struct Keychain {
    profile: String,
    items: Arc<dyn Items + Send>,
    root: PathBuf,
    cache: PathBuf,
}

fn writer() -> Result<std::sync::MutexGuard<'static, ()>, CredentialError> {
    WRITER
        .lock()
        .map_err(|_| CredentialError::StorageUnavailable)
}

impl Keychain {
    #[cfg(target_os = "ios")]
    pub(super) fn new(profile: &str) -> Result<Self, CredentialError> {
        let home = std::env::var_os("HOME")
            .map(PathBuf::from)
            .filter(|path| path.is_absolute())
            .ok_or(CredentialError::StorageUnavailable)?;
        Ok(Self::at(home, profile, Arc::new(security::Security)))
    }

    fn at(home: PathBuf, profile: &str, items: Arc<dyn Items + Send>) -> Self {
        // A case-insensitive filesystem must distinguish the same profiles as Keychain.
        let scope = digest(profile);
        Self {
            profile: profile.to_owned(),
            items,
            root: home.join("Library/Application Support").join(&scope),
            cache: home.join("Library/Caches").join(scope),
        }
    }

    fn login(&self, key: &Key) -> Result<Option<Login>, CredentialError> {
        self.items
            .load(key)?
            .as_deref()
            .map(Login::decode)
            .transpose()
    }

    // The writer excludes a new login throughout this check. A missing owner
    // means sign-out committed, the first save never committed, or a reinstall
    // left only Keychain. An unreadable database is never treated as missing.
    fn committed(
        &self,
        key: &Key,
        installation: &str,
        user_id: &str,
    ) -> Result<Option<[u8; 16]>, CredentialError> {
        let account =
            Account::new(installation, user_id).map_err(|_| CredentialError::InvalidEntry)?;
        let generation = HistoryDatabase::stored_generation(&self.root, &account)?;
        if generation.is_none() {
            super::files::remove(&self.root, &self.cache, &account)?;
            self.items.delete(key)?;
        }
        Ok(generation)
    }

    fn bound(&self, installation: &str) -> Result<Option<Login>, CredentialError> {
        let key = Key::new(&self.profile, installation)?;
        let Some(login) = self.login(&key)? else {
            return Ok(None);
        };
        let generation = self.committed(&key, installation, &login.user_id)?;
        Ok((generation == login.token.history_generation).then_some(login))
    }

    fn bound_token(&self, account: &Account) -> Result<Option<SessionToken>, CredentialError> {
        Ok(self
            .bound(account.installation())?
            .filter(|login| login.user_id == account.user_id())
            .map(|login| login.token))
    }

    fn cleanup_state(
        &self,
        account: &Account,
        key: &Key,
        expected: Option<[u8; 16]>,
        bearer: Option<&SessionToken>,
    ) -> Result<RemovalState, CredentialError> {
        let committed = match HistoryDatabase::stored_generation(&self.root, account) {
            Err(HistoryError::OwnerConflict) => return Ok(RemovalState::Superseded),
            result => result?,
        };
        if let (Some(old), Some(current)) = (expected, committed)
            && old != current
        {
            return Ok(RemovalState::Superseded);
        }
        let Some(login) = self.login(key)? else {
            return Ok(RemovalState::Absent);
        };
        if login.user_id != account.user_id() {
            return Ok(RemovalState::Superseded);
        }
        if let Some(generation) = expected {
            if login.token.history_generation != Some(generation) {
                // A staged renewal can outlive a rollback. Only the still-committed
                // owner can discard that grant together with its own history.
                if committed.is_none() {
                    return Ok(RemovalState::Superseded);
                }
            } else if bearer.is_some_and(|token| token.secret() != login.token.secret()) {
                return Ok(RemovalState::Superseded);
            }
        }
        Ok(RemovalState::Stored)
    }

    fn remove_entry(
        &self,
        account: &Account,
        expected: Option<[u8; 16]>,
        bearer: Option<&SessionToken>,
    ) -> Result<Removal, CredentialError> {
        let _writer = writer()?;
        let key = Key::new(&self.profile, account.installation())?;
        let state = self.cleanup_state(account, &key, expected, bearer)?;
        if matches!(state, RemovalState::Superseded) {
            return Ok(Removal::Superseded);
        }
        // Revoke SQLite ownership first. A crash leaves a discoverable cleanup
        // target, but no restorable session. A retry also finishes reclamation.
        if let Err(error) = super::files::remove(&self.root, &self.cache, account) {
            // Reclamation and cache deletion can fail after the owner row is gone.
            // Keep the bearer only if the database still confirms ownership.
            if matches!(
                HistoryDatabase::stored_generation(&self.root, account),
                Ok(Some(_))
            ) {
                return Err(error);
            }
            return Err(CredentialError::CleanupIncomplete);
        }
        if matches!(state, RemovalState::Stored) {
            self.items
                .delete(&key)
                .map_err(|_| CredentialError::CleanupIncomplete)?;
        }
        Ok(Removal::Removed)
    }
}

enum RemovalState {
    Stored,
    Absent,
    Superseded,
}

impl CredentialStore for Keychain {
    fn persist(
        &self,
        account: &Account,
        token: &SessionToken,
        _: LoginHistory,
    ) -> Result<Option<[u8; 16]>, CredentialError> {
        let _writer = writer()?;
        let key = Key::new(&self.profile, account.installation())?;
        let mut previous = self.items.load(&key)?;
        if let Some(value) = &previous {
            let login = Login::decode(value)?;
            if self
                .committed(&key, account.installation(), &login.user_id)?
                .is_some()
            {
                super::allow_account(account, &[login.user_id])?;
            } else {
                previous = None;
            }
        }
        let mut published = false;
        let result = HistoryDatabase::publish_login(
            &self.root,
            account,
            previous.is_some(),
            |generation, had_owner| {
                let originals = OriginalLocations::new(&self.root, &self.cache, account);
                if had_owner {
                    originals.retire_abandoned()
                } else {
                    originals.purge()
                }
                .map_err(|_| CredentialError::HistoryStorageUnavailable)?;
                self.items.store(
                    &key,
                    &Login::encode(account, token, generation),
                    previous.is_some(),
                )?;
                published = true;
                Ok::<_, CredentialError>(())
            },
        );
        if published && result.is_err() {
            // If compensation itself fails, the generation check still rejects the staged item.
            match previous {
                Some(value) => self.items.store(&key, &value, true)?,
                None => self.items.delete(&key)?,
            }
        }
        result.map(Some)
    }

    fn open_history(
        &self,
        account: &Account,
        expected: &SessionToken,
    ) -> Result<AccountHistory, CredentialError> {
        let _writer = writer()?;
        let history = super::bind_history(
            &self.root,
            &self.cache,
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
        let _writer = writer()?;
        let key = Key::new(&self.profile, installation)?;
        Ok(self
            .login(&key)?
            .into_iter()
            .map(|login| login.user_id)
            .collect())
    }

    fn current_account_id(&self, installation: &str) -> Result<Option<String>, CredentialError> {
        let _writer = writer()?;
        Ok(self.bound(installation)?.map(|login| login.user_id))
    }

    fn read(&self, account: &Account) -> Result<Option<SessionToken>, CredentialError> {
        let _writer = writer()?;
        self.bound_token(account)
    }

    fn remove(&self, account: &Account) -> Result<(), CredentialError> {
        match self.remove_entry(account, None, None)? {
            Removal::Removed => Ok(()),
            Removal::Superseded => Err(CredentialError::InstallationAccountConflict),
        }
    }

    fn remove_matching(
        &self,
        account: &Account,
        expected: &SessionToken,
    ) -> Result<Removal, CredentialError> {
        let Some(generation) = expected.history_generation else {
            return Ok(Removal::Superseded);
        };
        self.remove_entry(account, Some(generation), Some(expected))
    }

    fn has_retired_cleanup(
        &self,
        account: &Account,
        generation: [u8; 16],
    ) -> Result<bool, CredentialError> {
        let _writer = writer()?;
        let key = Key::new(&self.profile, account.installation())?;
        Ok(matches!(
            self.cleanup_state(account, &key, Some(generation), None)?,
            RemovalState::Stored
        ))
    }

    fn remove_retired(
        &self,
        account: &Account,
        generation: [u8; 16],
    ) -> Result<Removal, CredentialError> {
        self.remove_entry(account, Some(generation), None)
    }
}
