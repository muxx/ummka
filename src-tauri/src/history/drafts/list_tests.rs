use super::*;
use crate::history::{
    DirectoryTeam, HistoryDatabase,
    schema::{MIGRATIONS, Migration},
};
use crate::sessions::Account;
use std::path::Path;
use tempfile::tempdir;

const URL: &str = "https://draft-list.example.test/mm";
const USER: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaa";
const ROOM: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbb";
const ROOT: &str = "cccccccccccccccccccccccccc";
const TEAM: &str = "dddddddddddddddddddddddddd";
const OTHER_TEAM: &str = "eeeeeeeeeeeeeeeeeeeeeeeeee";
const PRIVATE: &str = "ffffffffffffffffffffffffff";
const DIRECT: &str = "gggggggggggggggggggggggggg";
const GROUP: &str = "hhhhhhhhhhhhhhhhhhhhhhhhhh";
const ARCHIVED: &str = "iiiiiiiiiiiiiiiiiiiiiiiiii";
const UNKNOWN: &str = "jjjjjjjjjjjjjjjjjjjjjjjjjj";

fn account() -> Account {
    Account::new(URL, USER).unwrap()
}

fn open(path: &Path) -> AccountHistory {
    AccountHistory::open(path, &account()).unwrap()
}

fn seed_teams(tx: &Transaction<'_>) -> rusqlite::Result<()> {
    tx.execute(
        "INSERT INTO team_directory(owner,published) VALUES (1,1)",
        [],
    )?;
    tx.execute(
        "INSERT INTO joined_team(position,team_id,name,display_name)
         VALUES (0,?1,'team','Team'), (1,?2,'other','Other team')",
        [TEAM, OTHER_TEAM],
    )?;
    tx.execute(
        "INSERT INTO sidebar_team(team_id,published) VALUES (?1,1), (?2,1)",
        [TEAM, OTHER_TEAM],
    )?;
    Ok(())
}

fn add_room(
    tx: &Transaction<'_>,
    team: &str,
    channel: &str,
    kind: &str,
    position: i64,
) -> rusqlite::Result<()> {
    tx.execute(
        "INSERT INTO sidebar_channel(team_id,position,channel_id,kind,name,display_name,header,purpose,delete_at,muted)
         VALUES (?1,?2,?3,?4,'room','Room','','',0,0)",
        params![team, position, channel, kind],
    )?;
    Ok(())
}

fn edit(
    history: &mut AccountHistory,
    channel: &str,
    root: Option<&str>,
    base: Option<&str>,
    message: &str,
) -> ComposerDraft {
    let DraftSave::Saved(draft) = history.save_draft(channel, root, base, message).unwrap() else {
        panic!("expected a saved draft");
    };
    draft
}

fn listed(history: &mut AccountHistory, team: &str) -> Vec<String> {
    history
        .read_text_drafts(team)
        .unwrap()
        .into_iter()
        .map(|entry| entry.message)
        .collect()
}

#[test]
fn a_rejoined_channel_lists_only_new_drafts_after_its_sidebar_row_returns() {
    let root = tempdir().unwrap();
    let mut history = open(root.path());
    history
        .write(|tx| {
            seed_teams(tx)?;
            add_room(tx, TEAM, ROOM, "P", 0)
        })
        .unwrap();
    let old = edit(&mut history, ROOM, None, None, "Before leaving");
    let leave = history
        .begin_channel_membership_update(TEAM, ROOM)
        .unwrap()
        .unwrap();
    assert!(
        history
            .finish_channel_membership_update(&leave, false)
            .unwrap()
    );
    let join = history
        .begin_channel_membership_update(TEAM, ROOM)
        .unwrap()
        .unwrap();
    assert!(
        history
            .finish_channel_membership_update(&join, true)
            .unwrap()
    );
    let empty = history.read_draft(ROOM, None).unwrap();
    assert!(empty.message.is_empty());
    assert_ne!(empty.revision, old.revision);
    edit(
        &mut history,
        ROOM,
        None,
        empty.revision.as_deref(),
        "After rejoining",
    );
    assert!(listed(&mut history, TEAM).is_empty());
    history
        .write(|tx| add_room(tx, TEAM, ROOM, "P", 0))
        .unwrap();
    assert_eq!(listed(&mut history, TEAM), ["After rejoining"]);
}

