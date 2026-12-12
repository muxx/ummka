use super::*;
use crate::{
    history::{DirectoryTeam, HistoryDatabase, SidebarData, schema::MIGRATIONS},
    sessions::Account,
};
use serde_json::json;
use std::path::Path;
use tempfile::tempdir;

const URL: &str = "https://visibility.example.test/mm";
const ME: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaa";
const PEER: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbb";
const TEAM: &str = "cccccccccccccccccccccccccc";
const DIRECT: &str = "dddddddddddddddddddddddddd";
const GROUP: &str = "gggggggggggggggggggggggggg";

fn account() -> Account {
    Account::new(URL, ME).unwrap()
}
fn open(path: &Path) -> AccountHistory {
    AccountHistory::open(path, &account()).unwrap()
}
fn team() -> DirectoryTeam {
    DirectoryTeam {
        id: TEAM.into(),
        name: "north".into(),
        display_name: "North".into(),
        preference_rank: None,
        roles: None,
        group_constrained: None,
        last_team_icon_update: None,
    }
}
fn preferences(
    group: Option<bool>,
    direct: Option<bool>,
    opened_at: u64,
    limit: u64,
) -> SidebarPreferences {
    let precise = |key, value: Option<bool>| {
        value.map_or(BTreeMap::new(), |value| BTreeMap::from([(key, value)]))
    };
    serde_json::from_value(json!({
        "limit":limit,
        "directShown":precise(PEER,direct.filter(|value| *value)),
        "groupShown":precise(GROUP,group.filter(|value| *value)),
        "viewTimes":{(GROUP):opened_at},
        "preciseVisibility":{"directShown":precise(PEER,direct),"groupShown":precise(GROUP,group)},
    }))
    .unwrap()
}
fn seed(db: &mut AccountHistory, preferences: Option<&SidebarPreferences>) {
    let load = db.begin_team_directory_load().unwrap();
    assert!(
        db.store_team_directory(load, &[team()], preferences)
            .unwrap()
    );
    let record = |id, kind, name| json!({"id":id,"kind":kind,"name":name,"displayName":"","header":"","purpose":"","deleteAt":0,"muted":false});
    let snapshot: SidebarData = serde_json::from_value(json!({"channels":[record(GROUP,"G","group".into()),record(DIRECT,"D",format!("{ME}__{PEER}"))],"categories":[]})).unwrap();
    let load = db.begin_sidebar_load(TEAM).unwrap().unwrap();
    assert!(db.store_sidebar(load, &snapshot).unwrap());
}
fn version(db: &mut AccountHistory, id: &str) -> VisibilityVersion {
    db.read_visibility_version(TEAM, id).unwrap().unwrap()
}
fn store(
    db: &mut AccountHistory,
    id: &str,
    version: &VisibilityVersion,
    shown: bool,
    opened_at: Option<i64>,
) -> Result<bool, HistoryError> {
    db.store_visibility(
        TEAM,
        id,
        &version.version,
        &VisibilityObservation {
            shown,
            opened_at,
            standalone_read: false,
            resolve_uncertainty: None,
        },
    )
}

#[test]
fn partial_visibility_is_durable_and_does_not_make_workspace_policy_known() {
    let root = tempdir().unwrap();
    let mut first = open(root.path());
    seed(&mut first, None);
    let group = version(&mut first, GROUP);
    let direct = version(&mut first, DIRECT);
    assert_eq!(group.shown, None);
    assert!(store(&mut first, GROUP, &group, true, Some(400)).unwrap());
    assert!(store(&mut first, DIRECT, &direct, true, Some(450)).unwrap());
    let direct = version(&mut first, DIRECT);
    assert!(store(&mut first, DIRECT, &direct, false, None).unwrap());
    drop(first);
    let mut second = open(root.path());
    let snapshot = second.read_workspace_settings().unwrap();
    assert_eq!(snapshot.preferences, None);
    assert_eq!(snapshot.server, None);
    assert!(!snapshot.conversation_visibility.direct_shown[PEER]);
    assert!(snapshot.conversation_visibility.group_shown[GROUP]);
    assert_eq!(snapshot.conversation_visibility.view_times[DIRECT], 450);
    assert_eq!(version(&mut second, DIRECT).shown, Some(false));
}

