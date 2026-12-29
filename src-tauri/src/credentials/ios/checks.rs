//! Simulator only. Two independent app processes share the real iOS Keychain.
use super::{Account, CredentialError, Keychain, Removal, SessionToken};

pub(crate) fn start() {
    let Ok(stage) = std::env::var("UMMKA_IOS_KEYCHAIN_CHECK") else {
        return;
    };
    std::thread::spawn(move || {
        let save = match stage.as_str() {
            "save" => true,
            "restore" => false,
            _ => return,
        };
        let status = match exercise(save) {
            Ok(()) => "passed".to_owned(),
            Err(error) => format!("failed {error}"),
        };
        // The harness reads only the outcome, never the stored data.
        let directory = std::path::PathBuf::from(std::env::var_os("HOME").unwrap()).join("tmp");
        let target = directory.join(format!("keychain-{stage}"));
        let pending = target.with_extension("pending");
        std::fs::write(&pending, status).unwrap();
        std::fs::rename(pending, target).unwrap();
    });
}

fn exercise(save: bool) -> Result<(), CredentialError> {
    let installation = "https://ios.example.test/chat";
    let id = "u".repeat(26);
    let account = Account::new(installation, &id).unwrap();
    let other = Account::new("https://ios.example.test/other", &id).unwrap();
    let conflicting = Account::new(installation, &"v".repeat(26)).unwrap();
    let first = SessionToken::new("fixture-one").unwrap();
    let next = SessionToken::new("fixture-two").unwrap();
    let store = Keychain::new("io.github.muxx.ummka.test");
    let separate = Keychain::new("io.github.muxx.ummka.test.preview");
    if save {
        assert!(store.owner(installation)?.is_none());
        store.save(&account, &first)?;
        assert!(store.read(&other)?.is_none());
        assert!(separate.read(&account)?.is_none());
        store.save(&other, &next)?;
        separate.save(&account, &next)?;
    } else {
        assert_eq!(store.owner(installation)?.as_deref(), Some(id.as_str()));
        assert!(store.read(&conflicting)?.is_none());
        assert_eq!(
            store.save(&conflicting, &next),
            Err(CredentialError::InstallationAccountConflict)
        );
        assert!(store.read(&account)?.unwrap().secret() == first.secret());
        store.save(&account, &next)?;
        assert_eq!(
            store.remove_matching(&account, &first)?,
            Removal::Superseded
        );
        assert!(store.read(&account)?.unwrap().secret() == next.secret());
        assert_eq!(store.remove_matching(&account, &next)?, Removal::Removed);
        assert_eq!(store.remove_matching(&account, &next)?, Removal::Removed);
        assert!(store.owner(installation)?.is_none());
        assert!(store.read(&other)?.unwrap().secret() == next.secret());
        assert!(separate.read(&account)?.unwrap().secret() == next.secret());
        assert_eq!(store.remove_matching(&other, &next)?, Removal::Removed);
        assert_eq!(separate.remove_matching(&account, &next)?, Removal::Removed);

        let key = super::Key::new(store.profile, installation)?;
        store.save(&account, &first)?;
        super::security::set_test_protection(&key, false)?;
        assert!(matches!(
            store.read(&account),
            Err(CredentialError::InvalidEntry)
        ));
        assert_eq!(
            store.save(&account, &next),
            Err(CredentialError::InvalidEntry)
        );
        assert_eq!(
            store.remove_matching(&account, &first),
            Err(CredentialError::InvalidEntry)
        );
        super::security::set_test_protection(&key, true)?;
        assert!(store.read(&account)?.unwrap().secret() == first.secret());
        assert_eq!(store.remove_matching(&account, &first)?, Removal::Removed);

        store.items.store(&key, b"invalid", false)?;
        assert_eq!(
            store.owner(installation),
            Err(CredentialError::InvalidEntry)
        );
        assert_eq!(
            store.save(&account, &first),
            Err(CredentialError::InvalidEntry)
        );
        assert_eq!(
            store.remove_matching(&account, &first),
            Err(CredentialError::InvalidEntry)
        );
        assert!(store.items.load(&key)?.as_deref() == Some(b"invalid".as_slice()));
        store.items.delete(&key)?;
    }
    Ok(())
}