#[test]
fn team_text_list_uses_membership_and_keeps_one_row_per_address() {
    let root = tempdir().unwrap();
    let mut history = open(root.path());
    history
        .write(|tx| {
            seed_teams(tx)?;
            add_room(tx, TEAM, ROOM, "O", 0)?;
            add_room(tx, TEAM, DIRECT, "D", 1)?;
            add_room(tx, TEAM, ARCHIVED, "O", 2)?;
            add_room(tx, OTHER_TEAM, DIRECT, "D", 0)?;
            add_room(tx, OTHER_TEAM, PRIVATE, "P", 1)?;
            add_room(tx, OTHER_TEAM, GROUP, "G", 2)
        })
        .unwrap();
    for (channel, root, text) in [
        (ROOM, None, "  Public\n🐻  "),
        (ROOM, Some(ROOT), "Reply"),
        (DIRECT, None, "Direct"),
        (GROUP, None, "Group"),
        (PRIVATE, None, "Private"),
        (ARCHIVED, None, "Archived"),
        (UNKNOWN, None, "Unknown"),
        (DIRECT, Some(ROOT), ""),
    ] {
        edit(&mut history, channel, root, None, text);
    }
    // Test ties explicitly. The SQLite clock is not a sequence counter.
    history
        .write(|tx| {
            tx.execute(
                "UPDATE composer_draft SET edited_at=200 WHERE message <> ''",
                [],
            )
        })
        .unwrap();
    assert_eq!(
        listed(&mut history, TEAM),
        ["  Public\n🐻  ", "Reply", "Direct", "Group", "Archived"]
    );
    assert!(history.select_team(OTHER_TEAM).unwrap());
    assert_eq!(
        listed(&mut history, OTHER_TEAM),
        ["Private", "Direct", "Group"]
    );
    assert_eq!(listed(&mut history, UNKNOWN), Vec::<String>::new());
    assert_eq!(
        history.read_text_drafts("invalid"),
        Err(HistoryError::InvalidDirectory)
    );

    history
        .write(|tx| {
            tx.execute(
                "UPDATE sidebar_channel SET delete_at=5 WHERE channel_id=?1",
                [ARCHIVED],
            )
        })
        .unwrap();
    assert_eq!(
        listed(&mut history, TEAM),
        ["  Public\n🐻  ", "Reply", "Direct", "Group"]
    );
    assert_eq!(
        history.read_draft(ARCHIVED, None).unwrap().message,
        "Archived"
    );
    let leaving = history
        .begin_channel_membership_update(TEAM, ROOM)
        .unwrap()
        .unwrap();
    assert!(
        history
            .finish_channel_membership_update(&leaving, false)
            .unwrap()
    );
    assert_eq!(listed(&mut history, TEAM), ["Direct", "Group"]);

    let load = history.begin_team_directory_load().unwrap();
    let kept = DirectoryTeam {
        id: TEAM.into(),
        name: "team".into(),
        display_name: "Team".into(),
        preference_rank: None,
        roles: None,
        group_constrained: None,
        last_team_icon_update: None,
    };
    assert!(history.store_team_directory(load, &[kept], None).unwrap());
    assert_eq!(listed(&mut history, TEAM), ["Direct"]);
    assert!(listed(&mut history, OTHER_TEAM).is_empty());
}

#[test]
fn upgrades_filled_databases_without_guessing_time_and_refuses_downgrade() {
    for old_version in [32, 33] {
        check_upgrade_from(old_version);
    }
}