#[test]
fn stale_directory_keeps_only_newer_keys_and_open_time_and_fresh_read_may_change_them() {
    let root = tempdir().unwrap();
    let mut a = open(root.path());
    let mut b = open(root.path());
    seed(&mut a, Some(&preferences(Some(true), Some(false), 78, 25)));
    let stale = a.begin_team_directory_load().unwrap();
    let group = version(&mut b, GROUP);
    assert!(store(&mut b, GROUP, &group, true, Some(101)).unwrap());
    let group = version(&mut b, GROUP);
    assert!(store(&mut b, GROUP, &group, false, None).unwrap());
    assert!(
        a.store_team_directory(
            stale,
            &[team()],
            Some(&preferences(Some(true), Some(true), 78, 31))
        )
        .unwrap()
    );
    let saved = a.read_workspace_settings().unwrap();
    assert!(!saved.conversation_visibility.group_shown[GROUP]);
    assert!(saved.conversation_visibility.direct_shown[PEER]);
    assert_eq!(saved.conversation_visibility.view_times[GROUP], 101);
    let legacy = serde_json::to_value(saved.preferences.unwrap()).unwrap();
    assert_eq!(legacy["limit"], 31);
    assert_eq!(legacy["groupShown"], json!({}));
    let fresh = a.begin_team_directory_load().unwrap();
    assert!(
        a.store_team_directory(
            fresh,
            &[team()],
            Some(&preferences(Some(true), None, 350, 29))
        )
        .unwrap()
    );
    let next = b.read_workspace_settings().unwrap().conversation_visibility;
    assert!(next.group_shown[GROUP]);
    assert!(!next.direct_shown.contains_key(PEER));
    assert_eq!(next.view_times[GROUP], 350);
}

#[test]
fn a_fresh_signed_list_protects_even_an_unchanged_value_from_an_older_exact_read() {
    let root = tempdir().unwrap();
    let mut a = open(root.path());
    let mut b = open(root.path());
    let saved = preferences(Some(false), None, 10, 25);
    seed(&mut a, Some(&saved));
    // The exact GET observed true before the remote setting returned to false.
    let delayed_get = version(&mut a, GROUP);
    let fresh = b.begin_team_directory_load().unwrap();
    assert!(
        b.store_team_directory(fresh, &[team()], Some(&saved))
            .unwrap()
    );
    assert!(!store(&mut a, GROUP, &delayed_get, true, None).unwrap());
    assert_eq!(version(&mut a, GROUP).shown, Some(false));
}

#[test]
fn cas_rejects_duplicate_receipt_and_delayed_read_without_touching_an_independent_key() {
    let root = tempdir().unwrap();
    let mut a = open(root.path());
    let mut b = open(root.path());
    seed(&mut a, Some(&preferences(Some(false), Some(true), 10, 25)));
    let a_group = version(&mut a, GROUP);
    let b_group = version(&mut b, GROUP);
    let direct = version(&mut b, DIRECT);
    assert!(store(&mut a, GROUP, &a_group, true, Some(20)).unwrap());
    assert!(!store(&mut b, GROUP, &b_group, false, None).unwrap());
    assert!(!store(&mut a, GROUP, &a_group, true, Some(21)).unwrap());
    assert!(store(&mut b, DIRECT, &direct, false, None).unwrap());
    let already_read = version(&mut b, GROUP);
    let current = version(&mut a, GROUP);
    assert!(store(&mut a, GROUP, &current, false, None).unwrap());
    assert!(!store(&mut b, GROUP, &already_read, true, None).unwrap());
    assert_eq!(version(&mut b, GROUP).shown, Some(false));
    assert_eq!(version(&mut b, DIRECT).shown, Some(false));
    assert_eq!(
        b.read_workspace_settings()
            .unwrap()
            .conversation_visibility
            .view_times[GROUP],
        20
    );
}

