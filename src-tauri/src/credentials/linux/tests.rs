use super::*;
use crate::{rest::TransportError, sessions::AccountSessions};

const APP: &str = "test.ummka.linux-session-check";
const BASE: &str = "https://chat.example.test/Team";
const PEER: &str = "https://chat.example.test/team";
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
            store
                .keyring
                .item(&account)
                .unwrap()
                .unwrap()
                .delete()
                .unwrap();
        }
        "missing-item" => tauri::async_runtime::block_on(async {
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
        "recover-owner" => tauri::async_runtime::block_on(async {
            sessions.activate(BASE, USER, "recovered").await.unwrap();
            let session = sessions.restore(BASE, USER).await.unwrap();
            let mut history = sessions.open_history(session).await.unwrap();
            assert_eq!(
                history.read_draft(USER, None).unwrap().message,
                "draft before keyring removal"
            );
            assert!(matches!(
                store().open_history(&account, &token("renewed")),
                Err(CredentialError::SessionUnavailable)
            ));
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
            assert!(store().read(&account).unwrap().unwrap().secret() == b"recovered");
        }
        "conditional" => {
            let store = store();
            assert_eq!(
                store.remove_matching(&account, &token("first")).unwrap(),
                Removal::Superseded
            );
            assert!(store.read(&account).unwrap().unwrap().secret() == b"recovered");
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
            let failed = store.save_login(&account, |destination, generation| {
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
                store
                    .keyring
                    .save(destination, &account, &token("rejected-renewal"))
            });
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
                "draft before keyring removal"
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
            assert!(store.read(&account).unwrap().unwrap().secret() == b"recovered");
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