fn check_upgrade_from(old_version: usize) {
    const INTERRUPTED: &[&str] = &[
        MIGRATIONS[33].statements[0],
        MIGRATIONS[33].statements[1],
        "CREATE INDEX broken ON missing(col)",
    ];
    let old_migrations = &MIGRATIONS[..old_version];
    let root = tempdir().unwrap();
    let mut previous = HistoryDatabase::open_with(root.path(), URL, old_migrations).unwrap();
    let owner = previous.restore(&account()).unwrap();
    let revision = "8".repeat(32);
    previous
        .write(&owner, |tx| {
            seed_teams(tx)?;
            add_room(tx, TEAM, ROOM, "O", 0)?;
            add_room(tx, TEAM, DIRECT, "D", 1)?;
            tx.execute(
                "INSERT INTO composer_draft(channel_id,root_id,message,revision,cleared_by_submission)
                 VALUES (?1,'','old room',?4,NULL), (?1,?2,'old reply',?4,NULL), (?3,'','',?4,1)",
                params![ROOM, ROOT, DIRECT, revision],
            )
        })
        .unwrap();

    let broken: Vec<_> = MIGRATIONS[..33]
        .iter()
        .map(|m| Migration {
            statements: m.statements,
            objects: m.objects,
        })
        .chain(std::iter::once(Migration {
            statements: INTERRUPTED,
            objects: MIGRATIONS[33].objects,
        }))
        .collect();
    assert_eq!(
        HistoryDatabase::open_with(root.path(), URL, &broken).err(),
        Some(HistoryError::Storage)
    );
    let reopened = HistoryDatabase::open_with(root.path(), URL, old_migrations).unwrap();
    assert_eq!(reopened.version, i64::try_from(old_version).unwrap());
    drop(reopened);

    let mut upgraded = open(root.path());
    let rows = upgraded.read_text_drafts(TEAM).unwrap();
    assert_eq!(
        rows.iter()
            .map(|row| (row.root_id.as_deref(), row.message.as_str(), row.edited_at))
            .collect::<Vec<_>>(),
        [(None, "old room", None), (Some(ROOT), "old reply", None),]
    );
    let cleared = upgraded.read_draft(DIRECT, None).unwrap();
    assert_eq!(cleared.revision.as_ref(), Some(&revision));
    assert_eq!(cleared.cleared_by_submission, Some(true));
    assert_eq!(
        upgraded
            .read_draft(ROOM, Some(ROOT))
            .unwrap()
            .revision
            .as_ref(),
        Some(&revision)
    );
    assert_eq!(
        edit(&mut upgraded, ROOM, None, Some(&revision), "old room")
            .revision
            .as_ref(),
        Some(&revision)
    );
    assert_eq!(upgraded.read_text_drafts(TEAM).unwrap(), rows);
    edit(
        &mut upgraded,
        ROOM,
        Some(ROOT),
        Some(&revision),
        "changed reply",
    );
    let changed = upgraded.read_text_drafts(TEAM).unwrap();
    assert_eq!(changed[0].root_id.as_deref(), Some(ROOT));
    assert!(changed[0].edited_at.is_some());
    assert_eq!(changed[1].edited_at, None);
    assert_eq!(
        previous.read(&owner, |_| Ok(())).err(),
        Some(HistoryError::UnsupportedSchema)
    );
    assert_eq!(
        HistoryDatabase::open_with(root.path(), URL, old_migrations).err(),
        Some(HistoryError::UnsupportedSchema)
    );
    assert_eq!(open(root.path()).read_text_drafts(TEAM).unwrap(), changed);
}

#[test]
fn competing_writes_and_command_transitions_preserve_the_last_text_edit_time() {
    let root = tempdir().unwrap();
    let mut first = open(root.path());
    let mut second = open(root.path());
    first
        .write(|tx| {
            seed_teams(tx)?;
            add_room(tx, TEAM, ROOM, "O", 0)
        })
        .unwrap();
    let channel = edit(&mut first, ROOM, None, None, "channel draft");
    let thread = edit(&mut second, ROOM, Some(ROOT), None, "/me keeps typing");
    first
        .write(|tx| {
            tx.execute(
                "UPDATE composer_draft SET edited_at=100 WHERE root_id = ''",
                [],
            )?;
            tx.execute(
                "UPDATE composer_draft SET edited_at=90 WHERE root_id <> ''",
                [],
            )
        })
        .unwrap();
    let before = first.read_text_drafts(TEAM).unwrap();
    assert_eq!(
        edit(&mut second, ROOM, Some(ROOT), None, &thread.message),
        thread
    );
    assert_eq!(
        second
            .save_draft(ROOM, None, None, "competing edit")
            .unwrap(),
        DraftSave::Conflict(first.read_draft(ROOM, None).unwrap())
    );
    let mut revision = thread.revision.unwrap();
    for action in [
        DraftCommandAction::Start,
        DraftCommandAction::Restart,
        DraftCommandAction::Release,
        DraftCommandAction::Start,
    ] {
        let DraftSave::Saved(draft) = second
            .transition_draft_command(ROOM, Some(ROOT), &revision, action)
            .unwrap()
        else {
            panic!("expected a command transition");
        };
        let next = draft.revision.unwrap();
        assert_ne!(next, revision);
        revision = next;
        assert_eq!(first.read_text_drafts(TEAM).unwrap(), before);
    }
    let DraftSave::Saved(finished) = second
        .transition_draft_command(ROOM, Some(ROOT), &revision, DraftCommandAction::Complete)
        .unwrap()
    else {
        panic!("expected command completion");
    };
    assert_eq!(finished.cleared_by_submission, Some(true));
    assert_eq!(first.read_text_drafts(TEAM).unwrap(), before[..1]);
    let later = edit(
        &mut second,
        ROOM,
        None,
        channel.revision.as_deref(),
        "latest",
    );
    let visible = first.read_text_drafts(TEAM).unwrap();
    assert_eq!(visible[0].message, later.message);
    assert!(visible[0].edited_at.unwrap() > 100);

    HistoryDatabase::purge_account(root.path(), &account()).unwrap();
    assert_eq!(first.read_text_drafts(TEAM), Err(HistoryError::StaleOwner));
    assert_eq!(second.read_text_drafts(TEAM), Err(HistoryError::StaleOwner));
}

