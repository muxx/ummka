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
            history.read(|_| Ok(())).unwrap();
            assert!(matches!(
                sessions.activate(BASE, OTHER, "other-user").await,
                Err(TransportError::InstallationAccountConflict)
            ));
            sessions.activate(BASE, USER, "renewed").await.unwrap();
        }),
        "conditional" => {
            let store = store();
            assert_eq!(
                store.remove_matching(&account, &token("first")).unwrap(),
                Removal::Superseded
            );
            assert!(store.read(&account).unwrap().unwrap().secret() == b"renewed");
        }
        "race-a" | "race-b" => {
            let id = if phase == "race-a" { USER } else { OTHER };
            let result = tauri::async_runtime::block_on(sessions.activate(RACE, id, "race-token"));
            assert!(matches!(
                result,
                Ok(()) | Err(TransportError::InstallationAccountConflict)
            ));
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
            assert!(store.read(&account).unwrap().unwrap().secret() == b"renewed");
            assert_eq!(
                store.remove_matching(&account, &token("renewed")).unwrap(),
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
        _ => panic!("unknown test phase"),
    }
}