#[test]
fn matching_standalone_reads_confirm_without_changing_a_newer_fact() {
    let root = tempdir().unwrap();
    let mut a = open(root.path());
    let mut b = open(root.path());
    seed(&mut a, Some(&preferences(Some(true), Some(true), 10, 25)));
    for channel in [DIRECT, GROUP] {
        let initial = version(&mut a, channel);
        assert!(store(&mut a, channel, &initial, true, Some(200)).unwrap());
        let Some(VisibilityWrite::Reserved { file, marker, .. }) =
            a.prepare_visibility_write(TEAM, channel, false).unwrap()
        else {
            panic!("the write must reserve the conversation");
        };
        for shown in [false, true] {
            let first = version(&mut a, channel);
            let second = version(&mut b, channel);
            assert_eq!(first.version, second.version);
            let read = VisibilityObservation {
                shown,
                opened_at: None,
                standalone_read: true,
                resolve_uncertainty: None,
            };
            assert!(
                a.store_visibility(TEAM, channel, &first.version, &read)
                    .unwrap()
            );
            let published = version(&mut a, channel);
            assert_ne!(published.version, first.version);
            assert!(
                b.store_visibility(TEAM, channel, &second.version, &read)
                    .unwrap()
            );
            assert!(
                !b.store_visibility(
                    TEAM,
                    channel,
                    &second.version,
                    &VisibilityObservation {
                        shown: !shown,
                        ..read
                    }
                )
                .unwrap()
            );
            let receipt = VisibilityObservation {
                shown,
                opened_at: shown.then_some(300),
                standalone_read: false,
                resolve_uncertainty: Some(marker.clone()),
            };
            assert!(
                !a.store_visibility(TEAM, channel, &first.version, &receipt)
                    .unwrap()
            );
            let saved = version(&mut b, channel);
            assert_eq!(saved.version, published.version);
            assert_eq!(saved.shown, Some(shown));
            assert_eq!(saved.uncertain.as_deref(), Some(marker.as_str()));
            assert_eq!(
                b.read_workspace_settings()
                    .unwrap()
                    .conversation_visibility
                    .view_times[channel],
                200
            );
        }
        drop(file);
    }
}

#[test]
fn an_older_reopen_receipt_does_not_replace_a_later_open_time() {
    let root = tempdir().unwrap();
    let mut db = open(root.path());
    seed(&mut db, Some(&preferences(Some(false), None, 20, 25)));
    let closed = version(&mut db, GROUP);
    assert!(store(&mut db, GROUP, &closed, true, Some(500)).unwrap());
    let reopened = version(&mut db, GROUP);
    assert!(store(&mut db, GROUP, &reopened, true, Some(300)).unwrap());
    let settings = db.read_workspace_settings().unwrap();
    assert_eq!(settings.conversation_visibility.view_times[GROUP], 500);
    assert_eq!(settings.preferences.unwrap().view_times[GROUP], 500);
}

#[test]
fn a_newly_closed_conversation_keeps_its_acknowledged_open_time() {
    let root = tempdir().unwrap();
    let mut db = open(root.path());
    seed(
        &mut db,
        Some(&preferences(Some(false), Some(false), 20, 25)),
    );
    for channel in [DIRECT, GROUP] {
        let Some(VisibilityWrite::Reserved { file, marker, .. }) =
            db.prepare_visibility_write(TEAM, channel, true).unwrap()
        else {
            panic!("a hidden conversation must reserve its key");
        };
        let read = version(&mut db, channel);
        assert!(store(&mut db, channel, &read, false, None).unwrap());
        let after_read = version(&mut db, channel);
        assert_eq!(after_read.uncertain.as_deref(), Some(marker.as_str()));
        // A different device hid the conversation after the server accepted the open.
        let mut observation = VisibilityObservation {
            shown: false,
            opened_at: Some(500),
            standalone_read: false,
            resolve_uncertainty: Some(String::new()),
        };
        assert!(
            !db.store_visibility(TEAM, channel, &after_read.version, &observation)
                .unwrap()
        );
        observation.resolve_uncertainty = Some(marker);
        assert!(
            db.store_visibility(TEAM, channel, &after_read.version, &observation)
                .unwrap()
        );
        assert_eq!(version(&mut db, channel).shown, Some(false));
        assert_eq!(version(&mut db, channel).uncertain, None);
        drop(file);

        let closed = version(&mut db, channel);
        assert!(matches!(
            store(&mut db, channel, &closed, false, Some(800)),
            Err(HistoryError::InvalidDirectory)
        ));
        assert_eq!(version(&mut db, channel).version, closed.version);

        let Some(VisibilityWrite::Reserved { file, marker, .. }) =
            db.prepare_visibility_write(TEAM, channel, true).unwrap()
        else {
            panic!("a hidden conversation must reserve its key again");
        };
        assert!(
            db.store_visibility(
                TEAM,
                channel,
                &closed.version,
                &VisibilityObservation {
                    shown: false,
                    opened_at: Some(300),
                    standalone_read: false,
                    resolve_uncertainty: Some(marker),
                },
            )
            .unwrap()
        );
        drop(file);
    }
    drop(db);
    let mut reopened = open(root.path());
    let saved = reopened.read_workspace_settings().unwrap();
    assert!(!saved.conversation_visibility.direct_shown[PEER]);
    assert!(!saved.conversation_visibility.group_shown[GROUP]);
    let preferences = saved.preferences.unwrap();
    assert_eq!(preferences.view_times[DIRECT], 500);
    assert_eq!(preferences.view_times[GROUP], 500);
}

