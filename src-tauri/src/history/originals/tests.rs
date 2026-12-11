use super::*;
use std::io::{Read, Write};

const URL: &str = "https://example.test/One";
const ID: &str = "Abc01234567890123456789012";

fn account(base: &str) -> Account {
    Account::new(base, ID).unwrap()
}

fn history(root: &Path, account: &Account) -> AccountHistory {
    AccountHistory::open(root, account).unwrap()
}

fn write(history: &mut AccountHistory, id: &str, content: &[u8]) -> OriginalAttempt {
    let OriginalStart::Write(attempt, mut file) = history.start_original(id).unwrap() else {
        panic!("expected a cache miss")
    };
    file.write_all(content).unwrap();
    file.sync_all().unwrap();
    attempt
}

#[test]
fn withdrawn_renditions_stay_absent_until_a_new_transfer_publishes() {
    let dir = tempfile::tempdir().unwrap();
    let user = account(URL);
    let mut first = history(dir.path(), &user);
    let mut second = history(dir.path(), &user);
    let keys = [format!("thumbnail:{ID}"), format!("preview:{ID}")];
    let thumbnail = write(&mut first, &keys[0], b"thumbnail");
    first.publish_original(thumbnail, || Ok(())).unwrap();
    let pending = write(&mut first, &keys[1], b"pending preview");
    second.withdraw_representations(&keys).unwrap();
    assert!(first.publish_original(pending, || Ok(())).is_err());
    let mut reopened = history(dir.path(), &user);
    for key in &keys {
        assert!(reopened.open_original(key).unwrap().is_none());
    }
    let fresh = write(&mut reopened, &keys[1], b"fresh preview");
    reopened.publish_original(fresh, || Ok(())).unwrap();
    assert!(reopened.open_original(&keys[1]).unwrap().is_some());
}

#[test]
fn interrupted_and_orphaned_partial_are_invisible_and_a_live_writer_is_exclusive() {
    let dir = tempfile::tempdir().unwrap();
    let mut first = history(dir.path(), &account(URL));
    let mut second = history(dir.path(), &account(URL));
    let a = write(&mut first, ID, b"incomplete");
    assert!(matches!(
        second.start_original(ID),
        Err(OriginalError::Busy)
    ));
    assert!(second.open_original(ID).unwrap().is_none());
    second
        .write(|tx| tx.query_row("SELECT 1", [], |_| Ok(())))
        .unwrap();
    // A different ID proceeds even on a case-insensitive filesystem.
    let other = ID.to_ascii_lowercase();
    let b = write(&mut second, &other, b"");
    assert_eq!(
        second
            .publish_original(b, || Ok(()))
            .unwrap()
            .metadata()
            .unwrap()
            .len(),
        0
    );
    let stale_lock = a.lock.clone();
    let stale_partial = a.partial.clone();
    drop(a);
    assert!(!stale_lock.exists() && !stale_partial.exists());
    // A terminated process left files behind but no advisory lock.
    fs::write(stale_lock, []).unwrap();
    fs::write(stale_partial, b"abandoned partial bytes").unwrap();
    let retried = write(&mut second, ID, b"complete");
    let mut original = second.publish_original(retried, || Ok(())).unwrap();
    let mut text = String::new();
    original.read_to_string(&mut text).unwrap();
    assert_eq!(text, "complete");
    assert!(matches!(
        first.start_original(ID).unwrap(),
        OriginalStart::Cached(_)
    ));
    fs::remove_file(first.originals.ready(ID)).unwrap();
    assert!(!first.has_cached_original(ID).unwrap());
    assert!(first.open_original(ID).unwrap().is_none());
    assert!(first.has_cached_original(&other).unwrap());
    assert!(first.open_original(&other).unwrap().is_some());
}

