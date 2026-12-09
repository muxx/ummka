use super::*;
use crate::{rest::TransportError, sessions::AccountSessions};

const APP: &str = "test.ummka.linux-session-check";
const BASE: &str = "https://chat.example.test/Team";
const PEER: &str = "https://chat.example.test/team";
const MISSING: &str = "https://chat.example.test/missing";
const RACE: &str = "https://chat.example.test/race";
const USER: &str = "abcdefghijklmnopqrstuvwxyz";
const OTHER: &str = "zyxwvutsrqponmlkjihgfedcba";

#[test]
#[ignore = "scripts/check-linux-keyring.sh provides an isolated D-Bus and temporary keyring"]
fn saved_session_process() {
    let phase = std::env::var("UMMKA_KEYRING_PHASE").expect("run through check-linux-keyring.sh");
    let sessions = AccountSessions::for_application(APP.to_owned());
    let account = Account::new(BASE, USER).unwrap();
    let token = |text| SessionToken::new(text).unwrap();
    let store = || LinuxCredentialStore::for_user(APP).unwrap();
    match phase.as_str() {
        "absent" => {
            assert!(matches!(
                tauri::async_runtime::block_on(sessions.current_account_id(BASE)),
                Err(TransportError::CredentialStorageUnavailable)
            ));
        }
        "seed" => tauri::async_runtime::block_on(async {
            assert_eq!(sessions.current_account_id(BASE).await.unwrap(), None);
            sessions.activate(BASE, USER, "first").await.unwrap();
            sessions.activate(PEER, USER, "other-server").await.unwrap();
        }),
        "restore" => tauri::async_runtime::block_on(async {
            let session = sessions.restore(BASE, USER).await.unwrap();
            let mut history = sessions.open_history(session).await.unwrap();
            history
                .save_draft(USER, None, None, "draft before keyring removal")
                .unwrap();
            assert!(matches!(
                sessions.activate(BASE, OTHER, "other-user").await,
                Err(TransportError::InstallationAccountConflict)
            ));
            sessions.activate(BASE, USER, "renewed").await.unwrap();
        }),
        "delete-item" => {
            let store = store();
            let missing = Account::new(MISSING, USER).unwrap();
            store.save(&missing, &token("temporary")).unwrap();
            store
                .keyring
                .item(&missing)
                .unwrap()
                .unwrap()
                .delete()
                .unwrap();
            store
                .keyring
                .item(&account)
                .unwrap()
                .unwrap()
                .delete()
                .unwrap();
        }
        "missing-item" => tauri::async_runtime::block_on(async {
            let store = store();
            let generation = HistoryDatabase::stored_generation(&store.root, &account)
                .unwrap()
                .unwrap();
            assert_eq!(
                store.save(&account, &token("same-owner")),
                Err(CredentialError::MissingHistoryCredential { generation })
            );
            assert_eq!(
                store.save(&Account::new(BASE, OTHER).unwrap(), &token("peer")),
                Err(CredentialError::HistoryStorageUnavailable)
            );
            assert_eq!(
                HistoryDatabase::stored_generation(&store.root, &account).unwrap(),
                Some(generation)
            );
            let mut fixture = AccountHistory::open(&store.root, &account).unwrap();
            assert_eq!(
                fixture.read_draft(USER, None).unwrap().message,
                "draft before keyring removal"
            );
            assert_eq!(sessions.current_account_id(BASE).await.unwrap(), None);
            assert!(matches!(
                sessions.restore(BASE, USER).await,
                Err(TransportError::SessionUnavailable)
            ));
            assert!(matches!(
                sessions.activate(BASE, OTHER, "other-account").await,
                Err(TransportError::HistoryStorageUnavailable)
            ));
            assert_eq!(sessions.current_account_id(BASE).await.unwrap(), None);
            assert!(sessions.restore(PEER, USER).await.is_ok());
        }),
        "confirmed-history-reset" => {
            use crate::credentials::LoginHistory;
            use crate::history::originals::OriginalStart;
            use std::os::unix::fs::MetadataExt;
            let store = store();
            let account = Account::new("https://chat.example.test/reset", USER).unwrap();
            let generation = store.save(&account, &token("old")).unwrap().unwrap();
            let mut history = store
                .open_history(&account, &store.read(&account).unwrap().unwrap())
                .unwrap();
            history
                .save_draft(USER, None, None, "keep unless confirmed")
                .unwrap();
            let OriginalStart::Write(attempt, file) = history.start_original(USER).unwrap() else {
                panic!("unexpected cached original")
            };
            drop(file);
            let original = history.publish_original(attempt, || Ok(())).unwrap();
            store
                .keyring
                .item(&account)
                .unwrap()
                .unwrap()
                .delete()
                .unwrap();
            let mut wrong = generation;
            wrong[0] ^= 1;
            assert_eq!(
                store.persist(
                    &account,
                    &token("stale"),
                    LoginHistory::reset(wrong, || Ok(()))
                ),
                Err(CredentialError::SessionUnavailable)
            );
            assert_eq!(original.metadata().unwrap().nlink(), 1);
            assert_eq!(
                history.read_draft(USER, None).unwrap().message,
                "keep unless confirmed"
            );
            let next = store
                .persist(
                    &account,
                    &token("verified"),
                    LoginHistory::reset(generation, || Ok(())),
                )
                .unwrap()
                .unwrap();
            assert_ne!(next, generation);
            assert_eq!(original.metadata().unwrap().nlink(), 0);
            let saved = store.read(&account).unwrap().unwrap();
            assert_eq!(saved.secret(), b"verified");
            let mut fresh = store.open_history(&account, &saved).unwrap();
            assert!(fresh.read_draft(USER, None).unwrap().message.is_empty());
            fresh.save_draft(USER, None, None, "new draft").unwrap();
            assert_eq!(
                store.persist(
                    &account,
                    &token("duplicate"),
                    LoginHistory::reset(generation, || Ok(()))
                ),
                Err(CredentialError::SessionUnavailable)
            );
            assert_eq!(fresh.read_draft(USER, None).unwrap().message, "new draft");
        }
        "fresh-after-removal" => tauri::async_runtime::block_on(async {
            assert!(matches!(
                sessions.activate(BASE, USER, "same-owner").await,
                Err(TransportError::HistoryStorageUnavailable)
            ));
            assert_eq!(sessions.current_account_id(BASE).await.unwrap(), None);
            sessions.forget(BASE, USER).await.unwrap();
            sessions.activate(BASE, USER, "fresh").await.unwrap();
            let session = sessions.restore(BASE, USER).await.unwrap();
            let mut history = sessions.open_history(session).await.unwrap();
            assert!(history.read_draft(USER, None).unwrap().message.is_empty());
            history
                .save_draft(USER, None, None, "draft for restart checks")
                .unwrap();
        }),
        "legacy-fixture" => {
            let item_store = store();
            let item = item_store.keyring.item(&account).unwrap().unwrap();
            let token = Keyring::token(&item).unwrap();
            assert!(token.history_generation.is_some());
            item.set_secret(token.secret(), "text/plain").unwrap();
        }
        "upgrade-legacy" => tauri::async_runtime::block_on(async {
            let store = store();
            let generation = HistoryDatabase::stored_generation(&store.root, &account)
                .unwrap()
                .unwrap();
            assert_eq!(
                sessions.current_account_id(BASE).await.unwrap().as_deref(),
                Some(USER)
            );
            let upgraded = Keyring::token(&store.keyring.item(&account).unwrap().unwrap()).unwrap();
            assert_eq!(upgraded.history_generation, Some(generation));
            assert!(upgraded.secret() == b"fresh");
            let mut history = sessions
                .open_history(sessions.restore(BASE, USER).await.unwrap())
                .await
                .unwrap();
            assert_eq!(
                history.read_draft(USER, None).unwrap().message,
                "draft for restart checks"
            );
        }),
        "legacy-before-history" => tauri::async_runtime::block_on(async {
            let base = "https://chat.example.test/unused-legacy";
            let account = Account::new(base, USER).unwrap();
            let store = store();
            sessions
                .activate(base, USER, "early-preview")
                .await
                .unwrap();
            let item = store.keyring.item(&account).unwrap().unwrap();
            HistoryDatabase::purge_account(&store.root, &account).unwrap();
            // The new format requires an existing owner, including after a lost SQLite file.
            assert_eq!(sessions.current_account_id(base).await.unwrap(), None);
            assert_eq!(
                HistoryDatabase::stored_generation(&store.root, &account).unwrap(),
                None
            );
            item.set_secret(b"early-preview", "text/plain").unwrap();
            let restored = AccountSessions::for_application(APP.to_owned());
            let session = restored.restore(base, USER).await.unwrap();
            let history = restored.open_history(session).await.unwrap();
            assert_eq!(
                Keyring::token(&item).unwrap().history_generation,
                Some(history.generation())
            );
        }),
        "interrupt-after-keyring" => interrupt_renewal(BASE),
        "exit-after-keyring-write" => {
            let store = store();
            let base = std::env::var("UMMKA_KEYRING_TEST_BASE").unwrap();
            let account = Account::new(&base, USER).unwrap();
            store
                .save_login(
                    &account,
                    crate::credentials::LoginHistory::KEEP,
                    |destination, generation| {
                        store.keyring.save(
                            destination,
                            &account,
                            &token("interrupted"),
                            generation,
                        )?;
                        // Stop after Secret Service accepted the write but before SQLite committed.
                        std::process::exit(78);
                    },
                )
                .unwrap();
            panic!("interrupted login returned");
        }
        "signout-after-interruption" => tauri::async_runtime::block_on(async {
            use crate::{
                authentication::SignOut, history::originals::OriginalStart, rest::RestConnection,
            };
            use std::os::unix::fs::MetadataExt;
            let base = "https://chat.example.test/uncommitted-renewal";
            let account = Account::new(base, USER).unwrap();
            let store = store();
            sessions.activate(base, USER, "committed").await.unwrap();
            let connection = RestConnection::new(base)
                .unwrap()
                .for_account(&sessions, USER)
                .await
                .unwrap();
            let mut history = connection.open_history(&sessions).await.unwrap();
            history
                .save_draft(USER, None, None, "draft before interrupted renewal")
                .unwrap();
            let OriginalStart::Write(attempt, file) = history.start_original(USER).unwrap() else {
                panic!("expected new original");
            };
            drop(file);
            let held = history.publish_original(attempt, || Ok(())).unwrap();
            interrupt_renewal(base);
            assert!(matches!(
                connection.open_history(&sessions).await,
                Err(TransportError::SessionUnavailable)
            ));
            assert_eq!(
                connection.sign_out(&sessions).await.unwrap(),
                SignOut::Unconfirmed
            );
            assert_eq!(held.metadata().unwrap().nlink(), 1);
            // Once the owner row has been cleared, a failed filesystem cleanup must remain retryable.
            let originals = store.root.join("originals");
            let saved = store.root.join("fixture-originals");
            std::fs::rename(&originals, &saved).unwrap();
            std::fs::write(&originals, []).unwrap();
            assert!(matches!(
                connection.sign_out_on_device(&sessions).await,
                Err(TransportError::HistoryStorageUnavailable)
            ));
            assert!(store.keyring.item(&account).unwrap().is_none());
            std::fs::remove_file(&originals).unwrap();
            std::fs::rename(&saved, &originals).unwrap();
            assert_eq!(
                connection.sign_out_on_device(&sessions).await.unwrap(),
                Removal::Removed
            );
            assert_eq!(held.metadata().unwrap().nlink(), 0);
            sessions.activate(base, USER, "fresh").await.unwrap();
            let fresh = sessions.restore(base, USER).await.unwrap();
            assert!(
                sessions
                    .open_history(fresh)
                    .await
                    .unwrap()
                    .read_draft(USER, None)
                    .unwrap()
                    .message
                    .is_empty()
            );
            assert_eq!(
                connection.sign_out_on_device(&sessions).await.unwrap(),
                Removal::Superseded
            );
        }),
        "recover-interrupted" => tauri::async_runtime::block_on(async {
            let store = store();
            let item = store.keyring.item(&account).unwrap().unwrap();
            let saved = Keyring::token(&item).unwrap();
            assert!(saved.secret() == b"interrupted");
            let previous = HistoryDatabase::stored_generation(&store.root, &account).unwrap();
            assert_ne!(saved.history_generation, previous);
            assert_eq!(sessions.current_account_id(BASE).await.unwrap(), None);
            assert!(matches!(
                sessions.restore(BASE, USER).await,
                Err(TransportError::SessionUnavailable)
            ));
            assert_eq!(
                HistoryDatabase::stored_generation(&store.root, &account).unwrap(),
                previous
            );
            assert!(matches!(
                sessions.activate(BASE, OTHER, "other-account").await,
                Err(TransportError::InstallationAccountConflict)
            ));
            sessions.activate(BASE, USER, "fresh").await.unwrap();
            let mut history = sessions
                .open_history(sessions.restore(BASE, USER).await.unwrap())
                .await
                .unwrap();
            assert_eq!(
                history.read_draft(USER, None).unwrap().message,
                "draft for restart checks"
            );
            assert_ne!(Some(history.generation()), previous);
        }),
        "failed-file-retirement" => tauri::async_runtime::block_on(async {
            let store = store();
            let old = store.read(&account).unwrap().unwrap();
            let mut history = store.open_history(&account, &old).unwrap();
            use crate::history::originals::OriginalStart;
            use std::io::{Read as _, Write as _};
            let OriginalStart::Write(attempt, mut file) = history.start_original(USER).unwrap()
            else {
                panic!("expected active download");
            };
            file.write_all(b"still downloading").unwrap();
            let locks = std::fs::read_dir(store.root.join("original-writers"))
                .unwrap()
                .map(|entry| entry.unwrap().path())
                .find(|dir| std::fs::read_dir(dir).unwrap().next().is_some())
                .unwrap();
            // The pending scan completes before retirement encounters this invalid reservation.
            let broken = locks.join("invalid-reservation");
            std::fs::create_dir(&broken).unwrap();
            let result = sessions.activate(BASE, USER, "failed-cleanup").await;
            std::fs::remove_dir(&broken).unwrap();
            file.write_all(b" after failure").unwrap();
            let mut original = history.publish_original(attempt, || Ok(())).unwrap();
            let mut bytes = Vec::new();
            original.read_to_end(&mut bytes).unwrap();
            assert_eq!(bytes, b"still downloading after failure");
            assert!(matches!(
                result,
                Err(TransportError::HistoryStorageUnavailable)
            ));
            let retained = store.read(&account).unwrap().unwrap();
            assert_eq!(retained.history_generation, old.history_generation);
            assert!(retained.secret() == old.secret());
            assert_eq!(
                history.read_draft(USER, None).unwrap().message,
                "draft for restart checks"
            );
        }),
        "signout-owner-cleared" => tauri::async_runtime::block_on(async {
            use crate::history::originals::OriginalStart;
            let base = "https://chat.example.test/interrupted-signout";
            let account = Account::new(base, USER).unwrap();
            sessions
                .activate(base, USER, "before-signout")
                .await
                .unwrap();
            let session = sessions.restore(base, USER).await.unwrap();
            let mut history = sessions.open_history(session).await.unwrap();
            let OriginalStart::Write(attempt, file) = history.start_original(USER).unwrap() else {
                panic!("expected new original");
            };
            drop(file);
            history.publish_original(attempt, || Ok(())).unwrap();
            // Persist precisely the sign-out boundary between SQLite purge and file removal.
            HistoryDatabase::purge_account(&store().root, &account).unwrap();
        }),
        "signin-after-cleared-owner" => tauri::async_runtime::block_on(async {
            let base = "https://chat.example.test/interrupted-signout";
            assert_eq!(sessions.current_account_id(base).await.unwrap(), None);
            sessions
                .activate(base, USER, "after-signout")
                .await
                .unwrap();
            let session = sessions.restore(base, USER).await.unwrap();
            let mut history = sessions.open_history(session).await.unwrap();
            assert!(!history.has_cached_original(USER).unwrap());
        }),
        "separate-profile" => tauri::async_runtime::block_on(async {
            assert_eq!(sessions.current_account_id(BASE).await.unwrap(), None);
            sessions
                .activate(BASE, OTHER, "separate-profile")
                .await
                .unwrap();
            assert_eq!(
                sessions.current_account_id(BASE).await.unwrap().as_deref(),
                Some(OTHER)
            );
        }),
        "alias-profile" => {
            assert!(store().read(&account).unwrap().unwrap().secret() == b"fresh");
        }
        "conditional" => {
            let store = store();
            assert_eq!(
                store.remove_matching(&account, &token("first")).unwrap(),
                Removal::Superseded
            );
            assert!(store.read(&account).unwrap().unwrap().secret() == b"fresh");
        }
        "race-a" | "race-b" => {
            let (id, peer) = if phase == "race-a" {
                (USER, "race-b")
            } else {
                (OTHER, "race-a")
            };
            let sync = PathBuf::from(std::env::var_os("XDG_RUNTIME_DIR").unwrap());
            {
                let store = store();
                let _guard = store.writer().unwrap();
                let second = std::fs::File::open(store.root.join("session-writes.lock")).unwrap();
                assert!(matches!(
                    second.try_lock(),
                    Err(std::fs::TryLockError::WouldBlock)
                ));
            }
            std::fs::write(sync.join(&phase), []).unwrap();
            let start = std::time::Instant::now();
            while !sync.join(peer).exists() {
                assert!(
                    start.elapsed() < std::time::Duration::from_secs(15),
                    "peer writer did not start"
                );
                std::thread::sleep(std::time::Duration::from_millis(5));
            }
            let result = tauri::async_runtime::block_on(sessions.activate(RACE, id, "race-token"));
            assert!(matches!(
                result,
                Ok(()) | Err(TransportError::InstallationAccountConflict)
            ));
        }
        "rejected-renewal" => {
            use crate::history::originals::OriginalStart;
            use std::io::{Read, Write};

            let store = store();
            let current = store.read(&account).unwrap().unwrap();
            let mut history = store.open_history(&account, &current).unwrap();
            let OriginalStart::Write(attempt, mut file) = history.start_original(OTHER).unwrap()
            else {
                panic!("expected a new transfer")
            };
            file.write_all(b"original in progress").unwrap();
            drop(file);
            let failed = store.save_login(
                &account,
                crate::credentials::LoginHistory::KEEP,
                |destination, generation| {
                    assert_ne!(Some(generation), current.history_generation);
                    let result = std::process::Command::new("gdbus")
                        .args([
                            "call",
                            "--session",
                            "--dest",
                            "org.freedesktop.secrets",
                            "--object-path",
                            "/org/freedesktop/secrets",
                            "--method",
                            "org.freedesktop.Secret.Service.Lock",
                            "['/org/freedesktop/secrets/aliases/default']",
                        ])
                        .output()
                        .unwrap();
                    assert!(result.status.success());
                    store.keyring.save(
                        destination,
                        &account,
                        &token("rejected-renewal"),
                        generation,
                    )
                },
            );
            assert_eq!(failed, Err(CredentialError::StorageUnavailable));
            history.publish_original(attempt, || Ok(())).unwrap();
            let mut original = Vec::new();
            history
                .open_original(OTHER)
                .unwrap()
                .unwrap()
                .read_to_end(&mut original)
                .unwrap();
            assert_eq!(original, b"original in progress");
            assert_eq!(
                history.read_draft(USER, None).unwrap().message,
                "draft for restart checks"
            );
            // The next daemon session checks the original secret and generation after unlocking.
            std::fs::write(
                store.root.join("expected-test-generation"),
                current.history_generation.unwrap(),
            )
            .unwrap();
        }
        "locked" => {
            let store = store();
            let missing = Account::new(MISSING, USER).unwrap();
            assert_eq!(
                store.save(&missing, &token("locked-empty")),
                Err(CredentialError::StorageUnavailable)
            );
            assert!(matches!(
                store.read(&account),
                Err(CredentialError::StorageUnavailable)
            ));
            assert_eq!(
                store.account_ids(BASE),
                Err(CredentialError::StorageUnavailable)
            );
            assert_eq!(
                store.remove(&account),
                Err(CredentialError::StorageUnavailable)
            );
            assert_eq!(
                store.save(&account, &token("refused")),
                Err(CredentialError::StorageUnavailable)
            );
        }
        "remove" => {
            let store = store();
            assert_eq!(store.account_ids(RACE).unwrap().len(), 1);
            let current = store.read(&account).unwrap().unwrap();
            assert_eq!(
                std::fs::read(store.root.join("expected-test-generation")).unwrap(),
                current.history_generation.unwrap()
            );
            assert!(store.read(&account).unwrap().unwrap().secret() == b"fresh");
            assert_eq!(
                store
                    .remove_matching(&account, &store.read(&account).unwrap().unwrap())
                    .unwrap(),
                Removal::Removed
            );
        }
        "confirm" => tauri::async_runtime::block_on(async {
            assert!(matches!(
                sessions.restore(BASE, USER).await,
                Err(TransportError::SessionUnavailable)
            ));
            sessions
                .open_history(sessions.restore(PEER, USER).await.unwrap())
                .await
                .unwrap();
        }),
        "seed-before-forget" => tauri::async_runtime::block_on(async {
            use crate::history::originals::OriginalStart;

            sessions
                .activate(BASE, USER, "before-forget")
                .await
                .unwrap();
            let session = sessions.restore(BASE, USER).await.unwrap();
            let mut previous = sessions.open_history(session).await.unwrap();
            previous
                .save_draft(USER, None, None, "to be removed")
                .unwrap();
            let OriginalStart::Write(attempt, file) = previous.start_original(USER).unwrap() else {
                panic!("expected a new original");
            };
            drop(file);
            previous.publish_original(attempt, || Ok(())).unwrap();
        }),
        "forget-without-item" => tauri::async_runtime::block_on(async {
            use std::os::unix::fs::MetadataExt;

            let store = store();
            let session = sessions.restore(BASE, USER).await.unwrap();
            let mut previous = sessions.open_history(session).await.unwrap();
            let original = previous.open_original(USER).unwrap().unwrap();
            assert_eq!(original.metadata().unwrap().nlink(), 1);
            store
                .keyring
                .item(&account)
                .unwrap()
                .unwrap()
                .delete()
                .unwrap();
            sessions.forget(BASE, USER).await.unwrap();
            assert_eq!(original.metadata().unwrap().nlink(), 0);
            assert!(matches!(
                previous.read_draft(USER, None),
                Err(crate::history::HistoryError::StaleOwner)
            ));
            sessions.activate(BASE, OTHER, "new-owner").await.unwrap();
            let fresh = sessions.restore(BASE, OTHER).await.unwrap();
            let mut history = sessions.open_history(fresh).await.unwrap();
            assert!(history.read_draft(USER, None).unwrap().message.is_empty());
        }),
        "retry-draft-reclamation" => tauri::async_runtime::block_on(async {
            use crate::{authentication::SignOut, rest::RestConnection};
            let base = "https://chat.example.test/signout-checkpoint";
            let account = Account::new(base, USER).unwrap();
            let store = store();
            sessions
                .activate(base, USER, "draft-session")
                .await
                .unwrap();
            let connection = RestConnection::new(base)
                .unwrap()
                .for_account(&sessions, USER)
                .await
                .unwrap();
            let mut history = connection.open_history(&sessions).await.unwrap();
            history
                .save_draft(USER, None, None, "draft before sign-out")
                .unwrap();
            let path = history
                .read(|tx| Ok(PathBuf::from(tx.path().unwrap())))
                .unwrap();
            let mut reader = rusqlite::Connection::open(&path).unwrap();
            let snapshot = reader.transaction().unwrap();
            let draft: String = snapshot
                .query_row("SELECT message FROM composer_draft", [], |row| row.get(0))
                .unwrap();
            assert_eq!(draft, "draft before sign-out");
            store
                .keyring
                .item(&account)
                .unwrap()
                .unwrap()
                .delete()
                .unwrap();
            assert!(matches!(
                connection.sign_out_on_device(&sessions).await,
                Err(TransportError::HistoryStorageUnavailable)
            ));
            assert_eq!(
                HistoryDatabase::stored_generation(&store.root, &account).unwrap(),
                None
            );
            assert!(matches!(
                connection.open_history(&sessions).await,
                Err(TransportError::SessionUnavailable)
            ));
            assert_eq!(
                connection.sign_out(&sessions).await.unwrap(),
                SignOut::Unconfirmed
            );
            assert!(matches!(
                connection.sign_out_on_device(&sessions).await,
                Err(TransportError::HistoryStorageUnavailable)
            ));
            drop(snapshot);
            assert_eq!(
                connection.sign_out_on_device(&sessions).await.unwrap(),
                Removal::Removed
            );
            assert_eq!(
                std::fs::metadata(path.with_extension("sqlite-wal"))
                    .unwrap()
                    .len(),
                0
            );
            assert_eq!(
                connection.sign_out(&sessions).await.unwrap(),
                SignOut::Superseded
            );
        }),
        "retry-partial-signout" => tauri::async_runtime::block_on(async {
            use crate::{history::originals::OriginalStart, rest::RestConnection};
            use std::os::unix::fs::MetadataExt;
            let base = "https://chat.example.test/signout-retry";
            let account = Account::new(base, USER).unwrap();
            let store = store();
            let former_generation = store
                .save(&account, &token("former-signout"))
                .unwrap()
                .unwrap();
            sessions
                .activate(base, USER, "retry-signout")
                .await
                .unwrap();
            let connection = RestConnection::new(base)
                .unwrap()
                .for_account(&sessions, USER)
                .await
                .unwrap();
            let mut history = connection.open_history(&sessions).await.unwrap();
            let OriginalStart::Write(attempt, file) = history.start_original(USER).unwrap() else {
                panic!("expected new original");
            };
            drop(file);
            let original = history.publish_original(attempt, || Ok(())).unwrap();
            let originals = store.root.join("originals");
            let saved = store.root.join("fixture-originals");
            std::fs::rename(&originals, &saved).unwrap();
            std::fs::write(&originals, []).unwrap();
            assert!(matches!(
                connection.sign_out_on_device(&sessions).await,
                Err(TransportError::HistoryStorageUnavailable)
            ));
            assert_eq!(
                HistoryDatabase::stored_generation(&store.root, &account).unwrap(),
                None
            );
            assert!(store.keyring.item(&account).unwrap().is_some());
            assert!(matches!(
                connection.open_history(&sessions).await,
                Err(TransportError::SessionUnavailable)
            ));
            std::fs::remove_file(&originals).unwrap();
            std::fs::rename(&saved, &originals).unwrap();
            assert_eq!(
                store.remove_retired(&account, former_generation).unwrap(),
                Removal::Superseded
            );
            assert_eq!(original.metadata().unwrap().nlink(), 1);
            assert_eq!(
                connection.sign_out_on_device(&sessions).await.unwrap(),
                Removal::Removed
            );
            assert!(store.keyring.item(&account).unwrap().is_none());
            assert_eq!(original.metadata().unwrap().nlink(), 0);
        }),
        "conditional-without-item" => tauri::async_runtime::block_on(async {
            use crate::history::originals::OriginalStart;
            use crate::rest::RestConnection;
            use std::os::unix::fs::MetadataExt;

            sessions.activate(BASE, USER, "former").await.unwrap();
            let former = RestConnection::new(BASE)
                .unwrap()
                .for_account(&sessions, USER)
                .await
                .unwrap();
            let current_sessions = AccountSessions::for_application(APP.to_owned());
            current_sessions
                .activate(BASE, USER, "current")
                .await
                .unwrap();
            let signed_in = RestConnection::new(BASE)
                .unwrap()
                .for_account(&current_sessions, USER)
                .await
                .unwrap();
            let resumed_sessions = AccountSessions::for_application(APP.to_owned());
            let resumed = RestConnection::new(BASE)
                .unwrap()
                .for_account(&resumed_sessions, USER)
                .await
                .unwrap();
            let mut history = resumed.open_history(&resumed_sessions).await.unwrap();
            history
                .save_draft(USER, None, None, "draft for latest login")
                .unwrap();
            let OriginalStart::Write(attempt, file) = history.start_original(USER).unwrap() else {
                panic!("expected a new original")
            };
            drop(file);
            history.publish_original(attempt, || Ok(())).unwrap();
            let original = history.open_original(USER).unwrap().unwrap();
            store()
                .keyring
                .item(&account)
                .unwrap()
                .unwrap()
                .delete()
                .unwrap();
            assert!(matches!(
                resumed.open_history(&resumed_sessions).await,
                Err(TransportError::SessionUnavailable)
            ));
            assert!(matches!(
                former.open_history(&sessions).await,
                Err(TransportError::SessionUnavailable)
            ));
            use crate::authentication::SignOut;
            assert_eq!(
                former.sign_out(&sessions).await.unwrap(),
                SignOut::Superseded
            );
            assert_eq!(
                resumed.sign_out(&resumed_sessions).await.unwrap(),
                SignOut::Unconfirmed
            );
            assert_eq!(original.metadata().unwrap().nlink(), 1);
            assert_eq!(
                former.sign_out_on_device(&sessions).await.unwrap(),
                Removal::Superseded
            );
            assert_eq!(
                history.read_draft(USER, None).unwrap().message,
                "draft for latest login"
            );
            assert_eq!(original.metadata().unwrap().nlink(), 1);
            assert_eq!(
                resumed.sign_out_on_device(&resumed_sessions).await.unwrap(),
                Removal::Removed
            );
            assert_eq!(original.metadata().unwrap().nlink(), 0);
            assert_eq!(
                resumed.sign_out(&resumed_sessions).await.unwrap(),
                SignOut::Superseded
            );
            assert!(matches!(
                history.read_draft(USER, None),
                Err(crate::history::HistoryError::StaleOwner)
            ));
            assert_eq!(
                signed_in
                    .sign_out_on_device(&current_sessions)
                    .await
                    .unwrap(),
                Removal::Removed
            );

            current_sessions
                .activate(BASE, USER, "last-login")
                .await
                .unwrap();
            let current = RestConnection::new(BASE)
                .unwrap()
                .for_account(&current_sessions, USER)
                .await
                .unwrap();
            store()
                .keyring
                .item(&account)
                .unwrap()
                .unwrap()
                .delete()
                .unwrap();
            assert_eq!(
                current.sign_out_on_device(&current_sessions).await.unwrap(),
                Removal::Removed
            );
            current_sessions
                .activate(BASE, OTHER, "other-owner")
                .await
                .unwrap();
            current_sessions.forget(BASE, OTHER).await.unwrap();
        }),
        _ => panic!("unknown test phase"),
    }
}

fn interrupt_renewal(base: &str) {
    let result = std::process::Command::new(std::env::current_exe().unwrap())
        .args([
            "--ignored",
            "--exact",
            "credentials::linux::tests::saved_session_process",
        ])
        .env("UMMKA_KEYRING_PHASE", "exit-after-keyring-write")
        .env("UMMKA_KEYRING_TEST_BASE", base)
        .status()
        .unwrap();
    assert_eq!(result.code(), Some(78));
}