#[test]
fn failure_rolls_back_ack_and_old_owner_cannot_apply_receipt_after_reauthentication() {
    let root = tempdir().unwrap();
    let mut first = open(root.path());
    seed(&mut first, None);
    let before = version(&mut first, GROUP);
    first.write(|tx| tx.execute_batch("CREATE TEMP TRIGGER block_visibility BEFORE INSERT ON conversation_visibility BEGIN SELECT RAISE(ABORT,'fixture'); END")).unwrap();
    assert_eq!(
        store(&mut first, GROUP, &before, true, Some(2)),
        Err(HistoryError::Storage)
    );
    assert_eq!(version(&mut first, GROUP).version, before.version);
    HistoryDatabase::open(root.path(), URL)
        .unwrap()
        .new_login(&account())
        .unwrap();
    assert_eq!(
        store(&mut first, GROUP, &before, false, None),
        Err(HistoryError::StaleOwner)
    );
    let mut newer = open(root.path());
    assert_eq!(version(&mut newer, GROUP).shown, None);
    assert!(store(&mut newer, GROUP, &before, false, None).unwrap());
    assert_eq!(version(&mut newer, GROUP).shown, Some(false));
}

#[test]
fn migration_preserves_legacy_visible_map_and_older_readers_leave_new_facts_intact() {
    let root = tempdir().unwrap();
    let prior = &MIGRATIONS[..37];
    let mut old = HistoryDatabase::open_with(root.path(), URL, prior).unwrap();
    let owner = old.restore(&account()).unwrap();
    old.write(&owner, |tx| {
        preferences(Some(true), Some(false), 7, 8).publish(tx)
    })
    .unwrap();
    let mut next = open(root.path());
    let restored = next.read_workspace_settings().unwrap();
    assert!(restored.preferences.unwrap().group_shown[GROUP]);
    assert!(
        !restored
            .conversation_visibility
            .group_shown
            .contains_key(GROUP)
    );
    seed(&mut next, None);
    let before = version(&mut next, GROUP);
    assert!(store(&mut next, GROUP, &before, false, None).unwrap());
    assert_eq!(
        HistoryDatabase::open_with(root.path(), URL, prior).err(),
        Some(HistoryError::UnsupportedSchema)
    );
    assert_eq!(version(&mut open(root.path()), GROUP).shown, Some(false));
}

#[test]
fn unfinished_put_survives_restart_without_replacing_the_last_known_view_or_allowing_a_fast_reopen()
{
    let root = tempdir().unwrap();
    let mut first = open(root.path());
    seed(&mut first, Some(&preferences(Some(true), None, 90, 25)));
    let Some(VisibilityWrite::Reserved {
        file,
        marker: former,
        ..
    }) = first.prepare_visibility_write(TEAM, GROUP, false).unwrap()
    else {
        panic!("the close must reserve the key");
    };
    // Process exit releases the OS reservation, but does not write an ACK.
    drop(file);
    drop(first);
    let mut reopened = open(root.path());
    assert!(
        reopened
            .read_workspace_settings()
            .unwrap()
            .conversation_visibility
            .group_shown[GROUP]
    );
    let Some(VisibilityWrite::Reserved {
        file,
        marker,
        needs_verification: true,
        ..
    }) = reopened
        .prepare_visibility_write(TEAM, GROUP, true)
        .unwrap()
    else {
        panic!("the explicit reopen must reconcile the unfinished close");
    };
    assert_ne!(former, marker);
    let read = version(&mut reopened, GROUP);
    assert!(
        reopened
            .store_visibility(
                TEAM,
                GROUP,
                &read.version,
                &VisibilityObservation {
                    shown: true,
                    opened_at: None,
                    standalone_read: false,
                    resolve_uncertainty: Some(marker),
                }
            )
            .unwrap()
    );
    drop(file);
    assert!(matches!(
        reopened.prepare_visibility_write(TEAM, GROUP, true),
        Ok(Some(VisibilityWrite::AlreadyShown))
    ));
}

