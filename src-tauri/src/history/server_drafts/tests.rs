use super::*;
use crate::{
    history::{
        ComposerDraft, DirectoryTeam, DraftCommandAction, DraftSave, HistoryDatabase, StagePost,
        schema::{MIGRATIONS, Migration},
    },
    sessions::Account,
};
use std::{path::Path, process::Command, time::Instant};
use tempfile::tempdir;

const URL: &str = "https://server-drafts.example.test/mm";
const USER: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaa";
const TEAM: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbb";
const OTHER: &str = "cccccccccccccccccccccccccc";
const EMPTY: &str = "dddddddddddddddddddddddddd";
const ROOM: &str = "eeeeeeeeeeeeeeeeeeeeeeeeee";
const PRIVATE: &str = "ffffffffffffffffffffffffff";
const DIRECT: &str = "gggggggggggggggggggggggggg";
const GROUP: &str = "hhhhhhhhhhhhhhhhhhhhhhhhhh";
const ROOT: &str = "iiiiiiiiiiiiiiiiiiiiiiiiii";
const FILE: &str = "jjjjjjjjjjjjjjjjjjjjjjjjjj";

fn account() -> Account {
    Account::new(URL, USER).unwrap()
}

fn open(root: &Path) -> AccountHistory {
    AccountHistory::open(root, &account()).unwrap()
}

fn room(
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

fn seed(view: &mut AccountHistory) {
    view.write(|tx| {
        tx.execute(
            "INSERT INTO team_directory(owner,published) VALUES (1,1)",
            [],
        )?;
        tx.execute(
            "INSERT INTO joined_team(position,team_id,name,display_name)
             VALUES (0,?1,'a','A'), (1,?2,'b','B'), (2,?3,'c','C')",
            [TEAM, OTHER, EMPTY],
        )?;
        tx.execute(
            "INSERT INTO sidebar_team(team_id,published) VALUES (?1,1), (?2,1), (?3,1)",
            [TEAM, OTHER, EMPTY],
        )?;
        room(tx, TEAM, ROOM, "O", 0)?;
        room(tx, TEAM, DIRECT, "D", 1)?;
        room(tx, OTHER, PRIVATE, "P", 0)?;
        room(tx, OTHER, DIRECT, "D", 1)?;
        room(tx, OTHER, GROUP, "G", 2)
    })
    .unwrap();
}

fn draft(channel: &str, root: Option<&str>, update_at: i64, message: &str) -> ServerDraft {
    serde_json::from_value(serde_json::json!({
        "userId": USER, "channelId": channel, "rootId": root, "message": message,
        "createAt": 100, "updateAt": update_at, "deleteAt": 0, "type": "custom_proof",
        "props": {"items":[0, false, null]},
        "fileIds":[FILE], "metadata": {"files":[{"id": FILE, "name": "demo.txt", "size": 30}]},
        "priority": {"priority":"important", "requestedAck":false}
    }))
    .unwrap()
}

fn begin(view: &mut AccountHistory, team: &str) -> ServerDraftLoad {
    view.begin_server_draft_load(team).unwrap().unwrap()
}

fn publish(view: &mut AccountHistory, load: ServerDraftLoad, drafts: Vec<ServerDraft>) {
    assert!(
        view.publish_server_drafts(load, ServerDraftPublication::Available { drafts }, || false)
            .unwrap()
    );
}

fn read(view: &mut AccountHistory, team: &str) -> StoredServerDrafts {
    view.read_server_drafts(team, None).unwrap()
}

fn saved(save: DraftSave) -> ComposerDraft {
    let DraftSave::Saved(draft) = save else {
        panic!("draft save failed")
    };
    draft
}

#[test]
fn signed_snapshot_survives_a_cold_process_and_scope_is_independent_of_ordering() {
    let dir = tempdir().unwrap();
    let mut a = open(dir.path());
    let mut b = open(dir.path());
    seed(&mut a);
    assert_eq!(read(&mut a, EMPTY), StoredServerDrafts::Unloaded);
    let old = begin(&mut a, TEAM);
    let current = begin(&mut b, OTHER);
    publish(
        &mut b,
        current,
        vec![
            draft(GROUP, None, 300, "Group in B"),
            draft(PRIVATE, None, 205, "Private in B"),
        ],
    );
    publish(
        &mut a,
        old,
        vec![
            draft(ROOM, Some(ROOT), 500, "Reply in A"),
            draft(ROOM, None, 203, "Channel in A"),
            draft(DIRECT, None, 700, "Older request cannot recreate this"),
            draft(GROUP, None, 600, "Older request cannot replace this"),
            draft(PRIVATE, None, 699, "Out of scope"),
        ],
    );
    assert_eq!(
        a.read_server_drafts(TEAM, Some((ROOM, Some(ROOT))))
            .unwrap(),
        StoredServerDrafts::Available {
            drafts: vec![draft(ROOM, Some(ROOT), 500, "Reply in A")]
        }
    );
    assert_eq!(
        read(&mut a, TEAM),
        StoredServerDrafts::Available {
            drafts: vec![
                draft(ROOM, Some(ROOT), 500, "Reply in A"),
                draft(GROUP, None, 300, "Group in B"),
                draft(ROOM, None, 203, "Channel in A"),
            ]
        }
    );
    assert_eq!(
        read(&mut a, OTHER),
        StoredServerDrafts::Available {
            drafts: vec![
                draft(GROUP, None, 300, "Group in B"),
                draft(PRIVATE, None, 205, "Private in B"),
            ]
        }
    );
    // Reflect a successful repeated response and verify its original timestamps.
    let refreshed = begin(&mut a, TEAM);
    publish(
        &mut a,
        refreshed,
        vec![
            draft(ROOM, Some(ROOT), 500, "Reply in A"),
            draft(ROOM, None, 203, "Channel in A"),
            draft(GROUP, None, 300, "Group in B"),
        ],
    );
    drop(a);
    drop(b);
    let output = Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "history::server_drafts::tests::cold_reader",
            "--nocapture",
        ])
        .env("UMMKA_STORED_DRAFT_CHILD", dir.path())
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stdout)
    );
    assert!(String::from_utf8_lossy(&output.stdout).contains("cold SQLite owner read confirmed"));
}

