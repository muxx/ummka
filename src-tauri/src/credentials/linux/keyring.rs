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

const RECORD_V1: &[u8] = b"\0UMK\x01";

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

    pub(super) fn ensure_searchable(&self) -> Result<(), CredentialError> {
        // SearchItems covers all collections; a locked one can hide matching attributes.
        let collections = self.service.get_all_collections()?;
        if collections.is_empty() {
            return Err(CredentialError::StorageUnavailable);
        }
        for collection in collections {
            collection.ensure_unlocked()?;
        }
        Ok(())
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
        Self::decode(&item.get_secret()?)
    }

    fn decode(bytes: &[u8]) -> Result<SessionToken, CredentialError> {
        // The previous format was a plain bearer. NUL is outside its permitted alphabet.
        let (generation, raw) = if bytes.first() == Some(&0) {
            let (generation, raw) = bytes
                .strip_prefix(RECORD_V1)
                .and_then(|record| record.split_first_chunk::<16>())
                .ok_or(CredentialError::InvalidEntry)?;
            (Some(*generation), raw)
        } else {
            (None, bytes)
        };
        let mut token =
            SessionToken::new(std::str::from_utf8(raw).map_err(|_| CredentialError::InvalidEntry)?)
                .map_err(|_| CredentialError::InvalidEntry)?;
        token.history_generation = generation;
        Ok(token)
    }

    fn encode(token: &SessionToken, generation: [u8; 16]) -> Vec<u8> {
        [RECORD_V1, &generation, token.secret()].concat()
    }

    pub(super) fn undo_write(
        &self,
        account: &Account,
        generation: [u8; 16],
        previous: Option<&[u8]>,
    ) -> Result<(), CredentialError> {
        let Some(item) = self.item(account)? else {
            return Ok(());
        };
        if Self::token(&item)?.history_generation != Some(generation) {
            return Ok(());
        }
        match previous {
            Some(bytes) => item.set_secret(
                bytes,
                if bytes.starts_with(RECORD_V1) {
                    "application/octet-stream"
                } else {
                    "text/plain"
                },
            )?,
            None => item.delete()?,
        }
        Ok(())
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
        generation: [u8; 16],
    ) -> Result<(), CredentialError> {
        let bytes = Self::encode(token, generation);
        match destination {
            Destination::Existing(item) => item.set_secret(&bytes, "application/octet-stream")?,
            Destination::New(collection) => {
                collection.create_item(
                    "Ummka · Mattermost",
                    self.attributes(account.installation(), Some(account.user_id())),
                    &bytes,
                    false,
                    "application/octet-stream",
                )?;
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn versioned_secrets_never_decode_as_legacy_bearers() {
        let missing_bearer = [RECORD_V1, &[0; 16]].concat();
        for bytes in [b"\0UMK\x02bearer".as_slice(), RECORD_V1, &missing_bearer] {
            assert!(matches!(
                Keyring::decode(bytes),
                Err(CredentialError::InvalidEntry)
            ));
        }
        let legacy = Keyring::decode(b"opaque").unwrap();
        assert_eq!(legacy.history_generation, None);
        let encoded = Keyring::encode(&legacy, [7; 16]);
        let current = Keyring::decode(&encoded).unwrap();
        assert_eq!(current.history_generation, Some([7; 16]));
        assert!(current.secret() == legacy.secret());
    }
}
