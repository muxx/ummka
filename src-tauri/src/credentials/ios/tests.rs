use super::*;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};

struct Memory {
    home: tempfile::TempDir,
    entries: Mutex<HashMap<(String, String), Vec<u8>>>,
    locked: AtomicBool,
    read_only: AtomicBool,
    before_delete: Mutex<Option<Box<dyn FnOnce() + Send>>>,
}

impl Default for Memory {
    fn default() -> Self {
        Self {
            home: tempfile::tempdir().unwrap(),
            entries: Mutex::default(),
            locked: AtomicBool::default(),
            read_only: AtomicBool::default(),
            before_delete: Mutex::default(),
        }
    }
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
        if let Some(check) = self.before_delete.lock().unwrap().take() {
            check();
        }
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
fn store(items: &Arc<Memory>) -> Keychain {
    Keychain::at(
        items.home.path().into(),
        "io.github.muxx.ummka.dev.ios",
        items.clone(),
    )
    .unwrap()
}

#[test]
fn unavailable_and_corrupt_items_never_authorize_changes() {
    let items = Arc::new(Memory::default());
    let store = store(&items);
    let account = account("u");
    let token = SessionToken::new("fixture-A").unwrap();
    let replacement = SessionToken::new("fixture-B").unwrap();
    assert!(store.read(&account).unwrap().is_none());
    store.save(&account, &token).unwrap();
    let token = store.read(&account).unwrap().unwrap();
    items.locked.store(true, Ordering::Relaxed);
    assert_eq!(
        store.current_account_id(SITE),
        Err(CredentialError::StorageUnavailable)
    );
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
    assert!(store.read(&account).unwrap().unwrap().secret() == token.secret());
    items.read_only.store(false, Ordering::Relaxed);

    let key = Key::new(&store.profile, SITE).unwrap();
    let malformed = |payload: &[u8]| {
        [
            b"2\n".as_slice(),
            &token.history_generation.unwrap(),
            payload,
        ]
        .concat()
    };
    for invalid in [
        Vec::new(),
        b"1\nuuuuuuuuuuuuuuuuuuuuuuuuuu\nv".to_vec(),
        b"2\nshort".to_vec(),
        malformed(b"\xff"),
        malformed(b"bad\nv"),
        malformed(b"uuuuuuuuuuuuuuuuuuuuuuuuuu\nbad\nvalue"),
    ] {
        items.store(&key, &invalid, true).unwrap();
        assert_eq!(
            store.current_account_id(SITE),
            Err(CredentialError::InvalidEntry)
        );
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
    let items = Arc::new(Memory::default());
    let store = store(&items);
    let other = Keychain::at(items.home.path().into(), "preview", items.clone()).unwrap();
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
            store.current_account_id(invalid),
            Err(CredentialError::InvalidInstallation)
        );
    }
    assert!(Key::new("bad\0profile", SITE).is_err());
    store.save(&owner, &old).unwrap();
    assert!(
        store
            .current_account_id("https://example.test")
            .unwrap()
            .is_none()
    );
    assert!(other.current_account_id(SITE).unwrap().is_none());
    let peer = account("b");
    other.save(&peer, &old).unwrap();
    assert!(store.read(&peer).unwrap().is_none());
    assert_eq!(
        store.save(&peer, &new),
        Err(CredentialError::InstallationAccountConflict)
    );
    assert_eq!(store.remove_matching(&peer, &old), Ok(Removal::Superseded));
    let old = store.read(&owner).unwrap().unwrap();
    store.save(&owner, &new).unwrap();
    let new = store.read(&owner).unwrap().unwrap();
    assert_eq!(store.remove_matching(&owner, &old), Ok(Removal::Superseded));
    assert!(store.read(&owner).unwrap().unwrap().secret() == new.secret());
    for _ in 0..2 {
        assert_eq!(store.remove_matching(&owner, &new), Ok(Removal::Removed));
    }
    assert!(store.current_account_id(SITE).unwrap().is_none());
    assert!(other.read(&peer).unwrap().unwrap().secret() == old.secret());
}

#[test]
fn simultaneous_first_logins_cannot_replace_each_other() {
    let items = Arc::new(Memory::default());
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
    assert!(results.iter().any(|r| matches!(r, Ok(Some(_)))) && results.contains(&conflict));
}