#[test]
fn cold_reader() {
    let Some(root) = std::env::var_os("UMMKA_STORED_DRAFT_CHILD") else {
        return;
    };
    let mut view = open(Path::new(&root));
    assert_eq!(read(&mut view, EMPTY), StoredServerDrafts::Unloaded);
    assert_eq!(
        read(&mut view, TEAM),
        StoredServerDrafts::Available {
            drafts: vec![
                draft(ROOM, Some(ROOT), 500, "Reply in A"),
                draft(GROUP, None, 300, "Group in B"),
                draft(ROOM, None, 203, "Channel in A"),
            ]
        }
    );
    assert_eq!(
        read(&mut view, OTHER),
        StoredServerDrafts::Available {
            drafts: vec![
                draft(GROUP, None, 300, "Group in B"),
                draft(PRIVATE, None, 205, "Private in B"),
            ]
        }
    );
    println!("cold SQLite owner read confirmed");
}

#[test]
fn refusals_cancelled_reads_and_disabled_snapshots_have_distinct_effects() {
    let dir = tempdir().unwrap();
    let mut a = open(dir.path());
    let mut b = open(dir.path());
    seed(&mut a);
    let load = begin(&mut a, TEAM);
    publish(
        &mut a,
        load,
        vec![
            draft(ROOM, None, 200, "Public"),
            draft(DIRECT, None, 200, "Shared"),
        ],
    );
    let load = begin(&mut b, OTHER);
    publish(&mut b, load, vec![draft(DIRECT, None, 200, "Shared")]);
    let load = begin(&mut a, TEAM);
    assert!(
        a.publish_server_drafts(load, ServerDraftPublication::Forbidden, || false)
            .unwrap()
    );
    assert_eq!(read(&mut a, TEAM), StoredServerDrafts::Forbidden);
    assert_eq!(
        a.read_server_drafts(TEAM, Some((DIRECT, None))).unwrap(),
        StoredServerDrafts::Forbidden
    );
    assert_eq!(
        read(&mut b, OTHER),
        StoredServerDrafts::Available {
            drafts: vec![draft(DIRECT, None, 200, "Shared")]
        }
    );
    let load = begin(&mut b, OTHER);
    assert!(
        !b.publish_server_drafts(
            load,
            ServerDraftPublication::Available { drafts: vec![] },
            || true
        )
        .unwrap()
    );
    assert_eq!(
        read(&mut b, OTHER),
        StoredServerDrafts::Available {
            drafts: vec![draft(DIRECT, None, 200, "Shared")]
        }
    );
    // An older policy reply cannot invalidate more recent accepted reads.
    let late_disable = begin(&mut a, TEAM);
    let load = begin(&mut b, OTHER);
    publish(&mut b, load, vec![]);
    assert!(
        !a.publish_server_drafts(
            late_disable,
            ServerDraftPublication::Disabled {
                scope: DisabledScope::Installation
            },
            || false
        )
        .unwrap()
    );
    assert_eq!(
        read(&mut b, OTHER),
        StoredServerDrafts::Available { drafts: vec![] }
    );
    assert_eq!(read(&mut b, EMPTY), StoredServerDrafts::Unloaded);

    let disable = begin(&mut a, TEAM);
    let pending = begin(&mut b, OTHER);
    assert!(
        a.publish_server_drafts(
            disable,
            ServerDraftPublication::Disabled {
                scope: DisabledScope::User
            },
            || false
        )
        .unwrap()
    );
    assert!(
        !b.publish_server_drafts(
            pending,
            ServerDraftPublication::Available {
                drafts: vec![draft(DIRECT, None, 900, "Retired")]
            },
            || false
        )
        .unwrap()
    );
    assert_eq!(
        read(&mut b, OTHER),
        StoredServerDrafts::Disabled {
            scope: DisabledScope::User
        }
    );
    assert_eq!(
        b.read(
            |tx| tx.query_row("SELECT count(*) FROM server_draft", [], |r| r
                .get::<_, u32>(0))
        )
        .unwrap(),
        0
    );
    let load = begin(&mut b, OTHER);
    publish(&mut b, load, vec![draft(GROUP, None, 900, "Enabled again")]);
    assert_eq!(
        read(&mut b, OTHER),
        StoredServerDrafts::Available {
            drafts: vec![draft(GROUP, None, 900, "Enabled again")]
        }
    );
    assert_eq!(read(&mut a, TEAM), StoredServerDrafts::Unloaded);
}

