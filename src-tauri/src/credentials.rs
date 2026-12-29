use crate::history::{AccountHistory, HistoryError};
use crate::sessions::{Account, SessionToken};
use std::fmt;

#[cfg(target_os = "android")]
pub mod android;
#[cfg(any(
    test,
    target_os = "macos",
    target_os = "android",
    target_os = "linux",
    target_os = "ios"
))]
mod files;
#[cfg(any(test, target_os = "ios"))]
pub mod ios;
#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
pub mod macos;

#[derive(Debug, Eq, PartialEq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CredentialError {
    InvalidInstallation,
    InvalidEntry,
    InstallationAccountConflict,
    StorageUnavailable,
    HistoryStorageUnavailable,
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    MissingHistoryCredential {
        #[serde(skip)]
        generation: [u8; 16],
    },
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    ResetIncomplete,
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    ResetVerificationFailed,
    SessionUnavailable,
}

impl fmt::Display for CredentialError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::InvalidInstallation => "Invalid installation for credential storage",
            Self::InstallationAccountConflict => "Sign out of the current Mattermost account first",
            Self::InvalidEntry => "Invalid stored Mattermost credential",
            #[cfg(any(target_os = "linux", target_os = "macos"))]
            Self::MissingHistoryCredential { .. } => {
                "The saved login for this account's local history is missing"
            }
            Self::HistoryStorageUnavailable => "Local history storage is unavailable",
            #[cfg(any(target_os = "linux", target_os = "macos"))]
            Self::ResetVerificationFailed => "The reset session could not be verified",
            #[cfg(any(target_os = "linux", target_os = "macos"))]
            Self::ResetIncomplete => {
                "Local history cleanup or credential publication did not finish"
            }
            Self::SessionUnavailable => "The Mattermost account session is unavailable",
            Self::StorageUnavailable => "The platform credential store is unavailable",
        })
    }
}

impl std::error::Error for CredentialError {}

impl From<HistoryError> for CredentialError {
    fn from(_: HistoryError) -> Self {
        Self::HistoryStorageUnavailable
    }
}

// Both callers hold the platform profile writer. A locked store may hide an existing item.
#[cfg(any(target_os = "linux", target_os = "macos"))]
fn has_login_for_save(
    root: &std::path::Path,
    account: &Account,
    mut account_ids: impl FnMut() -> Result<Vec<String>, CredentialError>,
    ensure_searchable: impl Fn() -> Result<(), CredentialError>,
) -> Result<bool, CredentialError> {
    let mut has_item = || {
        let ids = account_ids()?;
        allow_account(account, &ids)?;
        Ok::<_, CredentialError>(!ids.is_empty())
    };
    if has_item()? {
        return Ok(true);
    }
    let Some(generation) = crate::history::HistoryDatabase::stored_generation(root, account)?
    else {
        return Ok(false);
    };
    ensure_searchable()?;
    if has_item()? {
        return Ok(true);
    }
    // A lock during the second search can also yield an empty result.
    ensure_searchable()?;
    Err(CredentialError::MissingHistoryCredential { generation })
}

