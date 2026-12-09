use super::*;
use crate::history::HistoryDatabase;
use crate::{rest::TransportError, sessions::AccountSessions};
use security_framework::os::macos::keychain::CreateOptions;
use std::fs::{self, File};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;

const BASE: &str = "https://chat.example.test/Team";
const PEER: &str = "https://chat.example.test/peers";
const RACE: &str = "https://chat.example.test/race";
const REPLACEMENT: &str = "https://chat.example.test/replaced-user";
const PREFIX: &str = "https://chat.example.test/team";
const FIRST: &str = "Abc01234567890123456789012";
const CASE_PEER: &str = "abc01234567890123456789012";
const SECOND: &str = "bbc01234567890123456789012";

fn keychain_command(args: &[&str]) -> Vec<u8> {
    let output = Command::new("/usr/bin/security")
        .args(args)
        .output()
        .unwrap();
    assert!(output.status.success(), "fixture keychain command failed");
    output.stdout
}

struct DisposableKeychain(PathBuf);
impl Drop for DisposableKeychain {
    fn drop(&mut self) {
        let _ = Command::new("/usr/bin/security")
            .arg("delete-keychain")
            .arg(&self.0)
            .output();
    }
}

#[test]
fn accounts_survive_processes_in_an_explicit_disposable_keychain() {
    let original = keychain_command(&["list-keychains", "-d", "user"]);
    let dir = tempfile::tempdir().unwrap();
    let keyfile = dir.path().join("accounts.keychain-db");
    let password = dir.path().file_name().unwrap().to_str().unwrap();
    drop(
        CreateOptions::new()
            .password(password)
            .create(&keyfile)
            .unwrap(),
    );
    let cleanup = DisposableKeychain(keyfile.clone());
    let keyfile = keyfile.to_str().unwrap();
    let run = |phase: &str| run_process(Path::new(keyfile), phase);
    run("cut-first");
    run("after-cut");
    run("seed");
    let writer = File::open(Path::new(keyfile).with_extension("writers.lock")).unwrap();
    assert_eq!(writer.metadata().unwrap().len(), 0);
    writer.lock().unwrap();
    run("writer-held");
    drop(writer);
    std::thread::scope(|scope| {
        scope.spawn(|| run("race-a"));
        run("race-b");
    });
    run("race-confirm");
    run("held-across-rotation");
    run("held-across-replacement");
    run("missing-keychain-item");
    keychain_command(&["lock-keychain", keyfile]);
    run("locked");
    keychain_command(&["unlock-keychain", "-p", password, keyfile]);
    run("remove");
    run("confirm");
    drop(cleanup);
    assert!(!Path::new(keyfile).exists());
    assert!(
        original == keychain_command(&["list-keychains", "-d", "user"]),
        "temporary keychain changed the user's search list"
    );
}

fn run_process(keyfile: &Path, phase: &str) {
    let result = Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "credentials::macos::tests::check_one_process",
            "--nocapture",
        ])
        .env("UMMKA_TEST_KEYCHAIN_PATH", keyfile)
        .env("UMMKA_TEST_KEYCHAIN_PHASE", phase)
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "keychain phase {phase} failed: {}",
        String::from_utf8_lossy(&result.stderr)
    );
    assert!(
        String::from_utf8_lossy(&result.stdout)
            .lines()
            .any(|line| line == format!("UMMKA_KEYCHAIN {phase}"))
    );
}