#[test]
fn late_reply_respects_rejoin_and_preserves_local_clear_staging_and_command() {
    let dir = tempdir().unwrap();
    let mut a = open(dir.path());
    let mut b = open(dir.path());
    seed(&mut a);
    let load = begin(&mut a, TEAM);
    publish(
        &mut a,
        load,
        vec![draft(ROOM, None, 200, "Earlier generation")],
    );
    let delayed = begin(&mut a, TEAM);
    for member in [false, true] {
        let update = b
            .begin_channel_membership_update(TEAM, ROOM)
            .unwrap()
            .unwrap();
        assert!(b.finish_channel_membership_update(&update, member).unwrap());
    }
    b.write(|tx| room(tx, TEAM, ROOM, "O", 0)).unwrap();
    let empty_room = b.read_draft(ROOM, None).unwrap();
    let saved_room = saved(
        b.save_draft(ROOM, None, empty_room.revision.as_deref(), "Keep local")
            .unwrap(),
    );
    let cleared = saved(
        b.save_draft(ROOM, None, saved_room.revision.as_deref(), "")
            .unwrap(),
    );
    let staged = saved(b.save_draft(DIRECT, None, None, "Staged text").unwrap());
    let StagePost::Created {
        draft: finished, ..
    } = b
        .stage_post(DIRECT, None, staged.revision.as_deref().unwrap())
        .unwrap()
    else {
        panic!("expected staging")
    };
    let local_thread = b.read_draft(ROOM, Some(ROOT)).unwrap();
    let command = saved(
        b.save_draft(ROOM, Some(ROOT), local_thread.revision.as_deref(), "/check")
            .unwrap(),
    );
    let pending = saved(
        b.transition_draft_command(
            ROOM,
            Some(ROOT),
            command.revision.as_deref().unwrap(),
            DraftCommandAction::Start,
        )
        .unwrap(),
    );
    assert!(pending.command_pending);
    publish(
        &mut a,
        delayed,
        vec![
            draft(ROOM, None, 901, "A deleted generation"),
            draft(ROOM, Some(ROOT), 902, "Does not touch command"),
            draft(DIRECT, None, 903, "Does not restore composer"),
        ],
    );
    assert_eq!(
        read(&mut a, TEAM),
        StoredServerDrafts::Available {
            drafts: vec![draft(DIRECT, None, 903, "Does not restore composer")]
        }
    );
    assert_eq!(b.read_draft(ROOM, None).unwrap(), cleared);
    assert_eq!(b.read_draft(DIRECT, None).unwrap(), finished);
    assert_eq!(b.read_draft(ROOM, Some(ROOT)).unwrap(), pending);
    let fresh = begin(&mut a, TEAM);
    publish(
        &mut a,
        fresh,
        vec![draft(ROOM, None, 904, "New membership")],
    );
    assert_eq!(
        read(&mut a, TEAM),
        StoredServerDrafts::Available {
            drafts: vec![draft(ROOM, None, 904, "New membership")]
        }
    );

    let old_team = begin(&mut a, TEAM);
    for ids in [&[OTHER][..], &[TEAM, OTHER][..]] {
        let directory = b.begin_team_directory_load().unwrap();
        let current = ids
            .iter()
            .map(|id| DirectoryTeam {
                id: id.to_string(),
                name: id.to_string(),
                display_name: id.to_string(),
                preference_rank: None,
                roles: None,
                group_constrained: None,
                last_team_icon_update: None,
            })
            .collect::<Vec<_>>();
        assert!(b.store_team_directory(directory, &current, None).unwrap());
    }
    assert!(
        !a.publish_server_drafts(
            old_team,
            ServerDraftPublication::Available { drafts: vec![] },
            || false
        )
        .unwrap()
    );
    assert_eq!(read(&mut a, TEAM), StoredServerDrafts::Unloaded);
}