#[test]
fn rotation_preserves_ready_bytes_but_old_publication_and_old_cleanup_cannot_reach_a_new_login() {
    let dir = tempfile::tempdir().unwrap();
    let user = account(URL);
    let mut old = history(dir.path(), &user);
    let other = ID.to_ascii_lowercase();
    let completed = write(&mut old, &other, b"retained");
    let mut borrowed = old.publish_original(completed, || Ok(())).unwrap();
    let pending = write(&mut old, ID, b"old bytes");
    super::super::HistoryDatabase::retire_existing(dir.path(), &user, true).unwrap();
    old.originals.retire().unwrap();
    let mut current = history(dir.path(), &user);
    assert!(current.has_cached_original(&other).unwrap());
    assert!(matches!(
        old.has_cached_original(&other),
        Err(HistoryError::StaleOwner)
    ));
    assert!(current.open_original(&other).unwrap().is_some());
    let new = write(&mut current, ID, b"new");
    assert!(matches!(
        old.publish_original(pending, || Ok(())),
        Err(OriginalError::History(HistoryError::StaleOwner))
    ));
    assert!(matches!(
        current.start_original(ID),
        Err(OriginalError::Busy)
    ));
    current.publish_original(new, || Ok(())).unwrap();
    let mut sibling = history(dir.path(), &account("https://example.test/one"));
    assert!(sibling.open_original(ID).unwrap().is_none());
    let independent = write(&mut sibling, ID, b"independent");
    sibling.publish_original(independent, || Ok(())).unwrap();
    super::super::HistoryDatabase::purge_account(dir.path(), &user).unwrap();
    current.originals.purge().unwrap();
    assert!(sibling.has_cached_original(ID).unwrap());
    assert!(
        !history(dir.path(), &user)
            .has_cached_original(&other)
            .unwrap()
    );
    assert!(sibling.open_original(ID).unwrap().is_some());
    assert!(matches!(
        current.open_original(ID),
        Err(OriginalError::History(HistoryError::StaleOwner))
    ));
    assert!(
        history(dir.path(), &user)
            .open_original(ID)
            .unwrap()
            .is_none()
    );
    let mut text = String::new();
    borrowed.read_to_string(&mut text).unwrap();
    assert_eq!(text, "retained");
}

#[test]
fn eviction_during_transfer_cannot_replace_a_live_writer_and_failed_storage_leaves_no_ready_file() {
    let dir = tempfile::tempdir().unwrap();
    let mut history = history(dir.path(), &account(URL));
    let a = write(&mut history, ID, b"data");
    remove_directory(&history.originals.cache).unwrap();
    assert!(matches!(
        history.start_original(ID),
        Err(OriginalError::Busy)
    ));
    assert!(matches!(
        history.publish_original(a, || Ok(())),
        Err(OriginalError::Storage(_))
    ));
    let b = write(&mut history, ID, b"cancel before publish");
    assert!(matches!(
        history.publish_original(b, || Err::<(), _>(OriginalError::Cancelled)),
        Err(OriginalError::Cancelled)
    ));
    assert!(history.open_original(ID).unwrap().is_none());
    // A filesystem error can interrupt cleanup. A subsequent purge after fixing the error succeeds.
    let paths = &history.originals;
    remove_directory(&paths.locks).unwrap();
    fs::write(&paths.locks, "not a directory").unwrap();
    assert!(paths.purge().is_err());
    fs::remove_file(&paths.locks).unwrap();
    paths.purge().unwrap();
}

#[cfg(unix)]
#[test]
fn waiting_writer_cannot_use_a_lock_unlinked_by_the_previous_writer() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("reservation");
    let owner = private_file().create_new(true).open(&path).unwrap();
    reserve_named(&owner, &path).unwrap();
    let waiting = private_file().open(&path).unwrap();

    // The second writer opened the old inode just before the first writer's cleanup.
    fs::remove_file(&path).unwrap();
    drop(owner);
    let replacement = private_file().create_new(true).open(&path).unwrap();

    assert!(matches!(
        reserve_named(&waiting, &path),
        Err(OriginalError::Busy)
    ));
    reserve_named(&replacement, &path).unwrap();
}

#[cfg(unix)]
mod processes {
    use super::*;
    use std::io::{BufRead, BufReader};
    use std::process::{Command, Stdio};

    const CHILD_ROOT: &str = "UMMKA_TEST_ORIGINAL_WRITER_ROOT";