#[test]
fn check_one_process() {
    let Ok(phase) = std::env::var("UMMKA_TEST_KEYCHAIN_PHASE") else {
        return;
    };
    let file = std::env::var_os("UMMKA_TEST_KEYCHAIN_PATH").unwrap();
    let keychain = SecKeychain::open(Path::new(&file)).unwrap();
    let _interaction = SecKeychain::disable_user_interaction().unwrap();
    let writer = Path::new(&file).with_extension("writers.lock");
    let other_app = MacCredentialStore {
        cache: Path::new(&file).with_extension("other.cache"),
        writer: writer.clone(),
        keychain: keychain.clone(),
        application_id: "io.github.muxx.ummka.fixture-other".into(),
    };
    let store = MacCredentialStore {
        cache: Path::new(&file).with_extension("cache"),
        writer,
        keychain,
        application_id: "io.github.muxx.ummka.fixture".into(),
    };
    let first = Account::new(BASE, FIRST).unwrap();
    let second = Account::new(PEER, SECOND).unwrap();
    let case_peer = Account::new(BASE, CASE_PEER).unwrap();
    let neighbor = Account::new(PREFIX, FIRST).unwrap();
    let save = |store: &MacCredentialStore, account: &Account, raw| {
        store.save(account, &SessionToken::new(raw).unwrap())
    };
    let verify = |store: &MacCredentialStore, account: &Account, raw: &str| {
        assert!(
            store.read(account).unwrap().unwrap().secret() == raw.as_bytes(),
            "unexpected fixture credential"
        );
    };
    let reopen_sessions = || {
        let keyfile = PathBuf::from(&file);
        let application_id = store.application_id.clone();
        AccountSessions::with_store(move || {
            Ok(Box::new(MacCredentialStore::at_keychain(
                &keyfile,
                &application_id,
            )?))
        })
    };
    match phase.as_str() {
        "missing-keychain-item" => {
            let base = "https://chat.example.test/missing-keychain-item";
            let account = Account::new(base, FIRST).unwrap();
            let token = SessionToken::new("old-grant").unwrap();
            store.save(&account, &token).unwrap();
            let mut history = store.open_history(&account, &token).unwrap();
            history
                .save_draft(FIRST, None, None, "draft before key deletion")
                .unwrap();
            let draft = history.read_draft(FIRST, None).unwrap();
            let generation = history.generation();
            let (_, item) = store
                .keychain
                .find_generic_password(&store.service(base), FIRST)
                .unwrap();
            item.delete();
            assert!(store.read(&account).unwrap().is_none());
            let next = SessionToken::new("new-grant").unwrap();
            assert_eq!(
                store.save(&account, &next),
                Err(CredentialError::MissingHistoryCredential { generation })
            );
            assert_eq!(
                store.save(&Account::new(base, SECOND).unwrap(), &next),
                Err(CredentialError::HistoryStorageUnavailable)
            );
            let path = Path::new(&file);
            keychain_command(&["lock-keychain", path.to_str().unwrap()]);
            assert_eq!(
                store.save(&account, &next),
                Err(CredentialError::StorageUnavailable)
            );
            keychain_command(&[
                "unlock-keychain",
                "-p",
                path.parent()
                    .unwrap()
                    .file_name()
                    .unwrap()
                    .to_str()
                    .unwrap(),
                path.to_str().unwrap(),
            ]);
            assert_eq!(history.read_draft(FIRST, None).unwrap(), draft);
            assert_eq!(
                store.save(&account, &next),
                Err(CredentialError::MissingHistoryCredential { generation })
            );

            assert_eq!(
                store.remove_matching(&account, &token).unwrap(),
                Removal::Removed
            );
            assert_eq!(
                save(&store, &account, "replacement"),
                Err(CredentialError::MissingHistoryCredential { generation })
            );
            assert!(store.read(&account).unwrap().is_none());

            // The first lookup sees no item. Another process restores it before the
            // unlocked search, which must resume normal login for the same owner.
            let restored = std::cell::Cell::new(false);
            let present = super::super::has_login_for_save(
                store.private_root().unwrap(),
                &account,
                || store.account_ids(base),
                || {
                    store.ensure_unlocked()?;
                    if !restored.replace(true) {
                        store
                            .keychain
                            .add_generic_password(&store.service(base), FIRST, token.secret())
                            .unwrap();
                    }
                    Ok(())
                },
            )
            .unwrap();
            assert!(present && restored.get());
            store.save(&account, &next).unwrap();
            assert!(store.read(&account).unwrap().unwrap().secret() == next.secret());
            let mut renewed = store.open_history(&account, &next).unwrap();
            assert_ne!(renewed.generation(), generation);
            assert_eq!(renewed.read_draft(FIRST, None).unwrap(), draft);
        }
        "cut-first" => {
            let _guard = super::super::desktop_write_guard(&store.writer).unwrap();
            let ids = store.account_ids(BASE).unwrap();
            super::super::allow_account(&first, &ids).unwrap();
            HistoryDatabase::retire_existing(
                store.private_root().unwrap(),
                &first,
                !ids.is_empty(),
            )
            .unwrap();
            println!("UMMKA_KEYCHAIN {phase}");
            // Exit at the boundary between independent stores, without running destructors.
            std::process::exit(0);
        }
        "after-cut" => {
            assert!(!store.private_root().unwrap().join("history").exists());
            assert!(store.account_ids(BASE).unwrap().is_empty());
            save(&store, &case_peer, "after-cut").unwrap();
            verify(&store, &case_peer, "after-cut");
            store.remove(&case_peer).unwrap();
        }
        "held-across-rotation" => {
            let old = SessionToken::new("fixture-first").unwrap();
            let sessions = reopen_sessions();
            let stale = tauri::async_runtime::block_on(sessions.restore(BASE, FIRST)).unwrap();
            let mut history =
                tauri::async_runtime::block_on(sessions.open_history(stale.clone())).unwrap();
            run_process(Path::new(&file), "rotate");
            assert_eq!(
                history.write(|_| Ok(())),
                Err(crate::history::HistoryError::StaleOwner)
            );
            assert!(matches!(
                store.open_history(&first, &old),
                Err(CredentialError::SessionUnavailable)
            ));
            tauri::async_runtime::block_on(async {
                assert!(matches!(
                    sessions.open_history(stale.clone()).await,
                    Err(TransportError::SessionUnavailable)
                ));
                let current = sessions.restore(BASE, FIRST).await.unwrap();
                assert!(
                    !Arc::ptr_eq(&stale, &current),
                    "reopen returned the history-rejected session"
                );
                assert!(stale.lifetime().is_cancelled());
                assert!(matches!(
                    sessions.open_history(stale).await,
                    Err(TransportError::SessionUnavailable)
                ));
                assert!(Arc::ptr_eq(
                    &current,
                    &sessions.restore(BASE, FIRST).await.unwrap(),
                ));
                assert!(
                    sessions
                        .open_history(current)
                        .await
                        .unwrap()
                        .read(|_| Ok(()))
                        .is_ok()
                );
            });
            assert_eq!(store.remove_matching(&first, &old), Ok(Removal::Superseded));
            let current = SessionToken::new("fixture-updated").unwrap();
            assert!(
                store
                    .open_history(&first, &current)
                    .unwrap()
                    .read(|_| Ok(()))
                    .is_ok()
            );
        }
        "held-across-replacement" => {
            let original = Account::new(REPLACEMENT, FIRST).unwrap();
            let replacement = Account::new(REPLACEMENT, SECOND).unwrap();
            save(&store, &original, "fixture-replaced-user").unwrap();
            let sessions = reopen_sessions();
            let stale =
                tauri::async_runtime::block_on(sessions.restore(REPLACEMENT, FIRST)).unwrap();
            run_process(Path::new(&file), "replace-active-user");
            tauri::async_runtime::block_on(async {
                assert!(matches!(
                    sessions.open_history(stale.clone()).await,
                    Err(TransportError::SessionUnavailable)
                ));
                assert!(stale.lifetime().is_cancelled());
                assert!(matches!(
                    sessions.restore(REPLACEMENT, FIRST).await,
                    Err(TransportError::SessionUnavailable)
                ));
                assert_eq!(
                    sessions
                        .current_account_id(REPLACEMENT)
                        .await
                        .unwrap()
                        .as_deref(),
                    Some(SECOND)
                );
                let current = sessions.restore(REPLACEMENT, SECOND).await.unwrap();
                assert!(
                    sessions
                        .open_history(current)
                        .await
                        .unwrap()
                        .read(|_| Ok(()))
                        .is_ok()
                );
            });
            verify(&store, &replacement, "fixture-replacement-user");
            store.remove(&replacement).unwrap();
        }
        "replace-active-user" => {
            store
                .remove(&Account::new(REPLACEMENT, FIRST).unwrap())
                .unwrap();
            save(
                &store,
                &Account::new(REPLACEMENT, SECOND).unwrap(),
                "fixture-replacement-user",
            )
            .unwrap();
        }
        "seed" => {
            assert!(store.account_ids(BASE).unwrap().is_empty());
            // The preceding release stored an ordinary generic password with these exact attributes.
            store
                .keychain
                .add_generic_password(&store.service(BASE), FIRST, b"fixture-first")
                .unwrap();
            save(&store, &second, "fixture-second").unwrap();
            assert_eq!(
                save(&store, &case_peer, "fixture-case"),
                Err(CredentialError::InstallationAccountConflict)
            );
            save(&store, &neighbor, "fixture-neighbor").unwrap();
            save(&other_app, &first, "fixture-other-app").unwrap();
            let snapshot = |servers: &[&str]| {
                store.has_other_login(BASE, || {
                    // A concurrent login cannot write between the registry read and the last identity read.
                    assert!(matches!(
                        File::open(&store.writer).unwrap().try_lock(),
                        Err(std::fs::TryLockError::WouldBlock)
                    ));
                    Ok(servers.iter().map(|s| (*s).to_owned()).collect())
                })
            };
            assert_eq!(snapshot(&[BASE]), Ok(false));
            assert_eq!(snapshot(&[BASE, "https://absent.test", PREFIX]), Ok(true));
        }
        "writer-held" => {
            let guard = File::open(&store.writer).unwrap();
            assert!(matches!(
                guard.try_lock(),
                Err(std::fs::TryLockError::WouldBlock)
            ));
            verify(&store, &first, "fixture-first");
            // An unusable coordinator must stop every writer before it reaches Keychain.
            let unavailable = MacCredentialStore {
                cache: store.cache.clone(),
                keychain: store.keychain.clone(),
                application_id: store.application_id.clone(),
                writer: Path::new(&file).parent().unwrap().to_path_buf(),
            };
            let expected = SessionToken::new("fixture-first").unwrap();
            assert_eq!(
                unavailable.save(&first, &expected),
                Err(CredentialError::StorageUnavailable)
            );
            assert_eq!(
                unavailable.remove(&first),
                Err(CredentialError::StorageUnavailable)
            );
            assert_eq!(
                unavailable.remove_matching(&first, &expected),
                Err(CredentialError::StorageUnavailable)
            );
            verify(&store, &first, "fixture-first");
        }
        "rotate" => {
            assert_eq!(store.account_ids(BASE).unwrap(), [FIRST]);
            assert_eq!(store.account_ids(PEER).unwrap(), [SECOND]);
            assert_eq!(store.account_ids(PREFIX).unwrap(), [FIRST]);
            verify(&store, &first, "fixture-first");
            save(&store, &first, "fixture-updated").unwrap();
            assert!(matches!(
                store.account_ids("http://chat.example.test"),
                Err(CredentialError::InvalidInstallation)
            ));
        }
        "locked" => {
            assert!(matches!(
                store.read(&first),
                Err(CredentialError::StorageUnavailable)
            ));
            assert_eq!(
                save(&store, &first, "fixture-refused"),
                Err(CredentialError::StorageUnavailable)
            );
            assert_eq!(
                store.remove(&first),
                Err(CredentialError::StorageUnavailable)
            );
        }
        "remove" => {
            let old = SessionToken::new("fixture-first").unwrap();
            let current = SessionToken::new("fixture-updated").unwrap();
            assert_eq!(store.remove_matching(&first, &old), Ok(Removal::Superseded));
            verify(&store, &first, "fixture-updated");
            assert_eq!(
                store.remove_matching(&first, &current),
                Ok(Removal::Removed)
            );
            assert_eq!(
                store.remove_matching(&first, &current),
                Ok(Removal::Removed)
            );
            store.remove(&first).unwrap();
        }
        "confirm" => {
            assert!(store.read(&first).unwrap().is_none());
            assert!(store.account_ids(BASE).unwrap().is_empty());
            save(&store, &case_peer, "fixture-case").unwrap();
            verify(&store, &case_peer, "fixture-case");
            verify(&store, &second, "fixture-second");
            verify(&store, &neighbor, "fixture-neighbor");
            verify(&other_app, &first, "fixture-other-app");
            store
                .keychain
                .add_generic_password(&store.service(BASE), FIRST, &[0xff])
                .unwrap();
            assert!(matches!(
                store.read(&first),
                Err(CredentialError::InvalidEntry)
            ));
        }
        "race-a" | "race-b" => racing_writer(&store, Path::new(&file), &phase),
        "race-confirm" => {
            let ids = store.account_ids(RACE).unwrap();
            let mut successful = Vec::new();
            for (phase, id) in [("race-a", FIRST), ("race-b", SECOND)] {
                let outcome =
                    fs::read_to_string(Path::new(&file).with_extension(format!("{phase}-result")))
                        .unwrap();
                let account = Account::new(RACE, id).unwrap();
                if outcome == "saved" {
                    successful.push(id);
                    verify(&store, &account, phase);
                } else {
                    assert_eq!(outcome, "conflict");
                    assert!(store.read(&account).unwrap().is_none());
                }
            }
            assert_eq!(successful.len(), 1);
            assert_eq!(ids, successful);
            check_legacy_accounts(&store);
        }
        _ => panic!("unknown keychain fixture phase"),
    }
    println!("UMMKA_KEYCHAIN {phase}");
}