#[test]
fn malformed_publication_and_write_failure_leave_the_previous_complete_snapshot() {
    let dir = tempdir().unwrap();
    let mut view = open(dir.path());
    seed(&mut view);
    let load = begin(&mut view, TEAM);
    publish(&mut view, load, vec![draft(ROOM, None, 200, "Retained")]);
    let load = begin(&mut view, TEAM);
    assert_eq!(
        view.publish_server_drafts(
            load,
            ServerDraftPublication::Available {
                drafts: vec![
                    draft(ROOM, None, 300, "Duplicate one"),
                    draft(ROOM, None, 301, "Duplicate two")
                ]
            },
            || false
        ),
        Err(HistoryError::InvalidDraft)
    );
    view.write(|tx| tx.execute_batch("CREATE TEMP TRIGGER refuse_draft BEFORE INSERT ON server_draft BEGIN SELECT RAISE(ABORT,'fixture disk failure'); END;")).unwrap();
    let load = begin(&mut view, TEAM);
    assert_eq!(
        view.publish_server_drafts(
            load,
            ServerDraftPublication::Available {
                drafts: vec![draft(ROOM, None, 300, "Failed write")]
            },
            || false
        ),
        Err(HistoryError::Storage)
    );
    assert_eq!(
        read(&mut view, TEAM),
        StoredServerDrafts::Available {
            drafts: vec![draft(ROOM, None, 200, "Retained")]
        }
    );
}