#[test]
fn same_token_renewal_keeps_drafts_and_rejects_stale_handles_and_sign_out() {
    let items = Arc::new(Memory::default());
    let store = store(&items);
    let account = account("u");
    let token = SessionToken::new("same").unwrap();
    let old_generation = store.save(&account, &token).unwrap().unwrap();
    let old = store.read(&account).unwrap().unwrap();
    let mut history = store.open_history(&account, &old).unwrap();
    let channel = "c".repeat(26);
    history.save_draft(&channel, None, None, "draft").unwrap();
    let next = store.save(&account, &token).unwrap().unwrap();
    assert_ne!(old_generation, next);
    assert_eq!(
        history.read_draft(&channel, None),
        Err(HistoryError::StaleOwner)
    );
    for stale in [&token, &old] {
        assert!(matches!(
            store.open_history(&account, stale),
            Err(CredentialError::SessionUnavailable)
        ));
        assert_eq!(
            store.remove_matching(&account, stale),
            Ok(Removal::Superseded)
        );
    }
    assert!(!store.has_retired_cleanup(&account, old_generation).unwrap());
    assert_eq!(
        store.remove_retired(&account, old_generation),
        Ok(Removal::Superseded)
    );
    let current = store.read(&account).unwrap().unwrap();
    let mut fresh = store.open_history(&account, &current).unwrap();
    assert_eq!(fresh.read_draft(&channel, None).unwrap().message, "draft");
    assert!(store.has_retired_cleanup(&account, next).unwrap());
    assert_eq!(store.remove_retired(&account, next), Ok(Removal::Removed));
    assert!(store.read(&account).unwrap().is_none());
    assert_eq!(
        fresh.read_draft(&channel, None),
        Err(HistoryError::StaleOwner)
    );
}

#[test]
fn missing_or_unreadable_history_never_releases_the_key_or_creates_a_database() {
    let items = Arc::new(Memory::default());
    let store = store(&items);
    let account = account("u");
    let token = SessionToken::new("fixture").unwrap();
    store.save(&account, &token).unwrap();
    let current = store.read(&account).unwrap().unwrap();
    let path = store.root.join("history");
    let saved = store.root.join("saved");
    std::fs::rename(&path, &saved).unwrap();
    std::fs::write(&path, "unavailable").unwrap();
    assert!(matches!(
        store.read(&account),
        Err(CredentialError::HistoryStorageUnavailable)
    ));
    assert!(store.remove(&account).is_err());
    assert!(store.save(&account, &token).is_err());
    std::fs::remove_file(&path).unwrap();
    std::fs::rename(&saved, &path).unwrap();
    assert!(store.open_history(&account, &current).is_ok());
    std::fs::rename(&path, &saved).unwrap();
    assert!(store.current_account_id(SITE).unwrap().is_none());
    assert!(store.read(&account).unwrap().is_none());
    assert!(store.open_history(&account, &current).is_err());
    assert!(!path.exists());
    assert!(store.account_ids(SITE).unwrap().is_empty());
}

#[test]
fn interrupted_publication_or_foreign_owner_cannot_restore_history() {
    let items = Arc::new(Memory::default());
    let store = store(&items);
    let owner = account("u");
    let peer = account("v");
    let token = SessionToken::new("fixture").unwrap();
    let generation = store.save(&owner, &token).unwrap().unwrap();
    let key = Key::new(&store.profile, SITE).unwrap();
    items
        .store(&key, &Login::encode(&owner, &token, [0; 16]), true)
        .unwrap();
    assert!(store.current_account_id(SITE).unwrap().is_none());
    assert!(store.read(&owner).unwrap().is_none());
    assert_eq!(
        store.remove_retired(&owner, [0; 16]),
        Ok(Removal::Superseded)
    );
    items
        .store(&key, &Login::encode(&peer, &token, generation), true)
        .unwrap();
    assert!(store.read(&peer).is_err());
    assert!(store.remove(&peer).is_err());
    assert!(store.save(&peer, &token).is_err());
    items.delete(&key).unwrap();
    assert!(store.save(&owner, &token).is_err());
    assert_eq!(
        HistoryDatabase::stored_generation(&store.root, &owner).unwrap(),
        Some(generation)
    );
}

#[test]
fn interrupted_deletion_finishes_offline_on_restore() {
    let items = Arc::new(Memory::default());
    let account = account("u");
    let token = SessionToken::new("fixture").unwrap();
    let first = store(&items);
    first.save(&account, &token).unwrap();
    let current = first.read(&account).unwrap().unwrap();
    items.read_only.store(true, Ordering::Relaxed);
    assert_eq!(
        first.remove_matching(&account, &current),
        Err(CredentialError::StorageUnavailable)
    );
    items.read_only.store(false, Ordering::Relaxed);
    let reopened = store(&items);
    assert_eq!(reopened.account_ids(SITE).unwrap(), [account.user_id()]);
    assert!(reopened.read(&account).unwrap().is_none());
    assert!(reopened.current_account_id(SITE).unwrap().is_none());

    assert!(reopened.account_ids(SITE).unwrap().is_empty());
}

