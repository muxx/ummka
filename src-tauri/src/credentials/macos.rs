use super::{CredentialError, CredentialStore, Removal};
use crate::history::AccountHistory;
use crate::rest::is_mattermost_id;
use crate::sessions::{Account, SessionToken, validate_installation};
use core_foundation::base::TCFType;
use security_framework::item::{ItemClass, ItemSearchOptions, Limit};
use security_framework::os::macos::keychain::{SecKeychain, SecPreferencesDomain};
use security_framework_sys::base::{errSecDuplicateItem, errSecItemNotFound, errSecSuccess};
use security_framework_sys::keychain_item::SecKeychainItemDelete;

use std::path::{Path, PathBuf};

pub struct MacCredentialStore {
    writer: PathBuf,
    cache: PathBuf,
    keychain: SecKeychain,
    application_id: String,
}

impl MacCredentialStore {
    fn ensure_unlocked(&self) -> Result<(), CredentialError> {
        unsafe extern "C" {
            fn SecKeychainGetStatus(
                keychain: security_framework_sys::base::SecKeychainRef,
                status: *mut u32,
            ) -> i32;
        }
        // kSecUnlockStateStatus from Security/SecKeychain.h.
        const UNLOCKED: u32 = 1;
        let mut flags = 0;
        // The keychain is retained by self and the output lives through this synchronous call.
        let result =
            unsafe { SecKeychainGetStatus(self.keychain.as_concrete_TypeRef(), &mut flags) };
        if result == errSecSuccess && flags & UNLOCKED != 0 {
            Ok(())
        } else {
            Err(CredentialError::StorageUnavailable)
        }
    }

    #[cfg(feature = "webview-check")]
    pub(super) fn for_check(application_id: &str) -> Result<Self, CredentialError> {
        let path =
            std::env::var_os("UMMKA_CHECK_KEYCHAIN").ok_or(CredentialError::StorageUnavailable)?;
        let path = Path::new(&path);
        let mut store = Self::at_keychain(path, application_id)?;
        // A LaunchServices process can have a separate keychain session from
        // the CI shell. Only the disposable WebView fixture creates this file.
        if store.ensure_unlocked().is_err() && path.ends_with("sessions.keychain-db") {
            let password = std::fs::read_to_string(path.with_extension("unlock"))
                .map_err(|_| CredentialError::StorageUnavailable)?;
            store
                .keychain
                .unlock(Some(&password))
                .map_err(|_| CredentialError::StorageUnavailable)?;
        }
        Ok(store)
    }

    #[cfg(any(feature = "webview-check", test))]
    pub(crate) fn at_keychain(path: &Path, application_id: &str) -> Result<Self, CredentialError> {
        let keychain = SecKeychain::open(path).map_err(|_| CredentialError::StorageUnavailable)?;
        Ok(Self {
            cache: path.with_extension("cache"),
            writer: path.with_extension("writers.lock"),
            keychain,
            application_id: application_id.into(),
        })
    }

    pub fn for_user(application_id: &str) -> Result<Self, CredentialError> {
        if Path::new(application_id).file_name() != Some(std::ffi::OsStr::new(application_id)) {
            return Err(CredentialError::InvalidEntry);
        }
        let writer = dirs::data_local_dir()
            .ok_or(CredentialError::StorageUnavailable)?
            .join(application_id)
            .join("session-writes.lock");
        let keychain = SecKeychain::default_for_domain(SecPreferencesDomain::User)
            .map_err(|_| CredentialError::StorageUnavailable)?;
        Ok(Self {
            cache: dirs::cache_dir()
                .ok_or(CredentialError::StorageUnavailable)?
                .join(application_id),
            writer,
            keychain,
            application_id: application_id.into(),
        })
    }

    fn private_root(&self) -> Result<&Path, CredentialError> {
        self.writer
            .parent()
            .ok_or(CredentialError::StorageUnavailable)
    }

    pub(super) fn has_other_login(
        &self,
        source: &str,
        installations: impl FnOnce() -> Result<Vec<String>, CredentialError>,
    ) -> Result<bool, CredentialError> {
        let _writer = super::desktop_write_guard(&self.writer)?;
        super::other_login_in_registry(self, source, installations)
    }