#[test]
fn populated_upgrade_rolls_back_and_logout_reclaims_server_drafts() {
    let dir = tempdir().unwrap();
    let prior = &MIGRATIONS[..34];
    let mut old = HistoryDatabase::open_with(dir.path(), URL, prior).unwrap();
    let owner = old.restore(&account()).unwrap();
    old.write(&owner, |tx| {
        tx.execute("INSERT INTO composer_draft (channel_id,root_id,message,revision,cleared_by_submission,edited_at)
            VALUES (?1,'','kept', lower(hex(randomblob(16))),NULL,100),
                   (?1,?2,'', lower(hex(randomblob(16))),1,NULL)", [ROOM,ROOT])?;
        Ok(())
    }).unwrap();
    const INCOMPLETE: &[&str] = &[
        MIGRATIONS[34].statements[0],
        "CREATE INDEX abort_migration ON missing_server_draft(updated)",
    ];
    let mut interrupted = prior
        .iter()
        .map(|migration| Migration {
            statements: migration.statements,
            objects: migration.objects,
        })
        .collect::<Vec<_>>();
    interrupted.push(Migration {
        statements: INCOMPLETE,
        objects: MIGRATIONS[34].objects,
    });
    assert!(matches!(
        HistoryDatabase::open_with(dir.path(), URL, &interrupted),
        Err(HistoryError::Storage)
    ));
    old.read(&owner, |tx| {
        assert_eq!(
            tx.query_row("SELECT count(*) FROM composer_draft", [], |r| r
                .get::<_, i64>(0))?,
            2
        );
        assert_eq!(
            tx.query_row(
                "SELECT count(*) FROM sqlite_schema WHERE name='server_draft'",
                [],
                |r| r.get::<_, i64>(0)
            )?,
            0
        );
        Ok(())
    })
    .unwrap();
    let mut view = open(dir.path());
    seed(&mut view);
    assert_eq!(view.read_draft(ROOM, None).unwrap().message, "kept");
    assert_eq!(
        view.read_draft(ROOM, Some(ROOT))
            .unwrap()
            .cleared_by_submission,
        Some(true)
    );
    assert!(matches!(
        HistoryDatabase::open_with(dir.path(), URL, prior),
        Err(HistoryError::UnsupportedSchema)
    ));
    let load = begin(&mut view, TEAM);
    publish(
        &mut view,
        load,
        vec![draft(ROOM, None, 200, "Private server copy")],
    );
    let stale = begin(&mut view, TEAM);
    view.database.new_login(&account()).unwrap();
    assert_eq!(
        view.publish_server_drafts(
            stale,
            ServerDraftPublication::Disabled {
                scope: DisabledScope::User
            },
            || false
        ),
        Err(HistoryError::StaleOwner)
    );
    let mut view = open(dir.path());
    assert_eq!(
        read(&mut view, TEAM),
        StoredServerDrafts::Available {
            drafts: vec![draft(ROOM, None, 200, "Private server copy")]
        }
    );
    HistoryDatabase::purge_account(dir.path(), &account()).unwrap();
    assert_eq!(
        view.read_server_drafts(TEAM, None),
        Err(HistoryError::StaleOwner)
    );
    let another = Account::new(URL, FILE).unwrap();
    let mut next = AccountHistory::open(dir.path(), &another).unwrap();
    next.read(|tx| {
        for table in ["server_draft", "server_draft_state", "server_draft_team"] {
            assert_eq!(
                tx.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r
                    .get::<_, u32>(0))?,
                0
            );
        }
        Ok(())
    })
    .unwrap();
}