#[test]
fn login_after_interrupted_cleanup_purges_old_originals_before_switching_owner() {
    use crate::history::originals::OriginalStart;
    let items = Arc::new(Memory::default());
    let store = store(&items);
    let owner = account("a");
    let peer = account("b");
    let token = SessionToken::new("fixture").unwrap();
    store.save(&owner, &token).unwrap();
    let old = store.read(&owner).unwrap().unwrap();
    let mut history = store.open_history(&owner, &old).unwrap();
    let id = "c".repeat(26);
    let OriginalStart::Write(attempt, file) = history.start_original(&id).unwrap() else {
        panic!()
    };
    drop(file);
    history.publish_original(attempt, || Ok(())).unwrap();
    let originals = store.cache.join("originals");
    assert!(originals.read_dir().unwrap().next().is_some());
    HistoryDatabase::purge_account(&store.root, &owner).unwrap();
    store.save(&peer, &token).unwrap();
    assert!(originals.read_dir().unwrap().next().is_none());
    assert_eq!(store.remove_matching(&owner, &old), Ok(Removal::Superseded));
    assert!(store.read(&peer).unwrap().is_some());
}

#[tokio::test]
async fn committed_removal_retires_the_cached_bearer_even_if_keychain_delete_fails() {
    use crate::{rest::TransportError, sessions::AccountSessions};
    for conditional in [true, false] {
        let items = Arc::new(Memory::default());
        let backend = items.clone();
        let sessions = AccountSessions::with_store(move || Ok(Box::new(store(&backend))));
        let account = account("u");
        let id = account.user_id();
        sessions.activate(SITE, id, "fixture").await.unwrap();
        let active = sessions.restore(SITE, id).await.unwrap();
        items.read_only.store(true, Ordering::Relaxed);
        let held = active.clone();
        let (send, mut receive) = tokio::sync::oneshot::channel();
        *items.before_delete.lock().unwrap() = Some(Box::new(move || {
            use futures_util::FutureExt;
            // SQLite has committed. Attempt dispatch while deletion is paused.
            let result = held.dispatch(|_| async { Ok(()) }).now_or_never();
            send.send(result).unwrap();
        }));
        let result = if conditional {
            sessions.forget_current(active.clone()).await.map(|_| ())
        } else {
            sessions.forget(SITE, id).await
        };
        assert_eq!(result, Err(TransportError::CredentialStorageUnavailable));
        assert_eq!(
            receive.try_recv().unwrap(),
            Some(Err(TransportError::SessionUnavailable))
        );
        assert_eq!(
            HistoryDatabase::stored_generation(&store(&items).root, &account).unwrap(),
            None
        );
        assert!(active.lifetime().is_cancelled());
        assert_eq!(
            active.dispatch(|_| async { Ok(()) }).await,
            Err(TransportError::SessionUnavailable)
        );
        items.read_only.store(false, Ordering::Relaxed);
        assert!(matches!(
            sessions.restore(SITE, id).await,
            Err(TransportError::SessionUnavailable)
        ));
        assert!(sessions.account_ids(SITE).await.unwrap().is_empty());
    }
}

#[tokio::test]
async fn only_the_committed_login_can_sign_out_after_an_interrupted_renewal() {
    use crate::sessions::AccountSessions;
    let items = Arc::new(Memory::default());
    let backend = items.clone();
    let sessions = AccountSessions::with_store(move || Ok(Box::new(store(&backend))));
    let store = store(&items);
    let account = account("u");
    let id = account.user_id();
    sessions.activate(SITE, id, "original").await.unwrap();
    let active = sessions.restore(SITE, id).await.unwrap();
    let mut history = sessions.open_history(active.clone()).await.unwrap();
    let channel = "c".repeat(26);
    history.save_draft(&channel, None, None, "draft").unwrap();
    let saved = store.root.with_extension("hidden");
    std::fs::rename(&store.root, &saved).unwrap();
    assert!(
        active
            .dispatch::<(), _>(|_| async { panic!("missing database") })
            .await
            .is_err()
    );
    assert!(sessions.restore(SITE, id).await.is_err());
    assert!(!store.root.exists());
    std::fs::rename(saved, &store.root).unwrap();
    let key = Key::new(&store.profile, SITE).unwrap();
    let mut staged = SessionToken::new("renewal").unwrap();
    staged.history_generation = Some(history.generation());
    assert_eq!(
        store.remove_matching(&account, &staged),
        Ok(Removal::Superseded)
    );
    // Keychain accepted the replacement, but SQLite rolled back and the old
    // Keychain value could not be restored.
    staged.history_generation = Some([7; 16]);
    items
        .store(&key, &Login::encode(&account, &staged, [7; 16]), true)
        .unwrap();
    assert!(
        active
            .dispatch::<(), _>(|_| async { panic!("staged renewal") })
            .await
            .is_err()
    );
    assert!(sessions.restore(SITE, id).await.is_err());
    assert!(sessions.has_retired_cleanup(active.clone()).await.unwrap());
    assert!(store.read(&account).unwrap().is_none());
    assert_eq!(
        store.remove_matching(&account, &staged),
        Ok(Removal::Superseded)
    );
    assert!(
        store
            .has_retired_cleanup(&account, history.generation())
            .unwrap()
    );
    items.read_only.store(true, Ordering::Relaxed);
    assert_eq!(
        sessions.forget_current(active.clone()).await,
        Err(crate::rest::TransportError::CredentialStorageUnavailable)
    );
    items.read_only.store(false, Ordering::Relaxed);
    assert!(sessions.has_retired_cleanup(active.clone()).await.unwrap());
    assert_eq!(sessions.forget_current(active).await, Ok(Removal::Removed));
    assert_eq!(
        history.read_draft(&channel, None),
        Err(HistoryError::StaleOwner)
    );
    assert!(sessions.account_ids(SITE).await.unwrap().is_empty());
}

