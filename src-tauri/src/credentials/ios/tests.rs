use super::*;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};

#[derive(Default)]
struct Memory {
    entries: Mutex<HashMap<(String, String), Vec<u8>>>,
    locked: AtomicBool,
    read_only: AtomicBool,
}

fn index(key: &Key) -> (String, String) {
    (key.service.clone(), key.installation.clone())
}

impl Items for Memory {
    fn load(&self, key: &Key) -> Result<Option<Vec<u8>>, CredentialError> {
        if self.locked.load(Ordering::Relaxed) {
            return Err(CredentialError::StorageUnavailable);
        }
        Ok(self.entries.lock().unwrap().get(&index(key)).cloned())
    }

    fn store(&self, key: &Key, value: &[u8], replace: bool) -> Result<(), CredentialError> {
        if self.read_only.load(Ordering::Relaxed) {
            return Err(CredentialError::StorageUnavailable);
        }
        let mut entries = self.entries.lock().unwrap();
        assert_eq!(entries.contains_key(&index(key)), replace);
        entries.insert(index(key), value.to_vec());
        Ok(())
    }

    fn delete(&self, key: &Key) -> Result<(), CredentialError> {
        if self.read_only.load(Ordering::Relaxed) {
            return Err(CredentialError::StorageUnavailable);
        }
        assert!(self.entries.lock().unwrap().remove(&index(key)).is_some());
        Ok(())
    }
}

const SITE: &str = "https://example.test/work";
fn account(id: &str) -> Account {
    Account::new(SITE, &id.repeat(26)).unwrap()
}
fn store(items: &Memory) -> Keychain<'_> {
    Keychain {
        profile: "io.github.muxx.ummka.dev.ios",
        items,
    }
}

#[test]
fn unavailable_and_corrupt_items_never_authorize_changes() {
    let items = Memory::default();
    let store = store(&items);
    let account = account("u");
    let token = SessionToken::new("fixture-A").unwrap();
    let replacement = SessionToken::new("fixture-B").unwrap();
    assert!(store.read(&account).unwrap().is_none());
    store.save(&account, &token).unwrap();
    items.locked.store(true, Ordering::Relaxed);
    assert_eq!(store.owner(SITE), Err(CredentialError::StorageUnavailable));
    assert!(matches!(
        store.read(&account),
        Err(CredentialError::StorageUnavailable)
    ));
    assert_eq!(
        store.save(&account, &replacement),
        Err(CredentialError::StorageUnavailable)
    );
    assert_eq!(
        store.remove_matching(&account, &token),
        Err(CredentialError::StorageUnavailable)
    );
    items.locked.store(false, Ordering::Relaxed);
    items.read_only.store(true, Ordering::Relaxed);
    assert_eq!(
        store.save(&account, &replacement),
        Err(CredentialError::StorageUnavailable)
    );
    assert_eq!(
        store.remove_matching(&account, &token),
        Err(CredentialError::StorageUnavailable)
    );
    assert!(store.read(&account).unwrap().unwrap().secret() == token.secret());
    items.read_only.store(false, Ordering::Relaxed);

    let key = Key::new(store.profile, SITE).unwrap();
    for invalid in [
        b"".as_slice(),
        b"\xff",
        b"2\nuuuuuuuuuuuuuuuuuuuuuuuuuu\nv",
        b"1\nbad\nv",
        b"1\nuuuuuuuuuuuuuuuuuuuuuuuuuu\nbad\nvalue",
    ] {
        items.store(&key, invalid, true).unwrap();
        assert_eq!(store.owner(SITE), Err(CredentialError::InvalidEntry));
        assert_eq!(
            store.save(&account, &replacement),
            Err(CredentialError::InvalidEntry)
        );
        assert_eq!(
            store.remove_matching(&account, &token),
            Err(CredentialError::InvalidEntry)
        );
        assert!(items.load(&key).unwrap().unwrap() == invalid);
    }
}

#[test]
fn profiles_and_installations_are_independent_and_require_canonical_https() {
    let items = Memory::default();
    let store = store(&items);
    let other = Keychain {
        profile: "preview",
        items: &items,
    };
    let owner = account("a");
    let old = SessionToken::new("fixture-A==").unwrap();
    let new = SessionToken::new("fixture-B").unwrap();
    for invalid in [
        "http://example.test",
        "https://EXAMPLE.test",
        "https://example.test/work/",
        "https://example.test?test",
    ] {
        assert_eq!(
            store.owner(invalid),
            Err(CredentialError::InvalidInstallation)
        );
    }
    assert!(Key::new("bad\0profile", SITE).is_err());
    store.save(&owner, &old).unwrap();
    assert!(store.owner("https://example.test").unwrap().is_none());
    assert!(other.owner(SITE).unwrap().is_none());
    let peer = account("b");
    other.save(&peer, &old).unwrap();
    assert!(store.read(&peer).unwrap().is_none());
    assert_eq!(
        store.save(&peer, &new),
        Err(CredentialError::InstallationAccountConflict)
    );
    assert_eq!(store.remove_matching(&peer, &old), Ok(Removal::Superseded));
    store.save(&owner, &new).unwrap();
    assert_eq!(store.remove_matching(&owner, &old), Ok(Removal::Superseded));
    assert!(store.read(&owner).unwrap().unwrap().secret() == new.secret());
    for _ in 0..2 {
        assert_eq!(store.remove_matching(&owner, &new), Ok(Removal::Removed));
    }
    assert!(store.owner(SITE).unwrap().is_none());
    assert!(other.read(&peer).unwrap().unwrap().secret() == old.secret());
}

#[test]
fn simultaneous_first_logins_cannot_replace_each_other() {
    let items = Memory::default();
    let ready = std::sync::Barrier::new(2);
    let login = |id| {
        let account = account(id);
        let token = SessionToken::new("fixture").unwrap();
        ready.wait();
        store(&items).save(&account, &token)
    };
    let results = std::thread::scope(|scope| {
        let first = scope.spawn(|| login("a"));
        let second = login("b");
        [first.join().unwrap(), second]
    });
    let conflict = Err(CredentialError::InstallationAccountConflict);
    assert!(results.contains(&Ok(())) && results.contains(&conflict));
}