#[test]
fn two_scopes_merge_in_index_order_on_five_thousand_large_drafts() {
    let dir = tempdir().unwrap();
    let mut view = open(dir.path());
    seed(&mut view);
    let other = begin(&mut view, OTHER);
    publish(
        &mut view,
        other,
        vec![draft(PRIVATE, None, 7000, "Out of scope")],
    );

    let message = "A representative longer draft from a shared Mattermost channel. ".repeat(120);
    let snapshot: Vec<_> = (0..2500)
        .flat_map(|i| {
            let root = format!("{i:026}");
            let root = (i != 0).then_some(root.as_str());
            let shared = if i % 2 == 0 { DIRECT } else { GROUP };
            [
                draft(ROOM, root, 100 + i / 3, &message),
                draft(shared, root, 100 + i / 3, &message),
            ]
        })
        .collect();
    let key = |draft: &ServerDraft| {
        (
            std::cmp::Reverse(draft.update_at),
            draft.channel_id.clone(),
            draft.root_id.clone(),
        )
    };
    let mut expected: Vec<_> = snapshot.iter().map(key).collect();
    expected.sort_unstable();

    let load = begin(&mut view, TEAM);
    let started = Instant::now();
    publish(&mut view, load, snapshot);
    println!("5000 rows published in {:?}", started.elapsed());
    let started = Instant::now();
    let StoredServerDrafts::Available { drafts } = read(&mut view, TEAM) else {
        panic!("unavailable scope");
    };
    println!("5000 team and shared rows read in {:?}", started.elapsed());
    assert_eq!(drafts.iter().map(key).collect::<Vec<_>>(), expected);
    assert_eq!(
        view.read_server_drafts(TEAM, Some((ROOM, None))).unwrap(),
        StoredServerDrafts::Available {
            drafts: vec![draft(ROOM, None, 100, &message)]
        }
    );

    view.read(|tx| {
        let plan = tx
            .prepare(&format!("EXPLAIN QUERY PLAN {ORDERED}"))?
            .query_map([TEAM], |row| row.get::<_, String>(3))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        println!("{plan:?}");
        assert!(plan.iter().any(|step| step == "MERGE (UNION ALL)"), "{plan:?}");
        assert_eq!(
            plan.iter()
                .filter(|step| step.starts_with("SEARCH draft USING INDEX server_draft_scope_order"))
                .count(),
            2,
            "{plan:?}"
        );
        assert!(
            !plan.iter().any(|step| step.starts_with("USE TEMP B-TREE") || step == "SCAN draft"),
            "{plan:?}"
        );

        let point_plan = tx
            .prepare(&format!("EXPLAIN QUERY PLAN {ADDRESSED}"))?
            .query_map([TEAM, ROOM, ""], |row| row.get::<_, String>(3))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        println!("{point_plan:?}");
        assert!(
            point_plan.iter().any(|step| step.starts_with("SEARCH draft USING PRIMARY KEY")),
            "{point_plan:?}"
        );
        Ok(())
    })
    .unwrap();
}