#[tokio::test]
async fn restored_files_without_device_keychain_do_not_block_or_seed_a_fresh_login() {
    use crate::sessions::AccountSessions;
    let original = Arc::new(Memory::default());
    let first = store(&original);
    let account = account("u");
    first
        .save(&account, &SessionToken::new("old").unwrap())
        .unwrap();
    let mut old = first
        .open_history(&account, &first.read(&account).unwrap().unwrap())
        .unwrap();
    let channel = "c".repeat(26);
    old.save_draft(&channel, None, None, "original").unwrap();
    // The entire app container survived, but neither device-only item migrated.
    let replacement = Arc::new(Memory::default());
    let home = original.home.path().to_owned();
    let fresh = AccountSessions::with_store(move || {
        Ok(Box::new(Keychain::at(
            home.clone(),
            &first.profile,
            replacement.clone(),
        )?))
    });
    let id = account.user_id();
    assert!(fresh.current_account_id(SITE).await.unwrap().is_none());
    fresh.activate(SITE, id, "fresh").await.unwrap();
    let mut history = fresh
        .open_history(fresh.restore(SITE, id).await.unwrap())
        .await
        .unwrap();
    assert!(
        history
            .read_draft(&channel, None)
            .unwrap()
            .message
            .is_empty()
    );
    assert_eq!(old.read_draft(&channel, None).unwrap().message, "original");
}

#[tokio::test]
async fn retry_from_original_connection_after_busy_writer_and_restore() {
    use crate::sessions::AccountSessions;
    let items = Arc::new(Memory::default());
    let backend = store(&items);
    let sessions = AccountSessions::with_store(move || Ok(Box::new(store(&items))));
    let account = account("u");
    let id = account.user_id();
    sessions.activate(SITE, id, "fixture").await.unwrap();
    let original = sessions.restore(SITE, id).await.unwrap();
    let path = backend
        .root
        .join("history")
        .join(format!("{}.sqlite", digest(SITE)));
    let writer = rusqlite::Connection::open(path).unwrap();
    writer.execute_batch("BEGIN IMMEDIATE").unwrap();
    assert!(sessions.forget_current(original.clone()).await.is_err());
    writer.execute_batch("ROLLBACK").unwrap();
    let restored = sessions.restore(SITE, id).await.unwrap();
    assert!(
        sessions
            .has_retired_cleanup(original.clone())
            .await
            .unwrap()
    );
    assert_eq!(
        sessions.forget_current(original).await,
        Ok(Removal::Removed)
    );
    assert!(restored.lifetime().is_cancelled());
    assert!(backend.account_ids(SITE).unwrap().is_empty());
    assert_eq!(
        HistoryDatabase::stored_generation(&backend.root, &account).unwrap(),
        None
    );
}

#[tokio::test]
async fn locking_keychain_stops_dispatch_and_warm_restore_until_unlock() {
    use crate::{rest::TransportError, sessions::AccountSessions};
    let items = Arc::new(Memory::default());
    let backend = items.clone();
    let sessions = AccountSessions::with_store(move || Ok(Box::new(store(&backend))));
    let account = account("u");
    let id = account.user_id();
    sessions.activate(SITE, id, "fixture").await.unwrap();
    let active = sessions.restore(SITE, id).await.unwrap();
    items.locked.store(true, Ordering::Relaxed);
    assert_eq!(
        active
            .dispatch(|_| async {
                panic!("sent while locked");
            })
            .await,
        Err::<(), _>(TransportError::CredentialStorageUnavailable)
    );
    assert!(matches!(
        sessions.restore(SITE, id).await,
        Err(TransportError::CredentialStorageUnavailable)
    ));
    items.locked.store(false, Ordering::Relaxed);
    assert!(sessions.restore(SITE, id).await.is_ok());
    active.dispatch(|_| async { Ok(()) }).await.unwrap();
}
