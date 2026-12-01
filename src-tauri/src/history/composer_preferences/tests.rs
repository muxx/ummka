use super::*;
use crate::{
    history::{
        HistoryDatabase, SidebarPreferences,
        schema::{MIGRATIONS, Migration},
    },
    sessions::Account,
};
use serde_json::{Value, json};
use std::path::Path;
use tempfile::tempdir;

const INSTALLATION: &str = "https://chat.example.test/mm";
const USER: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaa";
const PEER: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbb";

fn account() -> Account {
    Account::new(INSTALLATION, USER).unwrap()
}

fn open(path: &Path) -> AccountHistory {
    AccountHistory::open(path, &account()).unwrap()
}

fn observed(hide: [bool; 3], tone: Value) -> SidebarPreferences {
    serde_json::from_value(json!({
        "directShown": {}, "groupShown": {}, "viewTimes": {},
        "composerPreferences": {
            "formattingBarHidden": {"post": hide[0], "comment": hide[1], "edit": hide[2]},
            "emojiTone": tone,
        },
    }))
    .unwrap()
}

fn saved(view: &mut AccountHistory) -> Value {
    serde_json::to_value(view.read_composer_preferences().unwrap()).unwrap()
}

fn hidden(value: [Option<bool>; 3]) -> Value {
    json!({"post": value[0], "comment": value[1], "edit": value[2]})
}

fn set_hidden(context: FormattingContext, hidden: bool) -> ComposerPreferenceChange {
    ComposerPreferenceChange::FormattingBar { context, hidden }
}

fn set_tone(tone: EmojiTone) -> ComposerPreferenceChange {
    ComposerPreferenceChange::EmojiTone { tone }
}

#[test]
fn a_late_catalog_merges_only_keys_without_an_intervening_ack() {
    let dir = tempdir().unwrap();
    let mut reading = open(dir.path());
    let mut writing = open(dir.path());
    assert_eq!(
        saved(&mut reading),
        json!({"formattingBarHidden": hidden([None; 3])})
    );

    let first = reading.begin_team_directory_load().unwrap();
    writing
        .store_composer_preference(set_hidden(FormattingContext::Edit, false))
        .unwrap();
    writing
        .store_composer_preference(set_tone(EmojiTone::MediumDark))
        .unwrap();
    assert_eq!(
        saved(&mut reading),
        json!({"formattingBarHidden": hidden([None, None, Some(false)]), "emojiTone": "1F3FE"})
    );
    assert!(
        reading
            .store_team_directory(
                first,
                &[],
                Some(&observed([true, false, true], json!("1F3FB")))
            )
            .unwrap()
    );
    assert_eq!(
        saved(&mut reading),
        json!({"formattingBarHidden": hidden([Some(true), Some(false), Some(false)]), "emojiTone": "1F3FE"})
    );

    let superseded = reading.begin_team_directory_load().unwrap();
    let later = writing.begin_team_directory_load().unwrap();
    assert!(
        writing
            .store_team_directory(
                later,
                &[],
                Some(&observed([false, true, true], Value::Null))
            )
            .unwrap()
    );
    assert!(
        !reading
            .store_team_directory(superseded, &[], Some(&observed([true; 3], json!("1F3FF"))))
            .unwrap()
    );
    assert_eq!(
        saved(&mut reading),
        json!({"formattingBarHidden": hidden([Some(false), Some(true), Some(true)]), "emojiTone": null})
    );
    assert!(
        reading
            .read_workspace_settings()
            .unwrap()
            .preferences
            .is_some()
    );
    let workspace = serde_json::to_value(reading.read_workspace_settings().unwrap()).unwrap();
    assert!(
        workspace["preferences"]
            .get("composerPreferences")
            .is_none()
    );

    writing
        .store_composer_preference(set_tone(EmojiTone::Default))
        .unwrap();
    drop(reading);
    drop(writing);
    assert_eq!(
        saved(&mut open(dir.path())),
        json!({"formattingBarHidden": hidden([Some(false), Some(true), Some(true)]), "emojiTone": "default"})
    );
}

#[test]
fn storage_refusal_keeps_the_value_and_logout_purges_only_its_owner() {
    let dir = tempdir().unwrap();
    let mut retired = open(dir.path());
    let other_installation = Account::new("https://chat.example.test/other", USER).unwrap();
    let mut other = AccountHistory::open(dir.path(), &other_installation).unwrap();
    other
        .store_composer_preference(set_tone(EmojiTone::Dark))
        .unwrap();
    let earlier = retired.begin_team_directory_load().unwrap();
    retired
        .store_composer_preference(set_tone(EmojiTone::Light))
        .unwrap();
    retired.write(|tx| tx.execute_batch("CREATE TEMP TRIGGER refuse_preference BEFORE UPDATE ON composer_preference BEGIN SELECT RAISE(ABORT, 'fixture'); END")).unwrap();
    assert_eq!(
        retired.store_composer_preference(set_tone(EmojiTone::Medium)),
        Err(HistoryError::Storage)
    );
    assert_eq!(saved(&mut retired)["emojiTone"], "1F3FB");

    HistoryDatabase::purge_account(dir.path(), &account()).unwrap();
    let database = HistoryDatabase::open_with(dir.path(), INSTALLATION, MIGRATIONS).unwrap();
    let count: (i64, i64) = database.connection.query_row("SELECT (SELECT count(*) FROM composer_preference), (SELECT count(*) FROM history_owner)", [], |row| Ok((row.get(0)?, row.get(1)?))).unwrap();
    assert_eq!(count, (0, 0));
    drop(database);
    let peer = Account::new(INSTALLATION, PEER).unwrap();
    let mut active = AccountHistory::open(dir.path(), &peer).unwrap();
    assert_eq!(
        saved(&mut active),
        json!({"formattingBarHidden": hidden([None; 3])})
    );
    assert_eq!(
        retired.read_composer_preferences(),
        Err(HistoryError::StaleOwner)
    );
    assert_eq!(
        retired.store_composer_preference(set_tone(EmojiTone::Medium)),
        Err(HistoryError::StaleOwner)
    );
    assert_eq!(
        retired.store_team_directory(earlier, &[], Some(&observed([true; 3], json!("1F3FD")))),
        Err(HistoryError::StaleOwner)
    );
    assert_eq!(saved(&mut other)["emojiTone"], "1F3FF");
}

#[test]
fn admission_is_exclusive_for_one_account_key_and_allows_signed_catalog_reads() {
    let dir = tempdir().unwrap();
    let mut first = open(dir.path());
    let mut second = open(dir.path());
    let hide = set_hidden(FormattingContext::Comment, true);
    let show = set_hidden(FormattingContext::Comment, false);
    let reserved = first.reserve_composer_preference(hide).unwrap().unwrap();
    assert!(second.reserve_composer_preference(show).unwrap().is_none());
    let tone = second
        .reserve_composer_preference(set_tone(EmojiTone::Dark))
        .unwrap()
        .unwrap();
    let edit = second
        .reserve_composer_preference(set_hidden(FormattingContext::Edit, false))
        .unwrap()
        .unwrap();
    let other_installation = Account::new("https://other.example.test/mm", USER).unwrap();
    let mut other = AccountHistory::open(dir.path(), &other_installation).unwrap();
    assert!(other.reserve_composer_preference(show).unwrap().is_some());

    let catalog = second.begin_team_directory_load().unwrap();
    assert!(
        second
            .store_team_directory(catalog, &[], Some(&observed([false; 3], json!("default"))))
            .unwrap()
    );
    first.store_composer_preference(hide).unwrap();
    assert!(second.reserve_composer_preference(show).unwrap().is_none());
    drop(reserved);
    let retry = second.reserve_composer_preference(show).unwrap().unwrap();
    second.store_composer_preference(show).unwrap();
    drop(retry);
    assert_eq!(
        saved(&mut open(dir.path()))["formattingBarHidden"]["comment"],
        false
    );

    let former = first.reserve_composer_preference(hide).unwrap().unwrap();
    HistoryDatabase::purge_account(dir.path(), &account()).unwrap();
    let peer_account = Account::new(INSTALLATION, PEER).unwrap();
    let mut peer = AccountHistory::open(dir.path(), &peer_account).unwrap();
    assert!(peer.reserve_composer_preference(show).unwrap().is_some());
    assert!(matches!(
        first.reserve_composer_preference(show),
        Err(HistoryError::StaleOwner)
    ));
    drop((former, edit, tone));
}

