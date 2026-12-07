//! Persist the opaque token in the system Secret Service. Lookup attributes are public.
use crate::credentials::CredentialError;
use crate::rest::is_mattermost_id;
use crate::sessions::{Account, SessionToken, validate_installation};
use secret_service::blocking::{Collection, Item, SecretService};
use secret_service::{EncryptionType, Error};
use std::collections::HashMap;

impl From<Error> for CredentialError {
    fn from(_: Error) -> Self {
        Self::StorageUnavailable
    }
}

pub(super) struct Keyring {
    service: SecretService<'static>,
    application: String,
    profile: String,
}

pub(super) enum Destination<'a> {
    Existing(Item<'a>),
    New(Collection<'a>),
}

impl Keyring {
    pub(super) fn connect(application: &str, profile: String) -> Result<Self, CredentialError> {
        Ok(Self {
            service: SecretService::connect(EncryptionType::Dh)?,
            application: application.to_owned(),
            profile,
        })
    }

    fn attributes<'a>(
        &'a self,
        installation: &'a str,
        user: Option<&'a str>,
    ) -> HashMap<&'a str, &'a str> {
        let mut attributes = HashMap::from([
            ("xdg:schema", "io.github.muxx.ummka.Session"),
            ("application", self.application.as_str()),
            ("profile", self.profile.as_str()),
            ("installation", installation),
        ]);
        if let Some(user) = user {
            attributes.insert("user", user);
        }
        attributes
    }

    fn search(
        &self,
        installation: &str,
        user: Option<&str>,
    ) -> Result<Vec<Item<'_>>, CredentialError> {
        let found = self
            .service
            .search_items(self.attributes(installation, user))?;
        if !found.locked.is_empty() {
            return Err(CredentialError::StorageUnavailable);
        }
        Ok(found.unlocked)
    }

    pub(super) fn ids(&self, installation: &str) -> Result<Vec<String>, CredentialError> {
        validate_installation(installation).map_err(|_| CredentialError::InvalidInstallation)?;
        let mut ids = Vec::new();
        for item in self.search(installation, None)? {
            let id = item
                .get_attributes()?
                .remove("user")
                .filter(|s| is_mattermost_id(s))
                .ok_or(CredentialError::InvalidEntry)?;
            ids.push(id);
        }
        ids.sort_unstable();
        if ids.windows(2).any(|pair| pair[0] == pair[1]) {
            return Err(CredentialError::InvalidEntry);
        }
        Ok(ids)
    }

    pub(super) fn item(&self, account: &Account) -> Result<Option<Item<'_>>, CredentialError> {
        let mut found = self.search(account.installation(), Some(account.user_id()))?;
        if found.len() > 1 {
            return Err(CredentialError::InvalidEntry);
        }
        Ok(found.pop())
    }

    pub(super) fn token(item: &Item<'_>) -> Result<SessionToken, CredentialError> {
        let bytes = item.get_secret()?;
        SessionToken::new(std::str::from_utf8(&bytes).map_err(|_| CredentialError::InvalidEntry)?)
            .map_err(|_| CredentialError::InvalidEntry)
    }

    pub(super) fn destination(
        &self,
        account: &Account,
    ) -> Result<Destination<'_>, CredentialError> {
        if let Some(item) = self.item(account)? {
            return Ok(Destination::Existing(item));
        }
        // Only an explicit save can ask the service to provision a first default collection.
        let collection = match self.service.get_default_collection() {
            Err(Error::NoResult) => self.service.create_collection("Login", "default")?,
            result => result?,
        };
        collection.ensure_unlocked()?;
        Ok(Destination::New(collection))
    }

    pub(super) fn save(
        &self,
        destination: Destination<'_>,
        account: &Account,
        token: &SessionToken,
    ) -> Result<(), CredentialError> {
        match destination {
            Destination::Existing(item) => item.set_secret(token.secret(), "text/plain")?,
            Destination::New(collection) => {
                collection.create_item(
                    "Ummka · Mattermost",
                    self.attributes(account.installation(), Some(account.user_id())),
                    token.secret(),
                    false,
                    "text/plain",
                )?;
            }
        }
        Ok(())
    }
}