#[test]
fn populated_text_list_seeks_membership_and_reads_drafts_in_index_order() {
    let root = tempdir().unwrap();
    let mut history = open(root.path());
    history.write(|tx| {
        seed_teams(tx)?;
        tx.execute(
            "WITH RECURSIVE n(value) AS (VALUES (1) UNION ALL SELECT value+1 FROM n WHERE value < 5000)
             INSERT INTO sidebar_channel(team_id,position,channel_id,kind,name,display_name,header,purpose,delete_at,muted)
             SELECT ?1, value, printf('%026d',value), CASE WHEN value % 4 = 0 THEN 'D' ELSE 'O' END, 'a','A','','',0,0 FROM n
             UNION ALL
             SELECT ?2, value,
                 CASE WHEN value % 4 = 0 THEN printf('%026d',value) ELSE printf('s%025d',value) END,
                 CASE value % 4 WHEN 0 THEN 'D' WHEN 2 THEN 'G' ELSE 'P' END, 'b','B','','',0,0 FROM n",
            [TEAM, OTHER_TEAM],
        )?;
        tx.execute(
            "WITH RECURSIVE n(value) AS (VALUES (1) UNION ALL SELECT value+1 FROM n WHERE value < 5000)
             INSERT INTO composer_draft(channel_id,root_id,message,revision,edited_at)
             SELECT printf('%026d',value), '', CASE WHEN value % 4 = 1 THEN '' ELSE 'room draft' END,
                 lower(hex(randomblob(16))), CASE WHEN value % 4 <> 1 THEN value END FROM n
             UNION ALL
             SELECT printf('s%025d',value), '', CASE WHEN value % 4 = 2 THEN 'other draft' ELSE '' END,
                 lower(hex(randomblob(16))), CASE WHEN value % 4 = 2 THEN value END FROM n
             UNION ALL
             SELECT printf('z%025d',value), '', 'no membership', lower(hex(randomblob(16))), value FROM n",
            [],
        )?;
        let explain = || {
            tx.prepare(&format!("EXPLAIN QUERY PLAN {LIST_TEXT_DRAFTS}"))?
                .query_map([TEAM], |row| row.get::<_, String>(3))?
                .collect::<rusqlite::Result<Vec<_>>>()
        };
        let fresh = explain()?;
        let candidate_json = serde_json::json!([format!("{:026}", 5000), format!("s{:025}", 2), format!("z{:025}", 1)]).to_string();
        let explain_files = || {
            tx.prepare(&format!("EXPLAIN QUERY PLAN {FILE_DRAFT_CHANNELS}"))?
                .query_map([TEAM, &candidate_json], |row| row.get::<_, String>(3))?
                .collect::<rusqlite::Result<Vec<_>>>()
        };
        let fresh_files = explain_files()?;
        tx.execute_batch("ANALYZE")?;
        let analyzed = explain()?;
        for (label, plan) in [("fresh", fresh), ("analyzed", analyzed)] {
            println!("{label}: {}", plan.join("\n"));
            assert!(plan.iter().any(|step| step.contains("USING INDEX composer_draft_visible_order")));
            assert!(plan.iter().any(|step| step.contains("USING INDEX sidebar_active_direct_by_channel (channel_id=?")));
            assert!(plan.iter().any(|step| step.contains("(team_id=? AND channel_id=?)")));
            assert!(!plan.iter().any(|step| step.contains("TEMP B-TREE")));
        }
        for (label, plan) in [("file fresh", fresh_files), ("file analyzed", explain_files()?)] {
            println!("{label}: {}", plan.join("\n"));
            assert!(plan.iter().any(|step| step.contains("SCAN json_each VIRTUAL TABLE")));
            assert!(plan.iter().any(|step| step.contains("USING PRIMARY KEY (channel_id=?)")));
            assert!(plan.iter().any(|step| step.contains("USING INDEX sidebar_active_direct_by_channel (channel_id=?")));
            assert!(plan.iter().any(|step| step.contains("(team_id=? AND channel_id=?)")));
            assert!(!plan.iter().any(|step| step.contains("composer_draft")));
            assert!(!plan.iter().any(|step| step.contains("TEMP B-TREE")));
        }
        let candidates = file_draft_channels(tx, TEAM, &candidate_json)?;
        assert_eq!(candidates.len(), 3);
        assert_eq!(candidates.values().filter(|(_, visible)| *visible).count(), 2);
        Ok(())
    }).unwrap();
    let list = history.read_text_drafts(TEAM).unwrap();
    assert_eq!(list.len(), 5000);
    assert_eq!(list[0].edited_at, Some(5000));
    assert!(!list.iter().any(|draft| draft.message == "no membership"));
}