impl From<CredentialError> for crate::rest::TransportError {
    fn from(value: CredentialError) -> Self {
        match value {
            CredentialError::InvalidInstallation => Self::InvalidInstallation,
            CredentialError::InstallationAccountConflict => Self::InstallationAccountConflict,
            CredentialError::InvalidEntry => Self::InvalidStoredCredential,
            #[cfg(any(target_os = "linux", target_os = "macos"))]
            CredentialError::MissingHistoryCredential { .. } => Self::HistoryStorageUnavailable,
            CredentialError::HistoryStorageUnavailable => Self::HistoryStorageUnavailable,
            #[cfg(any(target_os = "linux", target_os = "macos"))]
            CredentialError::ResetIncomplete => Self::HistoryStorageUnavailable,
            #[cfg(any(target_os = "linux", target_os = "macos"))]
            CredentialError::ResetVerificationFailed => Self::SessionUnavailable,
            CredentialError::SessionUnavailable => Self::SessionUnavailable,
            CredentialError::StorageUnavailable => Self::CredentialStorageUnavailable,
        }
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn mac_store(id: &str) -> Result<macos::MacCredentialStore, CredentialError> {
    #[cfg(feature = "webview-check")]
    let open = macos::MacCredentialStore::for_check;
    #[cfg(not(feature = "webview-check"))]
    let open = macos::MacCredentialStore::for_user;
    open(id)
}

#[cfg(target_os = "macos")]
pub(crate) fn for_application(id: &str) -> Result<Box<dyn CredentialStore>, CredentialError> {
    Ok(Box::new(mac_store(id)?))
}

#[cfg(target_os = "ios")]
pub(crate) fn for_application(id: &str) -> Result<Box<dyn CredentialStore>, CredentialError> {
    Ok(Box::new(ios::Keychain::new(id)?))
}

#[cfg(target_os = "android")]
pub(crate) fn for_application(_: &str) -> Result<Box<dyn CredentialStore>, CredentialError> {
    Ok(Box::new(android::AndroidCredentialStore::for_app()?))
}

#[cfg(target_os = "linux")]
pub(crate) fn for_application(id: &str) -> Result<Box<dyn CredentialStore>, CredentialError> {
    Ok(Box::new(linux::LinuxCredentialStore::for_user(id)?))
}

#[cfg(not(any(
    target_os = "macos",
    target_os = "android",
    target_os = "linux",
    target_os = "ios"
)))]
pub(crate) fn for_application(_: &str) -> Result<Box<dyn CredentialStore>, CredentialError> {
    Err(CredentialError::StorageUnavailable)
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
pub(crate) fn has_other_login(
    application: &str,
    source: &str,
    installations: impl FnOnce() -> Result<Vec<String>, CredentialError>,
) -> Result<bool, CredentialError> {
    #[cfg(target_os = "macos")]
    let store = mac_store(application)?;
    #[cfg(target_os = "linux")]
    let store = linux::LinuxCredentialStore::for_user(application)?;
    store.has_other_login(source, installations)
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
fn other_login_in_registry(
    store: &dyn CredentialStore,
    source: &str,
    installations: impl FnOnce() -> Result<Vec<String>, CredentialError>,
) -> Result<bool, CredentialError> {
    for server in installations()? {
        if server != source && !store.account_ids(&server)?.is_empty() {
            return Ok(true);
        }
    }
    Ok(false)
}

// A stable file serializes all desktop writers across processes, including history changes.
#[cfg(any(target_os = "macos", target_os = "linux"))]
fn desktop_write_guard(path: &std::path::Path) -> Result<std::fs::File, CredentialError> {
    use std::{fs, os::unix::fs::OpenOptionsExt};
    let unavailable = |_| CredentialError::StorageUnavailable;
    let directory = path.parent().ok_or(CredentialError::StorageUnavailable)?;
    fs::create_dir_all(directory).map_err(unavailable)?;
    let file = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .open(path)
        .map_err(unavailable)?;
    file.lock().map_err(unavailable)?;
    Ok(file)
}

fn allow_account(account: &Account, stored_ids: &[String]) -> Result<(), CredentialError> {
    if stored_ids.iter().any(|id| id != account.user_id()) {
        return Err(CredentialError::InstallationAccountConflict);
    }
    Ok(())
}

// The platform writer is held until both the current credential and the SQLite generation agree.
fn bind_history(
    root: &std::path::Path,
    cache: &std::path::Path,
    account: &Account,
    expected: &SessionToken,
    current: Option<SessionToken>,
) -> Result<AccountHistory, CredentialError> {
    if current.is_none_or(|token| token.secret() != expected.secret()) {
        return Err(CredentialError::SessionUnavailable);
    }
    Ok(AccountHistory::open_with_cache(root, cache, account)?)
}

/// A conditional removal never removes a new credential for the same account.
#[derive(Clone, Copy, Debug, Eq, PartialEq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Removal {
    Removed,
    Superseded,
}

fn single_account(mut ids: Vec<String>) -> Result<Option<String>, CredentialError> {
    if ids.len() > 1 {
        return Err(CredentialError::InstallationAccountConflict);
    }
    Ok(ids.pop())
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
struct ResetConsent {
    generation: [u8; 16],
    verify: Box<dyn Fn() -> Result<(), CredentialError> + Send>,
}

pub struct LoginHistory {
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    reset: Option<ResetConsent>,
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    publication: Option<std::sync::Arc<LoginPublication>>,
}

impl LoginHistory {
    pub const KEEP: Self = Self {
        #[cfg(any(target_os = "linux", target_os = "macos"))]
        reset: None,
        #[cfg(any(target_os = "linux", target_os = "macos"))]
        publication: None,
    };
}

// Shutdown and the writer compete for ownership exactly once. A blocked writer
// that lost the grant must never publish it after the server revoked it.
#[cfg(any(target_os = "linux", target_os = "macos"))]
#[derive(Default)]
pub(crate) struct LoginPublication(std::sync::atomic::AtomicBool);

#[cfg(any(target_os = "linux", target_os = "macos"))]
impl LoginPublication {
    pub(crate) fn claim(&self) -> bool {
        !self.0.swap(true, std::sync::atomic::Ordering::AcqRel)
    }
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
impl LoginHistory {
    pub(crate) fn reset(
        generation: [u8; 16],
        verify: impl Fn() -> Result<(), CredentialError> + Send + 'static,
    ) -> Self {
        Self {
            reset: Some(ResetConsent {
                generation,
                verify: Box::new(verify),
            }),
            ..Self::KEEP
        }
    }

    pub(crate) fn guard(&mut self) -> std::sync::Arc<LoginPublication> {
        let permit = std::sync::Arc::new(LoginPublication::default());
        self.publication = Some(permit.clone());
        permit
    }

    pub(crate) fn is_reset(&self) -> bool {
        self.reset.is_some()
    }

    pub(crate) fn claim_publication(&self) -> Result<(), CredentialError> {
        if self
            .publication
            .as_ref()
            .is_some_and(|permit| !permit.claim())
        {
            return Err(CredentialError::SessionUnavailable);
        }
        Ok(())
    }

    pub(crate) fn check(
        &self,
        observe: impl FnOnce() -> Result<bool, CredentialError>,
    ) -> Result<bool, CredentialError> {
        // Both stores hold the profile writer. Read the OS credential state after
        // the HTTP response, since the OS can lock its collection independently.
        if let Some(reset) = &self.reset {
            (reset.verify)()?;
        }
        match (self.reset.as_ref(), observe()) {
            (None, result) => result,
            (Some(expected), Err(CredentialError::MissingHistoryCredential { generation }))
                if generation == expected.generation =>
            {
                Ok(false)
            }
            (Some(_), Ok(_) | Err(CredentialError::MissingHistoryCredential { .. })) => {
                Err(CredentialError::SessionUnavailable)
            }
            (Some(_), Err(error)) => Err(error),
        }
    }

    fn publish<T>(
        self,
        root: &std::path::Path,
        cache: &std::path::Path,
        account: &Account,
        save: impl FnOnce() -> Result<T, CredentialError>,
    ) -> Result<T, CredentialError> {
        self.claim_publication()?;
        if self.is_reset() {
            files::remove(root, cache, account)
                .and_then(|()| save())
                .map_err(|_| CredentialError::ResetIncomplete)
        } else {
            save()
        }
    }
}

pub type AccessCheck = std::sync::Arc<dyn Fn() -> Result<(), CredentialError> + Send + Sync>;

/// Native, per-account credential storage. Call these blocking operations off the UI thread.
pub trait CredentialStore {
    /// A fast blocking check for stores where access can expire while a session is open.
    fn access_check(
        &self,
        _account: &Account,
        _generation: Option<[u8; 16]>,
    ) -> Option<AccessCheck> {
        None
    }

    /// Atomically refuse a different user at the same installation, or persist this login. Return the local history generation when bound.
    fn save(
        &self,
        account: &Account,
        token: &SessionToken,
    ) -> Result<Option<[u8; 16]>, CredentialError> {
        self.persist(account, token, LoginHistory::KEEP)
    }
    fn persist(
        &self,
        account: &Account,
        token: &SessionToken,
        history: LoginHistory,
    ) -> Result<Option<[u8; 16]>, CredentialError>;
    fn open_history(
        &self,
        account: &Account,
        expected: &SessionToken,
    ) -> Result<AccountHistory, CredentialError>;
    fn read(&self, account: &Account) -> Result<Option<SessionToken>, CredentialError>;
    fn account_ids(&self, installation: &str) -> Result<Vec<String>, CredentialError>;
    fn current_account_id(&self, installation: &str) -> Result<Option<String>, CredentialError> {
        single_account(self.account_ids(installation)?)
    }
    fn remove(&self, account: &Account) -> Result<(), CredentialError>;
    fn remove_matching(
        &self,
        account: &Account,
        expected: &SessionToken,
    ) -> Result<Removal, CredentialError>;
    /// Stop dispatch when this login loses ownership. Stores that revoke
    /// ownership before cleanup completes may retire the session earlier.
    fn remove_session(
        &self,
        account: &Account,
        expected: Option<&SessionToken>,
        retire: &mut dyn FnMut(),
    ) -> Result<Removal, CredentialError> {
        let result = match expected {
            Some(token) => self.remove_matching(account, token)?,
            None => {
                self.remove(account)?;
                Removal::Removed
            }
        };
        retire();
        Ok(result)
    }
    /// Whether a retired connection still has local data to sign out of on this device.
    fn has_retired_cleanup(
        &self,
        _account: &Account,
        _generation: [u8; 16],
    ) -> Result<bool, CredentialError> {
        Ok(false)
    }
    /// A store that issued a local history generation can complete cleanup after bearer retirement.
    fn remove_retired(
        &self,
        _account: &Account,
        _generation: [u8; 16],
    ) -> Result<Removal, CredentialError> {
        Ok(Removal::Superseded)
    }
}