#[test]
fn busy_reservations_leave_the_marker_intact_and_allow_other_keys_and_standalone_reads() {
    let root = tempdir().unwrap();
    let mut old = open(root.path());
    let mut new = open(root.path());
    seed(&mut old, Some(&preferences(Some(true), None, 90, 25)));
    let Some(VisibilityWrite::Reserved { file, marker, .. }) =
        old.prepare_visibility_write(TEAM, GROUP, false).unwrap()
    else {
        panic!("the close must reserve the key");
    };
    assert!(matches!(
        new.prepare_visibility_write(TEAM, GROUP, true),
        Ok(Some(VisibilityWrite::Busy))
    ));
    assert!(matches!(
        new.prepare_visibility_write(TEAM, DIRECT, true),
        Ok(Some(VisibilityWrite::Reserved { .. }))
    ));
    let fresh = new.begin_team_directory_load().unwrap();
    assert!(
        new.store_team_directory(
            fresh,
            &[team()],
            Some(&preferences(Some(true), Some(false), 90, 25))
        )
        .unwrap()
    );
    let read = version(&mut new, GROUP);
    assert!(store(&mut new, GROUP, &read, true, None).unwrap());
    assert_eq!(version(&mut new, GROUP).uncertain, Some(marker));
    // Keep a duplicate alive as a newly started child can until it executes its program.
    let duplicate = file.0.try_clone().unwrap();
    drop(file);
    assert!(matches!(
        new.prepare_visibility_write(TEAM, GROUP, true),
        Ok(Some(VisibilityWrite::Reserved {
            needs_verification: true,
            ..
        }))
    ));
    drop(duplicate);
}

#[test]
fn reads_versions_through_the_migrated_index_and_primary_key() {
    use rusqlite::StatementStatus;
    let root = tempdir().unwrap();
    let mut db = open(root.path());
    db.write(|tx| {
        tx.execute_batch("WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<50000)
            INSERT INTO conversation_visibility(kind,name,version,shown) SELECT 'group', printf('%026d',i),i,i%2 FROM n")?;
        Ok(())
    }).unwrap();
    db.read(|tx| {
        let plan: String =
            tx.query_row(&format!("EXPLAIN QUERY PLAN {EPOCH}"), [], |row| row.get(3))?;
        assert!(plan.contains("conversation_visibility_versions"), "{plan}");
        let mut latest = tx.prepare(EPOCH)?;
        assert_eq!(latest.query_row([], |row| row.get::<_, i64>(0))?, 50000);
        assert!(latest.get_status(StatementStatus::VmStep) < 30);
        let plan: String = tx.query_row(
            &format!("EXPLAIN QUERY PLAN {FACT}"),
            ["group", GROUP],
            |row| row.get(3),
        )?;
        assert!(
            plan.contains("SEARCH conversation_visibility USING PRIMARY KEY"),
            "{plan}"
        );
        Ok(())
    })
    .unwrap();
}

#[test]
fn a_legacy_shown_bit_without_a_precise_fact_cannot_short_circuit_an_explicit_reopen() {
    let root = tempdir().unwrap();
    let mut db = open(root.path());
    // A pre-v38 snapshot treated any value other than the exact string false as shown.
    let legacy: SidebarPreferences = serde_json::from_value(json!({
        "directShown": {(PEER): true}, "groupShown": {}, "viewTimes": {},
        "preciseVisibility": {"directShown": {}, "groupShown": {}}
    }))
    .unwrap();
    seed(&mut db, Some(&legacy));
    let snapshot = db.read_workspace_settings().unwrap();
    assert!(
        !snapshot
            .conversation_visibility
            .direct_shown
            .contains_key(PEER)
    );
    assert!(matches!(
        db.prepare_visibility_write(TEAM, DIRECT, true),
        Ok(Some(VisibilityWrite::Reserved { .. }))
    ));
}
