//! Account files change under the platform credential writer, before the token changes.
use super::CredentialError;
use crate::history::{HistoryDatabase, originals::OriginalLocations};
use crate::sessions::Account;
use std::path::Path;

#[cfg(any(test, not(target_os = "ios")))]
pub(super) fn prepare_login(
    root: &Path,
    cache: &Path,
    account: &Account,
    credential_exists: bool,
) -> Result<(), CredentialError> {
    HistoryDatabase::retire_existing(root, account, credential_exists)?;
    let originals = originals_for_change(root, cache, account)?;
    if credential_exists {
        originals.retire()
    } else {
        originals.purge()
    }
    .map_err(|_| CredentialError::HistoryStorageUnavailable)
}

pub(super) fn remove(root: &Path, cache: &Path, account: &Account) -> Result<(), CredentialError> {
    HistoryDatabase::purge_account(root, account)?;
    originals_for_change(root, cache, account)?
        .purge()
        .map_err(|_| CredentialError::HistoryStorageUnavailable)
}

fn originals_for_change(
    root: &Path,
    cache: &Path,
    account: &Account,
) -> Result<OriginalLocations, CredentialError> {
    let originals = OriginalLocations::new(root, cache, account);
    #[cfg(target_os = "android")]
    super::android::revoke_viewers(&originals.scope)?;
    Ok(originals)
}

#[cfg(all(test, not(target_os = "android")))]
mod tests {
    use super::*;
    use crate::history::{AccountHistory, originals::OriginalStart};
    use std::fs;

    #[test]
    fn closing_before_publication_preserves_the_unpublished_history() {
        let root = tempfile::tempdir().unwrap();
        let id = "abcdefghijklmnopqrstuvwxyz";
        let account = Account::new("https://chat.example.test", id).unwrap();
        let mut history =
            AccountHistory::open_with_cache(root.path(), root.path(), &account).unwrap();
        history.save_draft(id, None, None, "still here").unwrap();
        let mut reset = super::super::LoginHistory::reset(history.generation(), || Ok(()));
        assert!(reset.guard().claim());
        assert_eq!(
            reset.publish(root.path(), root.path(), &account, || -> Result<(), _> {
                panic!("late credential write")
            }),
            Err(CredentialError::SessionUnavailable)
        );
        assert_eq!(history.read_draft(id, None).unwrap().message, "still here");
        let mut keep = super::super::LoginHistory::KEEP;
        let permit = keep.guard();
        keep.publish(root.path(), root.path(), &account, || {
            assert!(!permit.claim(), "shutdown took a committed grant");
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn reports_incomplete_reset_if_publishing_the_credential_fails_after_purge() {
        let root = tempfile::tempdir().unwrap();
        let cache = tempfile::tempdir().unwrap();
        let id = "abcdefghijklmnopqrstuvwxyz";
        let account = Account::new("https://chat.example.test", id).unwrap();
        let mut history =
            AccountHistory::open_with_cache(root.path(), cache.path(), &account).unwrap();
        history.save_draft(id, None, None, "local only").unwrap();
        let result = super::super::LoginHistory::reset([1; 16], || Ok(())).publish(
            root.path(),
            cache.path(),
            &account,
            || Err::<(), _>(CredentialError::StorageUnavailable),
        );
        assert_eq!(result, Err(CredentialError::ResetIncomplete));
        assert_eq!(
            history.read_draft(id, None),
            Err(crate::history::HistoryError::StaleOwner)
        );
    }

    #[test]
    fn only_a_renewal_keeps_ready_files_and_a_rejected_login_leaves_them_alone() {
        let root = tempfile::tempdir().unwrap();
        let cache = tempfile::tempdir().unwrap();
        let id = "abcdefghijklmnopqrstuvwxyz";
        let account = Account::new("https://chat.example.test/team", id).unwrap();
        let peer = Account::new("https://chat.example.test/other", id).unwrap();
        let open =
            |account| AccountHistory::open_with_cache(root.path(), cache.path(), account).unwrap();
        for owner in [&account, &peer] {
            let mut history = open(owner);
            let OriginalStart::Write(attempt, file) = history.start_original(id).unwrap() else {
                panic!("expected a new original")
            };
            drop(file);
            history.publish_original(attempt, || Ok(())).unwrap();
        }
        let count = || {
            fs::read_dir(cache.path().join("originals"))
                .unwrap()
                .count()
        };
        let mut old = open(&account);
        assert_eq!(
            prepare_login(root.path(), cache.path(), &account, false),
            Err(CredentialError::HistoryStorageUnavailable)
        );
        assert!(old.has_cached_original(id).unwrap());
        prepare_login(root.path(), cache.path(), &account, true).unwrap();
        assert!(matches!(
            old.read(|_| Ok(())),
            Err(crate::history::HistoryError::StaleOwner)
        ));
        assert!(open(&account).has_cached_original(id).unwrap());

        // Simulate leftover bytes after the credential and its history were removed.
        HistoryDatabase::purge_account(root.path(), &account).unwrap();
        assert_eq!(count(), 2);
        prepare_login(root.path(), cache.path(), &account, false).unwrap();
        assert_eq!(count(), 1);
        assert!(open(&peer).has_cached_original(id).unwrap());
        remove(root.path(), cache.path(), &peer).unwrap();
        assert_eq!(count(), 0);
    }
}