    #[test]
    fn a_live_peer_reserves_the_original_until_its_process_exits() {
        let dir = tempfile::tempdir().unwrap();
        let mut parent = history(dir.path(), &account(URL));
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "history::originals::tests::processes::hold_writer_in_child",
                "--nocapture",
            ])
            .env(CHILD_ROOT, dir.path())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let output = BufReader::new(child.stdout.take().unwrap());
        assert!(
            output
                .lines()
                .any(|line| line.unwrap() == "original reservation acquired")
        );
        assert!(matches!(
            parent.start_original(ID),
            Err(OriginalError::Busy)
        ));
        assert!(parent.open_original(ID).unwrap().is_none());
        parent
            .write(|tx| tx.query_row("SELECT 1", [], |_| Ok(())))
            .unwrap();

        child.kill().unwrap();
        assert!(!child.wait().unwrap().success());
        let retried = write(&mut parent, ID, b"finished");
        let mut ready = parent.publish_original(retried, || Ok(())).unwrap();
        let mut text = String::new();
        ready.read_to_string(&mut text).unwrap();
        assert_eq!(text, "finished");
    }

    #[test]
    fn hold_writer_in_child() {
        let Some(root) = std::env::var_os(CHILD_ROOT) else {
            return;
        };
        let mut child = history(Path::new(&root), &account(URL));
        let _attempt = write(&mut child, ID, b"partial");
        println!("original reservation acquired");
        io::stdout().flush().unwrap();
        let _ = io::stdin().read(&mut [0u8]);
    }
}

#[test]
fn a_directory_in_the_ready_slot_is_a_storage_error() {
    let dir = tempfile::tempdir().unwrap();
    let mut user = history(dir.path(), &account(URL));
    directory(&user.originals.ready(ID)).unwrap();
    assert!(matches!(
        user.has_cached_original(ID),
        Err(HistoryError::Storage)
    ));
}

#[cfg(target_os = "macos")]
#[test]
fn a_staged_export_checks_its_generation_and_the_same_ready_file_before_publication() {
    let dir = tempfile::tempdir().unwrap();
    let user = account(URL);
    let mut first = history(dir.path(), &user);
    let mut second = history(dir.path(), &user);
    let mut sibling = history(dir.path(), &account("https://sibling.test"));
    let one = write(&mut first, ID, b"first");
    let held = first.publish_original(one, || Ok(())).unwrap();
    let other = write(&mut sibling, ID, b"sibling");
    let theirs = sibling.publish_original(other, || Ok(())).unwrap();
    let output = dir.path().join("user-selected-file");
    std::fs::write(&output, b"old destination").unwrap();
    let publish = || std::fs::write(&output, b"new destination").unwrap();
    assert!(
        sibling
            .if_current_original(ID, &held, publish)
            .unwrap()
            .is_none()
    );
    assert!(
        second
            .if_current_original(ID, &theirs, publish)
            .unwrap()
            .is_none()
    );
    fs::remove_file(second.originals.ready(ID)).unwrap();
    assert!(
        first
            .if_current_original(ID, &held, publish)
            .unwrap()
            .is_none()
    );
    let replacement = write(&mut second, ID, b"first");
    let fresh = second.publish_original(replacement, || Ok(())).unwrap();
    assert!(
        first
            .if_current_original(ID, &held, publish)
            .unwrap()
            .is_none()
    );
    super::super::HistoryDatabase::retire_existing(dir.path(), &user, true).unwrap();
    assert!(matches!(
        second.if_current_original(ID, &fresh, publish),
        Err(HistoryError::StaleOwner)
    ));
    assert_eq!(std::fs::read(&output).unwrap(), b"old destination");
    let mut next = history(dir.path(), &user);
    let reopened = next.open_original(ID).unwrap().unwrap();
    assert!(
        next.if_current_original(ID, &reopened, publish)
            .unwrap()
            .is_some()
    );
    assert_eq!(std::fs::read(&output).unwrap(), b"new destination");
}

#[test]
fn replacing_a_files_renditions_leaves_other_files_available() {
    let dir = tempfile::tempdir().unwrap();
    let mut store = history(dir.path(), &account(URL));
    let variants = ["thumbnail:photo".to_owned(), "preview:photo".to_owned()];
    for key in ["thumbnail:photo", "preview:photo", "thumbnail:cover"] {
        let attempt = write(&mut store, key, b"initial");
        store.publish_original(attempt, || Ok(())).unwrap();
    }
    store.withdraw_representations(&variants).unwrap();
    for key in &variants {
        assert!(store.open_original(key).unwrap().is_none());
    }
    let refreshed = write(&mut store, &variants[1], b"new preview");
    store.publish_original(refreshed, || Ok(())).unwrap();
    for (key, expected) in [
        ("preview:photo", "new preview"),
        ("thumbnail:cover", "initial"),
    ] {
        let mut contents = String::new();
        store
            .open_original(key)
            .unwrap()
            .unwrap()
            .read_to_string(&mut contents)
            .unwrap();
        assert_eq!(contents, expected);
    }
}