fn racing_writer(store: &MacCredentialStore, keyfile: &Path, phase: &str) {
    let (id, peer) = if phase == "race-a" {
        (FIRST, "race-b")
    } else {
        (SECOND, "race-a")
    };
    fs::write(keyfile.with_extension(phase), []).unwrap();
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
    while !keyfile.with_extension(peer).exists() {
        assert!(
            std::time::Instant::now() < deadline,
            "second writer did not start"
        );
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
    let account = Account::new(RACE, id).unwrap();
    let result = match store.save(&account, &SessionToken::new(phase).unwrap()) {
        Ok(_) => "saved",
        Err(CredentialError::InstallationAccountConflict) => "conflict",
        Err(error) => panic!("unexpected writer failure: {error}"),
    };
    fs::write(keyfile.with_extension(format!("{phase}-result")), result).unwrap();
}

fn check_legacy_accounts(store: &MacCredentialStore) {
    let base = "https://chat.example.test/legacy";
    for id in [FIRST, CASE_PEER] {
        store
            .keychain
            .add_generic_password(&store.service(base), id, id.as_bytes())
            .unwrap();
    }
    let first = Account::new(base, FIRST).unwrap();
    let token = SessionToken::new("new-grant").unwrap();
    assert_eq!(
        store.save(&first, &token),
        Err(CredentialError::InstallationAccountConflict)
    );
    for id in [FIRST, CASE_PEER] {
        let account = Account::new(base, id).unwrap();
        assert_eq!(
            store.read(&account).unwrap().unwrap().secret(),
            id.as_bytes()
        );
    }
    store
        .remove(&Account::new(base, CASE_PEER).unwrap())
        .unwrap();
    store.save(&first, &token).unwrap();
    assert_eq!(store.account_ids(base).unwrap(), [FIRST]);
    store
        .keychain
        .add_generic_password(&store.service(base), "malformed", b"fixture")
        .unwrap();
    assert_eq!(
        store.save(&first, &SessionToken::new("rejected").unwrap()),
        Err(CredentialError::InvalidEntry)
    );
    assert_eq!(
        store.read(&first).unwrap().unwrap().secret(),
        token.secret()
    );
}