#[test]
fn populated_0042_is_held_on_migration_failure_and_older_client_refuses_0043() {
    let dir = tempdir().unwrap();
    let mut previous =
        HistoryDatabase::open_with(dir.path(), INSTALLATION, &MIGRATIONS[..42]).unwrap();
    let owner = previous.restore(&account()).unwrap();
    previous.write(&owner, |tx| {
        tx.execute("INSERT INTO recent_emoji(name) VALUES ('wave')", [])?;
        tx.execute(
            "INSERT INTO workspace_settings(owner, preferences) VALUES (1, ?1)",
            [r#"{"nameFormat":null,"collapsedThreads":null,"separateUnreads":null,"limit":17,"directShown":{},"groupShown":{},"viewTimes":{}}"#],
        )?;
        tx.execute("INSERT INTO team_directory(owner,published) VALUES (1,1)", [])?;
        tx.execute("INSERT INTO joined_team(team_id,name,display_name,selected,last_team_icon_update) VALUES (?1,'team','Team',1,120)", [PEER])?;
        Ok(())
    }).unwrap();
    drop(previous);
    let mut interrupted: Vec<_> = MIGRATIONS[..42]
        .iter()
        .map(|migration| Migration {
            statements: migration.statements,
            objects: migration.objects,
        })
        .collect();
    interrupted.push(Migration {
        statements: &[
            include_str!("../migrations/0043_composer_preference.sql"),
            "CREATE INDEX invalid_composer_index ON absent(value)",
        ],
        objects: MIGRATIONS[42].objects,
    });
    assert_eq!(
        HistoryDatabase::open_with(dir.path(), INSTALLATION, &interrupted).err(),
        Some(HistoryError::Storage)
    );
    let old = HistoryDatabase::open_with(dir.path(), INSTALLATION, &MIGRATIONS[..42]).unwrap();
    assert_eq!(old.version, 42);
    let row: (String, i64) = old.connection.query_row("SELECT name, (SELECT count(*) FROM sqlite_schema WHERE name='composer_preference') FROM recent_emoji", [], |row| Ok((row.get(0)?, row.get(1)?))).unwrap();
    assert_eq!(row, ("wave".into(), 0));
    drop(old);

    let mut current = open(dir.path());
    assert_eq!(current.owner.generation, owner.generation);
    assert_eq!(current.database.version, MIGRATIONS.len() as i64);
    let directory = current.read_team_directory().unwrap().unwrap();
    assert_eq!(directory.selected_team.as_deref(), Some(PEER));
    assert_eq!(directory.teams[0].last_team_icon_update, Some(120));
    assert_eq!(current.read_recent_emoji().unwrap().len(), 1);
    let workspace = serde_json::to_value(current.read_workspace_settings().unwrap()).unwrap();
    assert_eq!(workspace["preferences"]["limit"], 17);
    assert_eq!(
        saved(&mut current),
        json!({"formattingBarHidden": hidden([None; 3])})
    );
    current
        .store_composer_preference(set_tone(EmojiTone::MediumLight))
        .unwrap();
    for (sql, plan) in [
        (READ, "SCAN composer_preference"),
        (NEXT_REVISION, "SEARCH composer_preference"),
    ] {
        let plan_steps = current
            .read(|tx| {
                let mut explain = tx.prepare(&format!("EXPLAIN QUERY PLAN {sql}"))?;
                explain
                    .query_map([], |r| r.get::<_, String>(3))?
                    .collect::<rusqlite::Result<Vec<_>>>()
            })
            .unwrap();
        assert!(
            plan_steps.iter().any(|step| step.starts_with(plan)),
            "{plan_steps:?}"
        );
    }
    drop(current);
    assert_eq!(
        HistoryDatabase::open_with(dir.path(), INSTALLATION, &MIGRATIONS[..42]).err(),
        Some(HistoryError::UnsupportedSchema)
    );
    assert_eq!(saved(&mut open(dir.path()))["emojiTone"], "1F3FC");
}

fn standalone(hide: [bool; 3], tone: Value) -> ObservedComposerPreferences {
    observed(hide, tone).composer_preferences.unwrap()
}

#[test]
fn two_signed_reads_publish_in_issued_order_in_either_response_order() {
    for new_first in [false, true] {
        let dir = tempdir().unwrap();
        let mut first = open(dir.path());
        let mut second = open(dir.path());
        let earlier = first.begin_composer_preferences_read().unwrap();
        let later = second.begin_composer_preferences_read().unwrap();
        assert!(later.revision > earlier.revision);
        assert_eq!(
            saved(&mut first),
            json!({"formattingBarHidden": hidden([None; 3])})
        );
        let old = standalone([false; 3], json!("1F3FB"));
        let new = standalone([true, false, true], json!("1F3FF"));
        let latest = json!({"formattingBarHidden": hidden([Some(true), Some(false), Some(true)]), "emojiTone": "1F3FF"});
        if new_first {
            second.store_composer_preferences_read(later, &new).unwrap();
            let result = first
                .store_composer_preferences_read(earlier, &old)
                .unwrap();
            assert_eq!(serde_json::to_value(result).unwrap(), latest);
        } else {
            first
                .store_composer_preferences_read(earlier, &old)
                .unwrap();
            assert_eq!(saved(&mut second)["emojiTone"], "1F3FB");
            let result = second.store_composer_preferences_read(later, &new).unwrap();
            assert_eq!(serde_json::to_value(result).unwrap(), latest);
        }
        drop((first, second));
        assert_eq!(saved(&mut open(dir.path())), latest);
    }
}

#[test]
fn directory_and_standalone_observations_share_the_clock_without_losing_other_keys() {
    let dir = tempdir().unwrap();
    let mut reader = open(dir.path());
    let mut other = open(dir.path());
    let old_directory = reader.begin_team_directory_load().unwrap();
    let direct = reader.begin_composer_preferences_read().unwrap();
    other
        .store_composer_preference(set_tone(EmojiTone::Medium))
        .unwrap();
    let new = standalone([true, false, true], json!("default"));
    let data = reader
        .store_composer_preferences_read(direct, &new)
        .unwrap();
    let expected = json!({"formattingBarHidden": hidden([Some(true), Some(false), Some(true)]), "emojiTone": "1F3FD"});
    assert_eq!(serde_json::to_value(data).unwrap(), expected);
    assert!(
        other
            .store_team_directory(
                old_directory,
                &[],
                Some(&observed([false; 3], json!("1F3FB")))
            )
            .unwrap()
    );
    assert!(other.read_team_directory().unwrap().is_some());
    assert_eq!(saved(&mut other), expected);

    let prior = reader.begin_composer_preferences_read().unwrap();
    let directory = other.begin_team_directory_load().unwrap();
    let now = observed([false, false, true], json!(null));
    other
        .store_team_directory(directory, &[], Some(&now))
        .unwrap();
    let accepted = reader.store_composer_preferences_read(prior, &new).unwrap();
    assert_eq!(
        serde_json::to_value(accepted).unwrap(),
        json!({
            "formattingBarHidden": hidden([Some(false), Some(false), Some(true)]), "emojiTone": null
        })
    );
}

#[test]
fn a_0044_owner_keeps_its_versions_and_discards_cancelled_or_retired_tickets() {
    let dir = tempdir().unwrap();
    let mut old = HistoryDatabase::open_with(dir.path(), INSTALLATION, &MIGRATIONS[..44]).unwrap();
    let owner = old.restore(&account()).unwrap();
    old.write(&owner, |tx| {
        tx.execute(
            "INSERT INTO composer_preference(preference, value, write_revision)
             VALUES (1, 0, 18), (2, 1, 19), (3, 0, 20), (4, 5, 41)",
            [],
        )
    })
    .unwrap();
    drop(old);

    let mut interrupted: Vec<_> = MIGRATIONS[..44]
        .iter()
        .map(|migration| Migration {
            statements: migration.statements,
            objects: migration.objects,
        })
        .collect();
    interrupted.push(Migration {
        statements: &[
            include_str!("../migrations/0045_composer_preference_clock.sql"),
            "CREATE INDEX bad_composer_clock_index ON missing_clock(value)",
        ],
        objects: MIGRATIONS[44].objects,
    });
    assert_eq!(
        HistoryDatabase::open_with(dir.path(), INSTALLATION, &interrupted).err(),
        Some(HistoryError::Storage)
    );
    let old = HistoryDatabase::open_with(dir.path(), INSTALLATION, &MIGRATIONS[..44]).unwrap();
    assert_eq!(old.version, 44);
    let (physical, clock): (String, i64) = old.connection.query_row(
        "SELECT (SELECT group_concat(value || ':' || write_revision) FROM (SELECT value, write_revision FROM composer_preference ORDER BY preference)),
                (SELECT count(*) FROM sqlite_schema WHERE name='composer_preference_clock')",
        [],
        |row| Ok((row.get(0)?, row.get(1)?)),
    ).unwrap();
    assert_eq!(physical, "0:18,1:19,0:20,5:41");
    assert_eq!(clock, 0);
    drop(old);

    let mut current = open(dir.path());
    assert_eq!(current.database.version, MIGRATIONS.len() as i64);
    let original = json!({"formattingBarHidden": hidden([Some(false), Some(true), Some(false)]), "emojiTone": "1F3FF"});
    assert_eq!(saved(&mut current), original);
    assert_eq!(
        HistoryDatabase::open_with(dir.path(), INSTALLATION, &MIGRATIONS[..44]).err(),
        Some(HistoryError::UnsupportedSchema)
    );
    let cancelled = current.begin_composer_preferences_read().unwrap();
    assert_eq!(cancelled.revision, 42);
    drop(cancelled);
    assert_eq!(saved(&mut current)["emojiTone"], "1F3FF");
    let late = current.begin_composer_preferences_read().unwrap();
    assert_eq!(late.revision, 43);
    HistoryDatabase::purge_account(dir.path(), &account()).unwrap();
    let peer = Account::new(INSTALLATION, PEER).unwrap();
    let mut next = AccountHistory::open(dir.path(), &peer).unwrap();
    let new = next.begin_composer_preferences_read().unwrap();
    assert_eq!(new.revision, 1);
    assert!(matches!(
        next.store_composer_preferences_read(late, &standalone([true; 3], json!("1F3FE"))),
        Err(HistoryError::StaleOwner)
    ));
    assert_eq!(
        saved(&mut next),
        json!({"formattingBarHidden": hidden([None; 3])})
    );
    next.store_composer_preferences_read(new, &standalone([false; 3], json!("default")))
        .unwrap();
    assert_eq!(saved(&mut next)["emojiTone"], "default");
}

const LAST_CHOICE: RecentSchedule = RecentSchedule {
    scheduled_at: 1_793_514_600_000,
    updated_at: 1_793_448_000_000,
};
const PREVIOUS_CHOICE: RecentSchedule = RecentSchedule {
    scheduled_at: 1_793_511_000_000,
    updated_at: 1_793_440_000_000,
};

fn recent(choice: RecentSchedule) -> ComposerPreferenceChange {
    ComposerPreferenceChange::RecentSchedule { choice }
}

fn check_recent(
    view: &mut AccountHistory,
    choice: RecentSchedule,
    observed: Option<RecentSchedule>,
) {
    let load = view.begin_composer_preferences_read().unwrap();
    assert!(
        view.settle_recent_schedule_check(choice, &load, observed)
            .unwrap()
    );
}

#[test]
fn another_owner_view_cannot_overwrite_a_known_newer_handpicked_time() {
    let dir = tempdir().unwrap();
    let mut previous_window = open(dir.path());
    let mut next_window = open(dir.path());
    let older = recent(PREVIOUS_CHOICE);
    let newer = recent(LAST_CHOICE);
    let writer = next_window
        .reserve_composer_preference(newer)
        .unwrap()
        .unwrap();
    assert!(
        previous_window
            .reserve_composer_preference(older)
            .unwrap()
            .is_none()
    );
    assert_eq!(
        next_window
            .prepare_recent_schedule(Some(LAST_CHOICE))
            .unwrap(),
        Some((LAST_CHOICE, RecentScheduleAction::Write))
    );
    let dispatch = next_window
        .claim_recent_schedule_write(LAST_CHOICE, || false)
        .unwrap()
        .unwrap();
    assert!(
        next_window
            .confirm_recent_schedule_write(LAST_CHOICE, &dispatch)
            .unwrap()
    );
    drop(writer);

    let retired_choice = previous_window
        .reserve_composer_preference(older)
        .unwrap()
        .unwrap();
    assert_eq!(
        previous_window
            .prepare_recent_schedule(Some(PREVIOUS_CHOICE))
            .unwrap(),
        None
    );
    drop(retired_choice);
    assert_eq!(
        saved(&mut previous_window)["recentSchedule"],
        json!(LAST_CHOICE)
    );
}

#[test]
fn a_lost_write_requires_one_read_and_an_older_response_preserves_the_confirmed_choice() {
    let dir = tempdir().unwrap();
    let mut owner = open(dir.path());
    owner
        .store_composer_preference(recent(PREVIOUS_CHOICE))
        .unwrap();
    let interrupted_writer = owner
        .reserve_composer_preference(recent(LAST_CHOICE))
        .unwrap()
        .unwrap();
    assert_eq!(
        owner.prepare_recent_schedule(Some(LAST_CHOICE)).unwrap(),
        Some((LAST_CHOICE, RecentScheduleAction::Write))
    );
    assert!(
        owner
            .claim_recent_schedule_write(LAST_CHOICE, || false)
            .unwrap()
            .is_some()
    );
    drop(owner);
    drop(interrupted_writer);

    let mut reopened = open(dir.path());
    assert_eq!(saved(&mut reopened)["recentSchedule"], json!(LAST_CHOICE));
    let recovery = reopened
        .reserve_composer_preference(recent(PREVIOUS_CHOICE))
        .unwrap()
        .unwrap();
    assert_eq!(
        reopened
            .prepare_recent_schedule(Some(PREVIOUS_CHOICE))
            .unwrap(),
        Some((LAST_CHOICE, RecentScheduleAction::Check))
    );
    check_recent(&mut reopened, LAST_CHOICE, Some(PREVIOUS_CHOICE));
    assert_eq!(reopened.prepare_recent_schedule(None).unwrap(), None);
    assert_eq!(
        reopened
            .prepare_recent_schedule(Some(PREVIOUS_CHOICE))
            .unwrap(),
        None
    );
    assert_eq!(saved(&mut reopened)["recentSchedule"], json!(LAST_CHOICE));

    let next = RecentSchedule::new(
        LAST_CHOICE.scheduled_at + 60_000,
        LAST_CHOICE.updated_at + 1,
    );
    let other_device = RecentSchedule::new(next.scheduled_at + 60_000, next.updated_at + 1);
    assert_eq!(
        reopened.prepare_recent_schedule(Some(next)).unwrap(),
        Some((next, RecentScheduleAction::Write))
    );
    assert!(
        reopened
            .claim_recent_schedule_write(next, || false)
            .unwrap()
            .is_some()
    );
    assert_eq!(
        reopened.prepare_recent_schedule(None).unwrap(),
        Some((next, RecentScheduleAction::Check))
    );
    check_recent(&mut reopened, next, Some(other_device));
    assert_eq!(reopened.prepare_recent_schedule(None).unwrap(), None);
    drop(recovery);
    assert_eq!(saved(&mut reopened)["recentSchedule"], json!(other_device));
}

#[test]
fn migration_59_preserves_v58_preferences_and_prevents_an_older_opener_from_discarding_pending() {
    let dir = tempdir().unwrap();
    let previous_migrations = &MIGRATIONS[..58];
    let mut previous =
        HistoryDatabase::open_with(dir.path(), INSTALLATION, previous_migrations).unwrap();
    let owner = previous.restore(&account()).unwrap();
    previous
        .write(&owner, |tx| {
            tx.execute(
                "INSERT INTO composer_recent_schedule (owner, scheduled_at, updated_at, write_revision)
                 VALUES (1, ?1, ?2, ?3)",
                params![PREVIOUS_CHOICE.scheduled_at, PREVIOUS_CHOICE.updated_at, next_revision(tx)?],
            )?;
            Ok(())
        })
        .unwrap();
    drop(previous);

    let mut current = open(dir.path());
    assert_eq!(
        saved(&mut current)["recentSchedule"],
        json!(PREVIOUS_CHOICE)
    );
    current
        .write(|tx| stage_recent_schedule(tx, LAST_CHOICE))
        .unwrap();
    drop(current);
    assert_eq!(
        HistoryDatabase::open_with(dir.path(), INSTALLATION, previous_migrations).err(),
        Some(HistoryError::UnsupportedSchema)
    );
    let mut restarted = open(dir.path());
    assert_eq!(saved(&mut restarted)["recentSchedule"], json!(LAST_CHOICE));
    assert_eq!(
        restarted.read(pending_recent_schedule).unwrap(),
        Some((LAST_CHOICE, UNSENT))
    );
}

#[test]
fn a_signed_deletion_does_not_revive_a_superseded_legacy_pending_choice() {
    for version in [59, 60, 62] {
        let dir = tempdir().unwrap();
        let mut old =
            HistoryDatabase::open_with(dir.path(), INSTALLATION, &MIGRATIONS[..version]).unwrap();
        let owner = old.restore(&account()).unwrap();
        let visible = (version < 62).then_some(LAST_CHOICE);
        old.write(&owner, |tx| {
            tx.execute(
                "INSERT INTO composer_recent_schedule(owner, scheduled_at, updated_at, write_revision)
                 VALUES (1, ?1, ?2, ?3)",
                params![visible.map(|p| p.scheduled_at), visible.map(|p| p.updated_at), next_revision(tx)?],
            )?;
            if version == 62 {
                tx.execute(
                    "UPDATE composer_recent_schedule SET latest_selection_at=?1",
                    [LAST_CHOICE.updated_at],
                )?;
            }
            tx.execute(
                "INSERT INTO pending_recent_schedule(owner, scheduled_at, updated_at, phase)
                 VALUES (1, ?1, ?2, ?3)",
                params![PREVIOUS_CHOICE.scheduled_at, PREVIOUS_CHOICE.updated_at, UNCERTAIN],
            )?;
            Ok(())
        })
        .unwrap();
        drop(old);

        let mut current = open(dir.path());
        assert_eq!(
            current.read_composer_preferences().unwrap().recent_schedule,
            visible
        );
        let load = current.begin_composer_preferences_read().unwrap();
        let deleted = standalone([false; 3], json!("default"));
        assert_eq!(
            current
                .store_composer_preferences_read(load, &deleted)
                .unwrap()
                .recent_schedule,
            None,
            "signed deletion resurrected the older choice from database v{version}"
        );
        let pending: i64 = current
            .read(|tx| {
                tx.query_row("SELECT count(*) FROM pending_recent_schedule", [], |row| {
                    row.get(0)
                })
            })
            .unwrap();
        assert_eq!(pending, 0);
        drop(current);

        let mut cold = open(dir.path());
        assert_eq!(
            cold.read_composer_preferences().unwrap().recent_schedule,
            None
        );
        assert_eq!(cold.prepare_recent_schedule(None).unwrap(), None);
        let replay = cold.begin_composer_preferences_read().unwrap();
        let mut stale = standalone([false; 3], json!("default"));
        stale.recent_schedule = Some(PREVIOUS_CHOICE);
        assert_eq!(
            cold.store_composer_preferences_read(replay, &stale)
                .unwrap()
                .recent_schedule,
            None
        );
    }
}

#[test]
fn populated_v59_and_published_v60_upgrade_without_losing_choices_or_reminders() {
    use crate::history::schema;

    for version in [59, 60] {
        let dir = tempdir().unwrap();
        let previous = &MIGRATIONS[..version];
        let mut old = HistoryDatabase::open_with(dir.path(), INSTALLATION, previous).unwrap();
        let owner = old.restore(&account()).unwrap();
        old.write(&owner, |tx| {
            tx.execute(
                "INSERT INTO composer_recent_schedule(owner, scheduled_at, updated_at, write_revision)
                 VALUES (1, ?1, ?2, ?3)",
                params![PREVIOUS_CHOICE.scheduled_at, PREVIOUS_CHOICE.updated_at, next_revision(tx)?],
            )?;
            tx.execute(
                "INSERT INTO pending_recent_schedule(owner, scheduled_at, updated_at, phase)
                 VALUES (1, ?1, ?2, ?3)",
                params![LAST_CHOICE.scheduled_at, LAST_CHOICE.updated_at, UNCERTAIN],
            )?;
            tx.execute(
                "INSERT INTO history_post(id, channel_id, user_id, message, create_at,
                    update_at, edit_at, type, hashtags, is_pinned)
                 VALUES (?1, ?2, ?1, 'Published post', 20, 20, 0, '', '', 0)",
                params![USER, PEER],
            )?;
            if version == 60 {
                tx.execute(
                    "UPDATE history_post SET reminder_observation=1, reminder_update_at=20,
                        reminder_target=?1 WHERE id=?2",
                    params![r#"{"test":"exact v60"}"#, USER],
                )?;
            }
            Ok(())
        }).unwrap();

        let mut interrupted = MIGRATIONS[..61]
            .iter()
            .map(|migration| Migration {
                statements: migration.statements,
                objects: migration.objects,
            })
            .collect::<Vec<_>>();
        interrupted.push(Migration {
            statements: &[
                "UPDATE composer_recent_schedule SET latest_selection_at=updated_at",
                "INSERT INTO missing_table VALUES (1)",
            ],
            objects: MIGRATIONS[61].objects,
        });
        assert_eq!(
            HistoryDatabase::open_with(dir.path(), INSTALLATION, &interrupted).err(),
            Some(HistoryError::Storage)
        );
        let unchanged = HistoryDatabase::open_with(dir.path(), INSTALLATION, previous).unwrap();
        assert_eq!(
            schema::version(&unchanged.connection).unwrap(),
            version as i64
        );
        assert_eq!(
            unchanged
                .connection
                .query_row(
                    "SELECT updated_at FROM composer_recent_schedule",
                    [],
                    |row| row.get::<_, i64>(0)
                )
                .unwrap(),
            PREVIOUS_CHOICE.updated_at
        );
        drop((old, unchanged));

        let mut current = open(dir.path());
        assert_eq!(saved(&mut current)["recentSchedule"], json!(LAST_CHOICE));
        assert_eq!(
            current.read(pending_recent_schedule).unwrap(),
            Some((LAST_CHOICE, UNCERTAIN))
        );
        current
            .read(|tx| {
                assert_eq!(schema::version(tx)?, MIGRATIONS.len() as i64);
                let known: i64 = tx.query_row(
                    "SELECT latest_selection_at FROM composer_recent_schedule",
                    [],
                    |row| row.get(0),
                )?;
                assert_eq!(known, PREVIOUS_CHOICE.updated_at);
                let reminder: Option<String> = tx.query_row(
                    "SELECT reminder_target FROM history_post WHERE id=?1",
                    [USER],
                    |row| row.get(0),
                )?;
                assert_eq!(
                    reminder.as_deref(),
                    (version == 60).then_some(r#"{"test":"exact v60"}"#)
                );
                Ok(())
            })
            .unwrap();
        assert_eq!(
            HistoryDatabase::open_with(dir.path(), INSTALLATION, previous).err(),
            Some(HistoryError::UnsupportedSchema)
        );
    }
}

#[test]
fn upgrading_a_removed_preference_does_not_invent_an_earlier_selection() {
    let dir = tempdir().unwrap();
    let mut previous =
        HistoryDatabase::open_with(dir.path(), INSTALLATION, &MIGRATIONS[..60]).unwrap();
    let owner = previous.restore(&account()).unwrap();
    previous.write(&owner, |tx| {
        tx.execute(
            "INSERT INTO composer_recent_schedule(owner, scheduled_at, updated_at, write_revision) VALUES (1, NULL, NULL, ?1)",
            [next_revision(tx)?],
        )?;
        Ok(())
    }).unwrap();
    drop(previous);
    let mut upgraded = open(dir.path());
    assert!(saved(&mut upgraded).get("recentSchedule").is_none());
    assert_eq!(
        upgraded
            .prepare_recent_schedule(Some(PREVIOUS_CHOICE))
            .unwrap(),
        Some((PREVIOUS_CHOICE, RecentScheduleAction::Write))
    );
}

#[test]
fn a_missing_server_preference_keeps_the_choice_until_its_owner_signs_out() {
    let dir = tempdir().unwrap();
    let mut original = open(dir.path());
    let lease = original
        .reserve_composer_preference(recent(LAST_CHOICE))
        .unwrap()
        .unwrap();
    assert_eq!(
        original.prepare_recent_schedule(Some(LAST_CHOICE)).unwrap(),
        Some((LAST_CHOICE, RecentScheduleAction::Write))
    );
    let dispatch = original
        .claim_recent_schedule_write(LAST_CHOICE, || false)
        .unwrap()
        .unwrap();
    check_recent(&mut original, LAST_CHOICE, None);
    assert_eq!(original.prepare_recent_schedule(None).unwrap(), None);
    assert_eq!(saved(&mut original)["recentSchedule"], json!(LAST_CHOICE));

    HistoryDatabase::purge_account(dir.path(), &account()).unwrap();
    let peer = Account::new(INSTALLATION, PEER).unwrap();
    let mut replacement = AccountHistory::open(dir.path(), &peer).unwrap();
    assert_eq!(replacement.read(pending_recent_schedule).unwrap(), None);
    assert!(saved(&mut replacement).get("recentSchedule").is_none());
    assert_eq!(
        original.confirm_recent_schedule_write(LAST_CHOICE, &dispatch),
        Err(HistoryError::StaleOwner)
    );
    drop(lease);
}

#[test]
fn a_newer_directory_observation_retires_the_choice_before_a_later_deletion() {
    let dir = tempdir().unwrap();
    let mut owner = open(dir.path());
    let reservation = owner
        .reserve_composer_preference(recent(PREVIOUS_CHOICE))
        .unwrap()
        .unwrap();
    owner
        .prepare_recent_schedule(Some(PREVIOUS_CHOICE))
        .unwrap();
    assert!(
        owner
            .claim_recent_schedule_write(PREVIOUS_CHOICE, || false)
            .unwrap()
            .is_some()
    );
    check_recent(&mut owner, PREVIOUS_CHOICE, None);
    assert_eq!(saved(&mut owner)["recentSchedule"], json!(PREVIOUS_CHOICE));

    let mut directory = observed([false; 3], json!("default"));
    let preferences = directory.composer_preferences.as_mut().unwrap();
    preferences.recent_schedule = Some(LAST_CHOICE);
    let newer = owner.begin_team_directory_load().unwrap();
    assert!(
        owner
            .store_team_directory(newer, &[], Some(&directory))
            .unwrap()
    );
    assert_eq!(saved(&mut owner)["recentSchedule"], json!(LAST_CHOICE));

    directory
        .composer_preferences
        .as_mut()
        .unwrap()
        .recent_schedule = None;
    let removed = owner.begin_team_directory_load().unwrap();
    assert!(
        owner
            .store_team_directory(removed, &[], Some(&directory))
            .unwrap()
    );
    drop(owner);
    drop(reservation);
    let mut reopened = open(dir.path());
    assert!(saved(&mut reopened).get("recentSchedule").is_none());
    assert_eq!(reopened.read(pending_recent_schedule).unwrap(), None);
    let _reservation = reopened
        .reserve_composer_preference(recent(PREVIOUS_CHOICE))
        .unwrap()
        .unwrap();
    assert_eq!(
        reopened
            .prepare_recent_schedule(Some(PREVIOUS_CHOICE))
            .unwrap(),
        None
    );
    assert_eq!(reopened.read(pending_recent_schedule).unwrap(), None);
    assert!(saved(&mut reopened).get("recentSchedule").is_none());
}

#[test]
fn a_delayed_preference_check_cannot_restore_an_older_catalog_or_retire_its_choice() {
    let dir = tempdir().unwrap();
    let mut earlier = open(dir.path());
    let mut later = open(dir.path());
    let writer = earlier
        .reserve_composer_preference(recent(PREVIOUS_CHOICE))
        .unwrap()
        .unwrap();
    assert_eq!(
        earlier
            .prepare_recent_schedule(Some(PREVIOUS_CHOICE))
            .unwrap(),
        Some((PREVIOUS_CHOICE, RecentScheduleAction::Write))
    );
    assert!(
        earlier
            .claim_recent_schedule_write(PREVIOUS_CHOICE, || false)
            .unwrap()
            .is_some()
    );
    drop(writer);

    let _checking = earlier
        .reserve_composer_preference(recent(PREVIOUS_CHOICE))
        .unwrap()
        .unwrap();
    assert_eq!(
        earlier
            .prepare_recent_schedule(Some(PREVIOUS_CHOICE))
            .unwrap(),
        Some((PREVIOUS_CHOICE, RecentScheduleAction::Check))
    );
    let check_ticket = earlier.begin_composer_preferences_read().unwrap();
    let current = later.begin_composer_preferences_read().unwrap();
    let removed = standalone([false; 3], json!("default"));
    later
        .store_composer_preferences_read(current, &removed)
        .unwrap();
    assert!(
        !earlier
            .settle_recent_schedule_check(PREVIOUS_CHOICE, &check_ticket, Some(LAST_CHOICE))
            .unwrap()
    );
    assert_eq!(saved(&mut later)["recentSchedule"], json!(PREVIOUS_CHOICE));
    assert_eq!(
        later.read(pending_recent_schedule).unwrap(),
        Some((PREVIOUS_CHOICE, UNCERTAIN))
    );
}

#[test]
fn an_obsolete_signed_read_does_not_retire_the_pending_choice() {
    let dir = tempdir().unwrap();
    let mut owner = open(dir.path());
    owner
        .write(|tx| stage_recent_schedule(tx, PREVIOUS_CHOICE))
        .unwrap();
    let (choice, action) = owner.prepare_recent_schedule(None).unwrap().unwrap();
    let older = owner.begin_composer_preferences_read().unwrap();
    let newer = owner.begin_team_directory_load().unwrap();
    let directory = observed([false; 3], json!("default"));
    assert!(
        owner
            .store_team_directory(newer, &[], Some(&directory))
            .unwrap()
    );

    let mut late = standalone([false; 3], json!("default"));
    late.recent_schedule = Some(LAST_CHOICE);
    let published = owner.store_composer_preferences_read(older, &late).unwrap();
    assert_eq!(published.recent_schedule, Some(PREVIOUS_CHOICE));
    assert!(
        !owner
            .authorize_recent_schedule_recovery(choice, action, late.recent_schedule)
            .unwrap()
    );
    assert_eq!(
        owner.read(pending_recent_schedule).unwrap(),
        Some((PREVIOUS_CHOICE, UNSENT))
    );
}

#[test]
fn stale_reconnect_keeps_an_uncertain_choice_for_a_new_signed_check() {
    let dir = tempdir().unwrap();
    let mut reconnecting = open(dir.path());
    let mut another_window = open(dir.path());
    reconnecting
        .write(|tx| stage_recent_schedule(tx, LAST_CHOICE))
        .unwrap();
    assert!(
        reconnecting
            .claim_recent_schedule_write(LAST_CHOICE, || false)
            .unwrap()
            .is_some()
    );
    let (choice, action) = reconnecting.prepare_recent_schedule(None).unwrap().unwrap();
    assert_eq!(action, RecentScheduleAction::Check);
    let mut old = reconnecting.begin_team_directory_load().unwrap();
    old.recovery_check = Some(choice);
    let newer = another_window.begin_composer_preferences_read().unwrap();
    another_window
        .store_composer_preferences_read(newer, &standalone([false; 3], json!("default")))
        .unwrap();
    let directory = observed([false; 3], json!("default"));
    assert!(
        reconnecting
            .store_team_directory(old, &[], Some(&directory))
            .unwrap()
    );
    assert_eq!(
        another_window.read(pending_recent_schedule).unwrap(),
        Some((choice, UNCERTAIN))
    );
    assert_eq!(
        another_window
            .prepare_recent_schedule(Some(choice))
            .unwrap(),
        Some((choice, RecentScheduleAction::Check))
    );
    let check = another_window.begin_composer_preferences_read().unwrap();
    assert!(
        another_window
            .settle_recent_schedule_check(choice, &check, Some(choice))
            .unwrap()
    );
    assert_eq!(another_window.read(pending_recent_schedule).unwrap(), None);
}

#[test]
fn a_fresh_signed_read_confirms_removal_after_an_overlapping_recovery_ack() {
    let dir = tempdir().unwrap();
    let mut previous = open(dir.path());
    previous
        .write(|tx| stage_recent_schedule(tx, LAST_CHOICE))
        .unwrap();
    drop(previous);
    let mut sending = open(dir.path());
    let mut catalog = open(dir.path());
    let _reservation = sending
        .reserve_composer_preference(ComposerPreferenceChange::RecoverRecentSchedule)
        .unwrap()
        .unwrap();
    let (choice, action) = sending.prepare_recent_schedule(None).unwrap().unwrap();
    assert_eq!(action, RecentScheduleAction::ReadBeforeWrite);
    let profile = standalone([false; 3], json!("default"));
    let before = sending.begin_composer_preferences_read().unwrap();
    sending
        .store_composer_preferences_read(before, &profile)
        .unwrap();
    assert!(
        sending
            .authorize_recent_schedule_recovery(choice, action, None)
            .unwrap()
    );
    let dispatch = sending
        .claim_recent_schedule_write(choice, || false)
        .unwrap()
        .unwrap();

    // Mattermost applied the PUT. A subsequent deletion is observed in the other window.
    let newer = catalog.begin_composer_preferences_read().unwrap();
    catalog
        .store_composer_preferences_read(newer, &profile)
        .unwrap();
    assert_eq!(
        catalog.read(pending_recent_schedule).unwrap(),
        Some((choice, UNCERTAIN))
    );
    assert!(
        !sending
            .confirm_recent_schedule_write(choice, &dispatch)
            .unwrap()
    );
    drop((sending, catalog));
    let mut reopened = open(dir.path());
    assert_eq!(saved(&mut reopened)["recentSchedule"], json!(choice));
    assert_eq!(reopened.read(pending_recent_schedule).unwrap(), None);
    let check = reopened.begin_composer_preferences_read().unwrap();
    assert_eq!(
        reopened
            .store_composer_preferences_read(check, &profile)
            .unwrap()
            .recent_schedule,
        None
    );
    assert_eq!(
        reopened.prepare_recent_schedule(Some(choice)).unwrap(),
        None
    );
}

#[test]
fn a_catalog_started_during_the_put_cannot_erase_the_acknowledged_choice() {
    let dir = tempdir().unwrap();
    let mut sending = open(dir.path());
    let mut catalog = open(dir.path());
    let mut old = standalone([false; 3], json!("default"));
    old.recent_schedule = Some(PREVIOUS_CHOICE);
    let initial = catalog.begin_composer_preferences_read().unwrap();
    catalog
        .store_composer_preferences_read(initial, &old)
        .unwrap();
    let _reservation = sending
        .reserve_composer_preference(recent(LAST_CHOICE))
        .unwrap()
        .unwrap();
    let (choice, action) = sending
        .prepare_recent_schedule(Some(LAST_CHOICE))
        .unwrap()
        .unwrap();
    assert_eq!(action, RecentScheduleAction::Write);
    let dispatch = sending
        .claim_recent_schedule_write(choice, || false)
        .unwrap()
        .unwrap();
    let overlapping = catalog.begin_composer_preferences_read().unwrap();
    old.emoji_tone = ObservedTone::Known(EmojiTone::Dark);

    let agrees = sending
        .confirm_recent_schedule_write(choice, &dispatch)
        .unwrap();
    let late = catalog
        .store_composer_preferences_read(overlapping, &old)
        .unwrap();
    assert_eq!(late.recent_schedule, Some(choice));
    assert_eq!(late.emoji_tone, Some(ObservedTone::Known(EmojiTone::Dark)));
    assert!(!agrees, "an overlap requires one post-ACK read");
    drop((sending, catalog));
    assert_eq!(
        open(dir.path())
            .read_composer_preferences()
            .unwrap()
            .recent_schedule,
        Some(choice),
    );
}

#[test]
fn closing_before_native_dispatch_leaves_direct_and_recovered_choices_unsent() {
    for recovering in [false, true] {
        let dir = tempdir().unwrap();
        let mut writer = open(dir.path());
        let change = if recovering {
            writer
                .write(|tx| stage_recent_schedule(tx, LAST_CHOICE))
                .unwrap();
            ComposerPreferenceChange::RecoverRecentSchedule
        } else {
            recent(LAST_CHOICE)
        };
        let reservation = writer.reserve_composer_preference(change).unwrap().unwrap();
        let (choice, action) = writer
            .prepare_recent_schedule((!recovering).then_some(LAST_CHOICE))
            .unwrap()
            .unwrap();
        if recovering {
            let read = writer.begin_composer_preferences_read().unwrap();
            writer
                .store_composer_preferences_read(read, &standalone([false; 3], json!("default")))
                .unwrap();
            assert!(
                writer
                    .authorize_recent_schedule_recovery(choice, action, None)
                    .unwrap()
            );
        }
        drop((writer, reservation));

        let mut restarted = open(dir.path());
        assert_eq!(
            restarted.prepare_recent_schedule(None).unwrap(),
            Some((choice, RecentScheduleAction::ReadBeforeWrite)),
            "recovering={recovering}"
        );
        assert!(
            restarted
                .authorize_recent_schedule_recovery(
                    choice,
                    RecentScheduleAction::ReadBeforeWrite,
                    None
                )
                .unwrap()
        );
        assert!(
            restarted
                .claim_recent_schedule_write(choice, || false)
                .unwrap()
                .is_some()
        );
        assert!(
            restarted
                .claim_recent_schedule_write(choice, || false)
                .unwrap()
                .is_none()
        );
    }
}

#[test]
fn an_acknowledged_choice_survives_reopen_before_reconciliation() {
    let dir = tempdir().unwrap();
    let mut writer = open(dir.path());
    let mut reader = open(dir.path());
    let mut old = standalone([false; 3], json!("default"));
    old.recent_schedule = Some(PREVIOUS_CHOICE);
    let initial = reader.begin_composer_preferences_read().unwrap();
    reader
        .store_composer_preferences_read(initial, &old)
        .unwrap();
    let _reservation = writer
        .reserve_composer_preference(recent(LAST_CHOICE))
        .unwrap()
        .unwrap();
    let (choice, _) = writer
        .prepare_recent_schedule(Some(LAST_CHOICE))
        .unwrap()
        .unwrap();
    let dispatch = writer
        .claim_recent_schedule_write(choice, || false)
        .unwrap()
        .unwrap();
    let overlapping = reader.begin_composer_preferences_read().unwrap();
    reader
        .store_composer_preferences_read(overlapping, &old)
        .unwrap();
    assert!(
        !writer
            .confirm_recent_schedule_write(choice, &dispatch)
            .unwrap()
    );
    drop((writer, reader));

    let mut cold = open(dir.path());
    assert_eq!(
        cold.read_composer_preferences().unwrap().recent_schedule,
        Some(choice)
    );
    let fresh = cold.begin_composer_preferences_read().unwrap();
    old.recent_schedule = None;
    assert_eq!(
        cold.store_composer_preferences_read(fresh, &old)
            .unwrap()
            .recent_schedule,
        None
    );
}

#[test]
fn an_acknowledgement_fences_prewrite_reads_after_an_exact_catalog_retires_the_choice() {
    let dir = tempdir().unwrap();
    let mut writer = open(dir.path());
    let mut reader = open(dir.path());
    let _reservation = writer
        .reserve_composer_preference(recent(LAST_CHOICE))
        .unwrap()
        .unwrap();
    let (choice, _) = writer
        .prepare_recent_schedule(Some(LAST_CHOICE))
        .unwrap()
        .unwrap();
    let dispatch = writer
        .claim_recent_schedule_write(choice, || false)
        .unwrap()
        .unwrap();
    let exact = reader.begin_composer_preferences_read().unwrap();
    let stale = reader.begin_composer_preferences_read().unwrap();
    let mut catalog = standalone([false; 3], json!("default"));
    catalog.recent_schedule = Some(choice);
    reader
        .store_composer_preferences_read(exact, &catalog)
        .unwrap();
    assert_eq!(reader.read(pending_recent_schedule).unwrap(), None);

    assert!(
        !writer
            .confirm_recent_schedule_write(choice, &dispatch)
            .unwrap()
    );
    catalog.recent_schedule = None;
    reader
        .store_composer_preferences_read(stale, &catalog)
        .unwrap();
    drop((writer, reader));

    let mut cold = open(dir.path());
    assert_eq!(
        cold.read_composer_preferences().unwrap().recent_schedule,
        Some(choice)
    );
    let fresh = cold.begin_composer_preferences_read().unwrap();
    assert_eq!(
        cold.store_composer_preferences_read(fresh, &catalog)
            .unwrap()
            .recent_schedule,
        None
    );
}

#[test]
fn an_acknowledgement_cannot_replace_a_newer_local_or_signed_choice() {
    for on_server in [false, true] {
        let dir = tempdir().unwrap();
        let mut writer = open(dir.path());
        let mut other = open(dir.path());
        let _reservation = writer
            .reserve_composer_preference(recent(PREVIOUS_CHOICE))
            .unwrap()
            .unwrap();
        let (choice, _) = writer
            .prepare_recent_schedule(Some(PREVIOUS_CHOICE))
            .unwrap()
            .unwrap();
        let dispatch = writer
            .claim_recent_schedule_write(choice, || false)
            .unwrap()
            .unwrap();
        if on_server {
            let load = other.begin_composer_preferences_read().unwrap();
            let mut observed = standalone([false; 3], json!("default"));
            observed.recent_schedule = Some(LAST_CHOICE);
            other
                .store_composer_preferences_read(load, &observed)
                .unwrap();
        } else {
            other
                .write(|tx| stage_recent_schedule(tx, LAST_CHOICE))
                .unwrap();
        }
        assert!(
            !writer
                .confirm_recent_schedule_write(choice, &dispatch)
                .unwrap()
        );
        if on_server {
            // The late PUT ran after B. Its follow-up signed GET now echoes A.
            let echo = other.begin_composer_preferences_read().unwrap();
            let mut observed = standalone([false; 3], json!("default"));
            observed.recent_schedule = Some(choice);
            assert_eq!(
                other
                    .store_composer_preferences_read(echo, &observed)
                    .unwrap()
                    .recent_schedule,
                Some(LAST_CHOICE)
            );
        }
        drop((writer, other));
        let mut cold = open(dir.path());
        assert_eq!(
            cold.read_composer_preferences().unwrap().recent_schedule,
            Some(LAST_CHOICE)
        );
        assert_eq!(
            cold.read(pending_recent_schedule).unwrap(),
            (!on_server).then_some((LAST_CHOICE, UNSENT))
        );
    }
}

#[test]
fn an_exact_check_settles_once_when_the_signed_choice_is_older_than_the_watermark() {
    let dir = tempdir().unwrap();
    let mut account = open(dir.path());
    account
        .store_composer_preference(recent(LAST_CHOICE))
        .unwrap();
    let choice = RecentSchedule::new(
        LAST_CHOICE.scheduled_at + 60_000,
        LAST_CHOICE.updated_at + 1,
    );
    let _reservation = account
        .reserve_composer_preference(recent(choice))
        .unwrap()
        .unwrap();
    assert_eq!(
        account.prepare_recent_schedule(Some(choice)).unwrap(),
        Some((choice, RecentScheduleAction::Write))
    );
    assert!(
        account
            .claim_recent_schedule_write(choice, || false)
            .unwrap()
            .is_some()
    );
    let load = account.begin_composer_preferences_read().unwrap();
    assert!(
        !account
            .settle_recent_schedule_check(choice, &load, Some(PREVIOUS_CHOICE))
            .unwrap()
    );
    assert_eq!(
        account.read(stored_recent_schedule).unwrap(),
        Some(LAST_CHOICE)
    );
    assert_eq!(
        account.read(pending_recent_schedule).unwrap(),
        Some((choice, CHECKED_OLDER))
    );
    assert_eq!(account.prepare_recent_schedule(None).unwrap(), None);
}

#[test]
fn cancelling_while_waiting_for_the_sqlite_writer_keeps_the_choice_unsent() {
    use rusqlite::TransactionBehavior;
    use std::{sync::mpsc, thread, time::Duration};
    use tokio_util::sync::CancellationToken;

    let dir = tempdir().unwrap();
    let mut sending = open(dir.path());
    let mut peer = open(dir.path());
    let reservation = sending
        .reserve_composer_preference(recent(LAST_CHOICE))
        .unwrap()
        .unwrap();
    let (choice, action) = sending
        .prepare_recent_schedule(Some(LAST_CHOICE))
        .unwrap()
        .unwrap();
    assert_eq!(action, RecentScheduleAction::Write);
    let held = peer
        .database
        .connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .unwrap();
    let (waiting, arrived) = mpsc::channel();
    let (resume, released) = mpsc::channel();
    let timeout = Duration::from_secs(5);
    sending
        .database
        .connection
        .busy_handler(Some(move |attempt| {
            attempt == 0 && waiting.send(()).is_ok() && released.recv_timeout(timeout).is_ok()
        }))
        .unwrap();

    let cancel = CancellationToken::new();
    thread::scope(|scope| {
        let signal = cancel.clone();
        let working = scope
            .spawn(move || sending.claim_recent_schedule_write(choice, || signal.is_cancelled()));
        arrived
            .recv_timeout(timeout)
            .expect("native claim reached the held SQLite writer");
        cancel.cancel();
        held.commit().unwrap();
        resume.send(()).unwrap();
        assert_eq!(working.join().unwrap().err(), Some(HistoryError::Cancelled));
    });
    drop((peer, reservation));

    let mut cold = open(dir.path());
    let _reservation = cold
        .reserve_composer_preference(ComposerPreferenceChange::RecoverRecentSchedule)
        .unwrap()
        .unwrap();
    assert_eq!(
        cold.prepare_recent_schedule(None).unwrap(),
        Some((choice, RecentScheduleAction::ReadBeforeWrite))
    );
}

#[test]
fn cold_recovery_uses_the_signed_catalog_before_authorizing_one_put() {
    let dir = tempdir().unwrap();
    let mut previous = open(dir.path());
    previous
        .write(|tx| stage_recent_schedule(tx, LAST_CHOICE))
        .unwrap();
    drop(previous);

    let mut reopened = open(dir.path());
    let _reservation = reopened
        .reserve_composer_preference(ComposerPreferenceChange::RecoverRecentSchedule)
        .unwrap()
        .unwrap();
    let (choice, action) = reopened.prepare_recent_schedule(None).unwrap().unwrap();
    assert_eq!(action, RecentScheduleAction::ReadBeforeWrite);
    assert_eq!(
        reopened.read(pending_recent_schedule).unwrap(),
        Some((choice, UNSENT))
    );
    let load = reopened.begin_composer_preferences_read().unwrap();
    reopened
        .store_composer_preferences_read(load, &standalone([false; 3], json!("default")))
        .unwrap();
    assert!(
        reopened
            .authorize_recent_schedule_recovery(choice, action, None)
            .unwrap()
    );
    assert!(
        reopened
            .claim_recent_schedule_write(choice, || false)
            .unwrap()
            .is_some()
    );
    assert!(
        !reopened
            .authorize_recent_schedule_recovery(choice, action, None)
            .unwrap()
    );
    assert_eq!(
        reopened.read(pending_recent_schedule).unwrap(),
        Some((choice, UNCERTAIN))
    );
    let (choice, action) = reopened.prepare_recent_schedule(None).unwrap().unwrap();
    assert_eq!(action, RecentScheduleAction::Check);
    let mut load = reopened.begin_composer_preferences_read().unwrap();
    load.recovery_check = Some(choice);
    reopened
        .store_composer_preferences_read(load, &standalone([false; 3], json!("default")))
        .unwrap();
    assert_eq!(reopened.prepare_recent_schedule(None).unwrap(), None);
    assert_eq!(saved(&mut reopened)["recentSchedule"], json!(LAST_CHOICE));
}

#[test]
fn a_newer_handpicked_time_staged_during_the_read_keeps_its_own_reservation() {
    let dir = tempdir().unwrap();
    let mut owner = open(dir.path());
    owner
        .write(|tx| stage_recent_schedule(tx, PREVIOUS_CHOICE))
        .unwrap();
    let (choice, action) = owner.prepare_recent_schedule(None).unwrap().unwrap();
    let load = owner.begin_composer_preferences_read().unwrap();
    owner
        .write(|tx| stage_recent_schedule(tx, LAST_CHOICE))
        .unwrap();
    owner
        .store_composer_preferences_read(load, &standalone([false; 3], json!("default")))
        .unwrap();
    assert!(
        !owner
            .authorize_recent_schedule_recovery(choice, action, None)
            .unwrap()
    );
    assert_eq!(
        owner.read(pending_recent_schedule).unwrap(),
        Some((LAST_CHOICE, UNSENT))
    );
}

#[test]
fn the_recent_schedule_uses_the_same_read_order_and_its_own_write_lock() {
    let dir = tempdir().unwrap();
    let mut a = open(dir.path());
    let mut b = open(dir.path());
    let mut standalone_response = standalone([false, true, false], json!("1F3FB"));
    standalone_response.recent_schedule = Some(PREVIOUS_CHOICE);
    let mut directory_response = observed([true, false, true], json!("1F3FF"));
    directory_response
        .composer_preferences
        .as_mut()
        .unwrap()
        .recent_schedule = Some(PREVIOUS_CHOICE);
    let directory = a.begin_team_directory_load().unwrap();
    let standalone_load = a.begin_composer_preferences_read().unwrap();
    let write = b
        .reserve_composer_preference(recent(LAST_CHOICE))
        .unwrap()
        .unwrap();
    assert!(
        a.reserve_composer_preference(recent(PREVIOUS_CHOICE))
            .unwrap()
            .is_none()
    );
    let tone = a
        .reserve_composer_preference(set_tone(EmojiTone::Dark))
        .unwrap()
        .unwrap();
    b.store_composer_preference(recent(LAST_CHOICE)).unwrap();
    drop(write);
    drop(tone);
    assert!(
        a.store_team_directory(directory, &[], Some(&directory_response))
            .unwrap()
    );
    let delayed = a
        .store_composer_preferences_read(standalone_load, &standalone_response)
        .unwrap();
    assert_eq!(delayed.recent_schedule, Some(LAST_CHOICE));
    assert_eq!(
        delayed.emoji_tone,
        Some(ObservedTone::Known(EmojiTone::Light))
    );
    assert_eq!(delayed.formatting_bar_hidden.comment, Some(true));

    let stale = a.begin_composer_preferences_read().unwrap();
    let current = b.begin_composer_preferences_read().unwrap();
    let missing = standalone([false, false, true], json!("1F3FD"));
    assert_eq!(
        b.store_composer_preferences_read(current, &missing)
            .unwrap()
            .recent_schedule,
        None
    );
    let after_stale = a
        .store_composer_preferences_read(stale, &standalone_response)
        .unwrap();
    assert_eq!(after_stale.recent_schedule, None);
    assert_eq!(
        after_stale.emoji_tone,
        Some(ObservedTone::Known(EmojiTone::Medium))
    );
    assert_eq!(after_stale.formatting_bar_hidden.edit, Some(true));
}

#[test]
fn the_recent_schedule_is_available_cold_and_cascades_only_with_its_owner() {
    let dir = tempdir().unwrap();
    let mut a = open(dir.path());
    let peer = Account::new("https://chat.example.test/other", PEER).unwrap();
    let mut b = AccountHistory::open(dir.path(), &peer).unwrap();
    a.store_composer_preference(recent(LAST_CHOICE)).unwrap();
    b.store_composer_preference(recent(PREVIOUS_CHOICE))
        .unwrap();
    drop(a);
    drop(b);
    let mut a = open(dir.path());
    let mut b = AccountHistory::open(dir.path(), &peer).unwrap();
    assert_eq!(saved(&mut a)["recentSchedule"], json!(LAST_CHOICE));
    assert_eq!(saved(&mut b)["recentSchedule"], json!(PREVIOUS_CHOICE));

    let wrong = RecentSchedule {
        updated_at: 0,
        ..LAST_CHOICE
    };
    assert!(matches!(
        a.reserve_composer_preference(recent(wrong)),
        Err(HistoryError::InvalidDirectory)
    ));
    a.write(|tx| {
        tx.execute_batch(
            "CREATE TEMP TRIGGER refuse_recent_schedule BEFORE UPDATE ON composer_recent_schedule
         BEGIN SELECT RAISE(ABORT, 'fixture refuses storage'); END",
        )
    })
    .unwrap();
    assert_eq!(
        a.store_composer_preference(recent(PREVIOUS_CHOICE)),
        Err(HistoryError::Storage)
    );
    assert_eq!(saved(&mut a)["recentSchedule"], json!(LAST_CHOICE));
    let delayed = a.begin_composer_preferences_read().unwrap();
    HistoryDatabase::purge_account(dir.path(), &account()).unwrap();
    assert_eq!(
        a.store_composer_preferences_read(delayed, &standalone([false; 3], Value::Null)),
        Err(HistoryError::StaleOwner)
    );
    let db = HistoryDatabase::open_with(dir.path(), INSTALLATION, MIGRATIONS).unwrap();
    let count = db
        .connection
        .query_row("SELECT count(*) FROM composer_recent_schedule", [], |row| {
            row.get::<_, i64>(0)
        })
        .unwrap();
    assert_eq!(count, 0);
    assert_eq!(saved(&mut b)["recentSchedule"], json!(PREVIOUS_CHOICE));
}

#[test]
fn populated_v50_and_v51_upgrade_recent_schedule_atomically_and_use_one_owner_key() {
    use crate::history::{filename, schema};

    const CREATE: &str = include_str!("../migrations/0052_composer_recent_schedule.sql");

    for version in [50, 51] {
        let dir = tempdir().unwrap();
        let previous = &MIGRATIONS[..version];
        let mut db = HistoryDatabase::open_with(dir.path(), INSTALLATION, previous).unwrap();
        let owner = db.restore(&account()).unwrap();
        db.write(&owner, |tx| {
            tx.execute_batch(
                "INSERT INTO composer_preference(preference,value,write_revision) VALUES (1,1,75),(2,0,74),(3,1,73),(4,5,72);
                 INSERT INTO composer_preference_clock(owner,revision) VALUES (1,76);",
            )
        })
        .unwrap();

        let version52 = &MIGRATIONS[51];
        let failing = MIGRATIONS[..51]
            .iter()
            .map(|row| Migration {
                statements: row.statements,
                objects: row.objects,
            })
            .chain([Migration {
                statements: &[CREATE, "INSERT INTO missing_table VALUES (1)"],
                objects: version52.objects,
            }])
            .collect::<Vec<_>>();
        assert_eq!(
            HistoryDatabase::open_with(dir.path(), INSTALLATION, &failing).err(),
            Some(HistoryError::Storage)
        );
        assert_eq!(
            db.read(&owner, |tx| {
                let state: (i64, i64, i64) = tx.query_row(
                    "SELECT (SELECT count(*) FROM composer_preference),
                        (SELECT revision FROM composer_preference_clock),
                        (SELECT count(*) FROM sqlite_schema WHERE name='composer_recent_schedule')",
                    [],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )?;
                Ok((schema::version(tx)?, state))
            })
            .unwrap(),
            (i64::try_from(version).unwrap(), (4, 76, 0))
        );

        let mut current = open(dir.path());
        assert_eq!(
            saved(&mut current),
            json!({"formattingBarHidden": hidden([Some(true),Some(false),Some(true)]), "emojiTone": "1F3FF"})
        );
        current
            .store_composer_preference(recent(LAST_CHOICE))
            .unwrap();
        current
            .read(|tx| {
                assert_eq!(schema::version(tx)?, MIGRATIONS.len() as i64);
                let plan: String = tx.query_row(
                    &format!("EXPLAIN QUERY PLAN {READ_RECENT_SCHEDULE}"),
                    [],
                    |row| row.get(3),
                )?;
                assert!(
                    plan.contains("SEARCH composer_recent_schedule USING INTEGER PRIMARY KEY"),
                    "{plan}"
                );
                assert_eq!(
                    tx.query_row(
                        "SELECT write_revision FROM composer_recent_schedule",
                        [],
                        |row| row.get::<_, i64>(0)
                    )?,
                    77
                );
                Ok(())
            })
            .unwrap();
        assert_eq!(
            db.read(&owner, |_| Ok(())),
            Err(HistoryError::UnsupportedSchema)
        );
        drop(db);
        drop(current);

        let database = dir.path().join("history").join(filename(INSTALLATION));
        let bytes = std::fs::read(&database).unwrap();
        for prior in [50, 51] {
            assert_eq!(
                HistoryDatabase::open_with(dir.path(), INSTALLATION, &MIGRATIONS[..prior]).err(),
                Some(HistoryError::UnsupportedSchema)
            );
            assert_eq!(std::fs::read(&database).unwrap(), bytes);
        }
        let restored = saved(&mut open(dir.path()));
        assert_eq!(restored["recentSchedule"], json!(LAST_CHOICE));
        assert_eq!(restored["emojiTone"], "1F3FF");
    }
}