fn check_team_forbidden_and_account_disablement(denial_completes_first: bool) {
    let dir = tempdir().unwrap();
    let mut a = open(dir.path());
    let mut b = open(dir.path());
    seed(&mut a);
    let stored = begin(&mut a, TEAM);
    publish(
        &mut a,
        stored,
        vec![
            draft(ROOM, None, 200, "Own"),
            draft(DIRECT, None, 201, "Shared"),
        ],
    );
    let disabling = begin(&mut a, TEAM);
    let mut denying = Some(begin(&mut b, OTHER));
    let still_in_flight = begin(&mut b, EMPTY);

    if denial_completes_first {
        assert!(
            b.publish_server_drafts(
                denying.take().unwrap(),
                ServerDraftPublication::Forbidden,
                || false
            )
            .unwrap()
        );
        assert_eq!(read(&mut b, OTHER), StoredServerDrafts::Forbidden);
        assert!(
            matches!(read(&mut a, TEAM), StoredServerDrafts::Available { drafts } if drafts.len() == 2)
        );
    }
    assert!(
        a.publish_server_drafts(
            disabling,
            ServerDraftPublication::Disabled {
                scope: DisabledScope::Installation
            },
            || false
        )
        .unwrap(),
        "the 501 must apply even when a newer-started team's 403 completed first"
    );

    if !denial_completes_first {
        let denial_result = b
            .publish_server_drafts(
                denying.take().unwrap(),
                ServerDraftPublication::Forbidden,
                || false,
            )
            .unwrap();
        assert!(
            !denial_result,
            "disablement must invalidate the in-flight team ticket"
        );
    }
    assert!(
        !b.publish_server_drafts(
            still_in_flight,
            ServerDraftPublication::Available {
                drafts: vec![draft(DIRECT, None, 300, "Unusable")]
            },
            || false
        )
        .unwrap()
    );

    let denied_after_disable = begin(&mut b, OTHER);
    assert!(
        b.publish_server_drafts(
            denied_after_disable,
            ServerDraftPublication::Forbidden,
            || false
        )
        .unwrap()
    );
    assert_eq!(
        read(&mut b, OTHER),
        StoredServerDrafts::Disabled {
            scope: DisabledScope::Installation
        }
    );
    assert_eq!(
        read(&mut a, TEAM),
        StoredServerDrafts::Disabled {
            scope: DisabledScope::Installation
        }
    );
    assert_eq!(
        b.read(
            |tx| tx.query_row("SELECT count(*) FROM server_draft", [], |row| row
                .get::<_, u32>(0))
        )
        .unwrap(),
        0
    );

    let accepted = begin(&mut a, TEAM);
    publish(
        &mut a,
        accepted,
        vec![draft(DIRECT, None, 400, "New availability")],
    );
    assert_eq!(
        read(&mut a, TEAM),
        StoredServerDrafts::Available {
            drafts: vec![draft(DIRECT, None, 400, "New availability")]
        }
    );
    assert_eq!(read(&mut b, OTHER), StoredServerDrafts::Forbidden);
}

#[test]
fn followup_team_forbidden_cannot_preempt_account_disablement() {
    check_team_forbidden_and_account_disablement(true);
}

#[test]
fn followup_team_forbidden_cannot_erase_account_disablement() {
    check_team_forbidden_and_account_disablement(false);
}

#[test]
fn followup_cancel_before_commit_rolls_back_sqlite_rows_and_scope_changes() {
    let dir = tempdir().unwrap();
    let mut a = open(dir.path());
    let mut b = open(dir.path());
    seed(&mut a);
    let baseline = begin(&mut a, TEAM);
    publish(
        &mut a,
        baseline,
        vec![
            draft(ROOM, None, 200, "Keep team"),
            draft(DIRECT, None, 201, "Keep shared"),
        ],
    );
    let old_rows = read(&mut b, TEAM);
    let independent = begin(&mut b, OTHER);
    let large_message = "Local cancellation proof. ".repeat(250);

    for attempted in [
        ServerDraftPublication::Available {
            drafts: (0..128)
                .map(|i| draft(ROOM, Some(&format!("{i:026}")), 500 + i, &large_message))
                .collect(),
        },
        ServerDraftPublication::Forbidden,
        ServerDraftPublication::Disabled {
            scope: DisabledScope::User,
        },
    ] {
        let load = begin(&mut a, TEAM);
        let mut checks = 0;
        assert!(
            !a.publish_server_drafts(load, attempted, || {
                checks += 1;
                checks == 2
            })
            .unwrap(),
            "cancellation at the final commit boundary must stop publication"
        );
        assert_eq!(checks, 2);
        assert_eq!(read(&mut b, TEAM), old_rows);
    }

    publish(
        &mut b,
        independent,
        vec![draft(
            PRIVATE,
            None,
            600,
            "Other scope still owns its ticket",
        )],
    );
    assert_eq!(
        read(&mut a, OTHER),
        StoredServerDrafts::Available {
            drafts: vec![draft(
                PRIVATE,
                None,
                600,
                "Other scope still owns its ticket"
            )]
        }
    );
}

mod working;