    fn remove_entry(
        &self,
        account: &Account,
        expected: Option<&SessionToken>,
    ) -> Result<Removal, CredentialError> {
        let _guard = super::desktop_write_guard(&self.writer)?;
        let service = self.service(account.installation());
        let status = match self
            .keychain
            .find_generic_password(&service, account.user_id())
        {
            Ok((bytes, _)) if expected.is_some_and(|token| &*bytes != token.secret()) => {
                return Ok(Removal::Superseded);
            }
            Ok((_, item)) => {
                super::files::remove(self.private_root()?, &self.cache, account)?;
                // The safe item's delete method discards OSStatus. The owned item is live through the call.
                unsafe { SecKeychainItemDelete(item.as_concrete_TypeRef()) }
            }
            Err(e) if e.code() == errSecItemNotFound && expected.is_some() => {
                return Ok(if self.account_ids(account.installation())?.is_empty() {
                    Removal::Removed
                } else {
                    Removal::Superseded
                });
            }
            Err(e) => e.code(),
        };
        if status == errSecSuccess || status == errSecItemNotFound {
            Ok(Removal::Removed)
        } else {
            Err(CredentialError::StorageUnavailable)
        }
    }

    fn service(&self, installation: &str) -> String {
        format!("{}.mattermost.sessions:{installation}", self.application_id)
    }
}

impl CredentialStore for MacCredentialStore {
    fn persist(
        &self,
        account: &Account,
        token: &SessionToken,
        history: super::LoginHistory,
    ) -> Result<Option<[u8; 16]>, CredentialError> {
        let _guard = super::desktop_write_guard(&self.writer)?;
        let root = self.private_root()?;
        let observe = || {
            super::has_login_for_save(
                root,
                account,
                || self.account_ids(account.installation()),
                || self.ensure_unlocked(),
            )
        };
        let present = history.check(observe)?;
        history.publish(root, &self.cache, account, || {
            super::files::prepare_login(root, &self.cache, account, present)?;
            let service = self.service(account.installation());
            match self
                .keychain
                .add_generic_password(&service, account.user_id(), token.secret())
            {
                Ok(()) => Ok(()),
                Err(e) if e.code() == errSecDuplicateItem => {
                    let (_, mut item) = self
                        .keychain
                        .find_generic_password(&service, account.user_id())
                        .map_err(|_| CredentialError::StorageUnavailable)?;
                    item.set_password(token.secret())
                        .map_err(|_| CredentialError::StorageUnavailable)
                }
                Err(_) => Err(CredentialError::StorageUnavailable),
            }?;
            Ok(None)
        })
    }

    fn open_history(
        &self,
        account: &Account,
        expected: &SessionToken,
    ) -> Result<AccountHistory, CredentialError> {
        let _guard = super::desktop_write_guard(&self.writer)?;
        super::allow_account(account, &self.account_ids(account.installation())?)?;
        super::bind_history(
            self.private_root()?,
            &self.cache,
            account,
            expected,
            self.read(account)?,
        )
    }

    fn read(&self, account: &Account) -> Result<Option<SessionToken>, CredentialError> {
        let service = self.service(account.installation());
        match self
            .keychain
            .find_generic_password(&service, account.user_id())
        {
            Ok((bytes, _)) => {
                let text =
                    std::str::from_utf8(&bytes).map_err(|_| CredentialError::InvalidEntry)?;
                SessionToken::new(text)
                    .map(Some)
                    .map_err(|_| CredentialError::InvalidEntry)
            }
            Err(e) if e.code() == errSecItemNotFound => Ok(None),
            Err(_) => Err(CredentialError::StorageUnavailable),
        }
    }

    fn account_ids(&self, installation: &str) -> Result<Vec<String>, CredentialError> {
        validate_installation(installation).map_err(|_| CredentialError::InvalidInstallation)?;
        let items = ItemSearchOptions::new()
            .class(ItemClass::generic_password())
            .keychains(std::slice::from_ref(&self.keychain))
            .service(&self.service(installation))
            .load_attributes(true)
            .limit(Limit::All)
            .search();
        let items = match items {
            Ok(items) => items,
            Err(e) if e.code() == errSecItemNotFound => return Ok(Vec::new()),
            Err(_) => return Err(CredentialError::StorageUnavailable),
        };
        let mut ids = Vec::with_capacity(items.len());
        for item in items {
            let id = item
                .simplify_dict()
                .and_then(|mut attributes| attributes.remove("acct"))
                .filter(|id| is_mattermost_id(id))
                .ok_or(CredentialError::InvalidEntry)?;
            ids.push(id);
        }
        ids.sort_unstable();
        Ok(ids)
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
