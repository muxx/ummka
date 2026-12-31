//! Simulator only. Separate app processes share the real iOS Keychain and sandbox.
use super::{
    Account, CredentialError, CredentialStore, HistoryDatabase, Keychain, Removal, SessionToken,
};
use crate::sessions::AccountSessions;

pub(crate) async fn exercise(stage: &str) -> Result<(), CredentialError> {
    let profile = "io.github.muxx.ummka.test";
    let store = Keychain::new(profile)?;
    let separate = Keychain::new("io.github.muxx.ummka.test.preview")?;
    let sessions = AccountSessions::for_application(profile.to_owned());
    let installation = "https://ios.example.test/chat";
    let id = "u".repeat(26);
    let account = Account::new(installation, &id).unwrap();
    let other = Account::new("https://ios.example.test/other", &id).unwrap();
    let conflicting = Account::new(installation, &"v".repeat(26)).unwrap();
    let first = SessionToken::new("fixture-one").unwrap();
    let next = SessionToken::new("fixture-two").unwrap();
    let channel = "c".repeat(26);
    let root = "r".repeat(26);
    if stage == "save" {
        // The restored sandbox has neither the excluded profile nor its
        // device-only key. Fresh activation must work through the app factory.
        assert!(!store.root.exists());
        assert!(
            sessions
                .current_account_id(installation)
                .await
                .unwrap()
                .is_none()
        );
        let passwords =
            AccountSessions::for_application("io.github.muxx.ummka.test.password".into());
        let signed = passwords
            .restore("https://chat.example.org/mattermost", &"b".repeat(26))
            .await
            .unwrap();
        assert_eq!(
            passwords
                .open_history(signed.clone())
                .await
                .unwrap()
                .read_draft(&channel, None)?
                .message,
            "password draft"
        );
        assert_eq!(
            passwords.forget_current(signed.clone()).await.unwrap(),
            Removal::Removed
        );
        assert!(
            passwords
                .restore(signed.account().installation(), signed.account().user_id())
                .await
                .is_err()
        );
        assert!(passwords.open_history(signed).await.is_err());
        crate::authentication::system_browser::check_saved_return(&sessions).await;
        sessions
            .activate(other.installation(), &id, "fixture-two")
            .await
            .unwrap();
        for (site, draft) in [(installation, "local"), (other.installation(), "peer")] {
            let session = sessions.restore(site, &id).await.unwrap();
            let mut history = sessions.open_history(session).await.unwrap();
            history.save_draft(&channel, None, None, draft)?;
            history.save_draft(&channel, Some(&root), None, &format!("{draft}\nreply"))?;
        }
        assert!(separate.read(&account)?.is_none());
        separate.save(&account, &next)?;
        return Ok(());
    }

    let check_drafts = |mut history: crate::history::AccountHistory,
                        expected: &str|
     -> Result<(), CredentialError> {
        assert_eq!(history.read_draft(&channel, None)?.message, expected);
        assert_eq!(
            history.read_draft(&channel, Some(&root))?.message,
            format!("{expected}\nreply")
        );
        for thread in [None, Some(root.as_str())] {
            assert!(history.pending_posts(&channel, thread, 0, 1)?.is_empty());
        }
        Ok(())
    };
    let peer = sessions.restore(other.installation(), &id).await.unwrap();
    check_drafts(sessions.open_history(peer.clone()).await.unwrap(), "peer")?;
    assert!(store.read(&other)?.unwrap().secret() == next.secret());
    if stage == "restore" {
        let old = sessions.restore(installation, &id).await.unwrap();
        check_drafts(sessions.open_history(old.clone()).await.unwrap(), "local")?;
        assert_eq!(
            store.current_account_id(installation)?.as_deref(),
            Some(id.as_str())
        );
        assert!(store.read(&conflicting)?.is_none());
        assert_eq!(
            store.save(&conflicting, &next),
            Err(CredentialError::InstallationAccountConflict)
        );
        let original = store.read(&account)?.unwrap();
        assert!(original.secret() == first.secret());
        sessions
            .activate(installation, &id, "fixture-one")
            .await
            .unwrap();
        assert_eq!(
            sessions.forget_current(old).await.unwrap(),
            Removal::Superseded
        );
        assert_eq!(
            store.remove_matching(&account, &original)?,
            Removal::Superseded
        );
        let fresh = sessions.restore(installation, &id).await.unwrap();
        assert_eq!(
            sessions.forget_current(fresh).await.unwrap(),
            Removal::Removed
        );
        assert!(store.account_ids(installation)?.is_empty());
        assert!(separate.read(&account)?.unwrap().secret() == next.secret());
        // Terminate after SQLite has been purged, before the final Keychain deletion.
        HistoryDatabase::purge_account(&separate.root, &account)?;
        return Ok(());
    }

    assert!(sessions.restore(installation, &id).await.is_err());
    assert!(sessions.account_ids(installation).await.unwrap().is_empty());
    let interrupted = AccountSessions::for_application(separate.profile.clone());
    assert_eq!(
        interrupted.account_ids(installation).await.unwrap(),
        [id.as_str()]
    );
    assert!(interrupted.restore(installation, &id).await.is_err());
    assert!(
        interrupted
            .current_account_id(installation)
            .await
            .unwrap()
            .is_none()
    );
    assert!(separate.account_ids(installation)?.is_empty());
    assert_eq!(
        sessions.forget_current(peer).await.unwrap(),
        Removal::Removed
    );
    let key = super::Key::new(profile, installation)?;
    store.save(&account, &first)?;
    let first = store.read(&account)?.unwrap();
    {
        let mut history = store.open_history(&account, &first)?;
        for thread in [None, Some(root.as_str())] {
            assert!(history.read_draft(&channel, thread)?.message.is_empty());
        }
    }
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
        store.current_account_id(installation),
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
    Ok(())
}
