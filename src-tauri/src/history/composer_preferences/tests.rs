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
        (REVISION, "SEARCH composer_preference"),
    ] {
        assert_eq!(
            current
                .read(|tx| {
                    let mut explain = tx.prepare(&format!("EXPLAIN QUERY PLAN {sql}"))?;
                    explain
                        .query_map([], |r| r.get::<_, String>(3))?
                        .collect::<rusqlite::Result<Vec<_>>>()
                })
                .unwrap(),
            [plan]
        );
    }
    drop(current);
    assert_eq!(
        HistoryDatabase::open_with(dir.path(), INSTALLATION, &MIGRATIONS[..42]).err(),
        Some(HistoryError::UnsupportedSchema)
    );
    assert_eq!(saved(&mut open(dir.path()))["emojiTone"], "1F3FC");
}
