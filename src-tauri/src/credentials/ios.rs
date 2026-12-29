//! One generic-password item per app profile and canonical installation.
//! Call from a blocking worker. Only the app process has access to these items.
use super::{Account, CredentialError, Removal, SessionToken};
use crate::rest::is_mattermost_id;
use crate::sessions::validate_installation;
use sha2::{Digest, Sha256};
use std::sync::Mutex;

#[cfg(all(target_os = "ios", target_env = "sim", feature = "ios-keychain-check"))]
pub(crate) mod checks;
#[cfg(target_os = "ios")]
mod security;
#[cfg(test)]
mod tests;

static WRITER: Mutex<()> = Mutex::new(());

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
            installation: Sha256::digest(installation)
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect(),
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
    fn decode(value: &[u8]) -> Result<Self, CredentialError> {
        let (user_id, token) = std::str::from_utf8(value)
            .ok()
            .and_then(|s| s.strip_prefix("1\n"))
            .and_then(|s| s.split_once('\n'))
            .filter(|(id, _)| is_mattermost_id(id))
            .ok_or(CredentialError::InvalidEntry)?;
        Ok(Self {
            user_id: user_id.to_owned(),
            token: SessionToken::new(token).map_err(|_| CredentialError::InvalidEntry)?,
        })
    }
}

pub struct Keychain<'a> {
    profile: &'a str,
    items: &'a dyn Items,
}

impl<'a> Keychain<'a> {
    #[cfg(target_os = "ios")]
    pub fn new(profile: &'a str) -> Self {
        Self {
            profile,
            items: &security::Security,
        }
    }

    fn login(&self, key: &Key) -> Result<Option<Login>, CredentialError> {
        self.items
            .load(key)?
            .as_deref()
            .map(Login::decode)
            .transpose()
    }

    pub fn owner(&self, installation: &str) -> Result<Option<String>, CredentialError> {
        let key = Key::new(self.profile, installation)?;
        Ok(self.login(&key)?.map(|login| login.user_id))
    }

    pub fn read(&self, account: &Account) -> Result<Option<SessionToken>, CredentialError> {
        let key = Key::new(self.profile, account.installation())?;
        Ok(self
            .login(&key)?
            .filter(|login| login.user_id == account.user_id())
            .map(|login| login.token))
    }

    pub fn save(&self, account: &Account, token: &SessionToken) -> Result<(), CredentialError> {
        let key = Key::new(self.profile, account.installation())?;
        let _writer = WRITER
            .lock()
            .map_err(|_| CredentialError::StorageUnavailable)?;
        let current = self.login(&key)?;
        if let Some(login) = &current {
            super::allow_account(account, std::slice::from_ref(&login.user_id))?;
        }
        let mut value = format!("1\n{}\n", account.user_id()).into_bytes();
        value.extend_from_slice(token.secret());
        self.items.store(&key, &value, current.is_some())
    }

    pub fn remove_matching(
        &self,
        account: &Account,
        expected: &SessionToken,
    ) -> Result<Removal, CredentialError> {
        let key = Key::new(self.profile, account.installation())?;
        let _writer = WRITER
            .lock()
            .map_err(|_| CredentialError::StorageUnavailable)?;
        let Some(login) = self.login(&key)? else {
            return Ok(Removal::Removed);
        };
        if login.user_id != account.user_id() || login.token.secret() != expected.secret() {
            return Ok(Removal::Superseded);
        }
        self.items.delete(&key)?;
        Ok(Removal::Removed)
    }
}
