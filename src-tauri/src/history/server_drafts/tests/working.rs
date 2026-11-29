use super::*;
use crate::history::working_drafts::{
    WorkingDraftFiles, working_address_visible, working_draft, working_drafts,
};
use serde_json::{Value, json};

const SECOND_ROOT: &str = "rrrrrrrrrrrrrrrrrrrrrrrrrr";
const OTHER_FILE: &str = "ssssssssssssssssssssssssss";

fn projected(
    view: &mut AccountHistory,
    team: &str,
    channel: &str,
    root: Option<&str>,
    files: WorkingDraftFiles,
) -> (Value, Option<Value>) {
    view.read(|tx| {
        let state = state(tx, team)?;
        let detail = working_address_visible(tx, team, channel)?
            .then(|| working_draft(tx, team, channel, root, &files, state))
            .transpose()?;
        let summaries = working_drafts(
            tx,
            team,
            [((channel.to_owned(), root.map(str::to_owned)), files)]
                .into_iter()
                .filter(|(_, selection)| selection.count != 0),
            state,
        )?;
        let detail = serde_json::to_value(detail).unwrap();
        let wanted = serde_json::to_value(summaries)
            .unwrap()
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["channelId"] == channel && row["rootId"] == json!(root))
            .cloned();
        if let Some(row) = wanted.as_ref() {
            assert_eq!(detail["origin"], row["origin"]);
            assert_eq!(
                !detail["serverDraft"].is_null() && detail["origin"] != "server",
                !row["serverAlternative"].is_null()
            );
        }
        Ok((detail, wanted))
    })
    .unwrap()
}

fn address(view: &mut AccountHistory, channel: &str, root: Option<&str>) -> (Value, Option<Value>) {
    projected(view, TEAM, channel, root, WorkingDraftFiles::default())
}

fn plain(channel: &str, root: Option<&str>, updated: i64, message: &str) -> ServerDraft {
    ServerDraft {
        r#type: None,
        props: None,
        metadata: None,
        priority: None,
        file_ids: Vec::new(),
        ..draft(channel, root, updated, message)
    }
}

fn stage(view: &mut AccountHistory, root: Option<&str>, message: &str) -> Value {
    let current = saved(view.save_draft(ROOM, root, None, message).unwrap());
    let StagePost::Created { post, .. } = view
        .stage_post_with_files(
            ROOM,
            root,
            current.revision.as_deref(),
            &[crate::rest::file_upload::UploadedFile {
                id: OTHER_FILE.into(),
                name: "selected.txt".into(),
                size: 17,
            }],
        )
        .unwrap()
    else {
        panic!("claim must stage");
    };
    serde_json::to_value(post).unwrap()
}

#[test]
fn known_clear_survives_late_and_repeated_remote_snapshots_without_touching_pending() {
    let dir = tempdir().unwrap();
    let mut a = open(dir.path());
    let mut b = open(dir.path());
    seed(&mut a);
    let prior = begin(&mut a, TEAM);
    let mut original = plain(ROOM, Some(ROOT), 200, "Already sent");
    original.file_ids = vec![OTHER_FILE.into()];
    let saved_remote = serde_json::to_value(&original).unwrap();
    publish(&mut a, prior, vec![original]);

    let late = begin(&mut a, TEAM);
    let pending = stage(&mut b, Some(ROOT), "Already sent");
    let unknown = stage(&mut b, Some(SECOND_ROOT), "May be an old replica");
    let (details, summary) = address(&mut b, ROOM, Some(ROOT));
    assert_eq!(details["origin"], "empty");
    assert!(details["serverDraft"].is_null());
    assert!(summary.is_none());

    let mut replay = saved_remote.clone();
    replay["metadata"] = json!({"files":[{"id":OTHER_FILE,"name":"incomplete now.txt","size":79}]});
    replay["type"] = json!("");
    replay["props"] = json!({});
    replay["priority"] = json!({});
    replay["updateAt"] = json!(999);
    publish(
        &mut a,
        late,
        vec![
            serde_json::from_value(replay.clone()).unwrap(),
            draft(ROOM, Some(SECOND_ROOT), 200, "May be an old replica"),
        ],
    );
    let (details, summary) = address(&mut b, ROOM, Some(ROOT));
    assert!(details["serverDraft"].is_null());
    assert!(summary.is_none());
    let (details, summary) = address(&mut b, ROOM, Some(SECOND_ROOT));
    assert_eq!(details["origin"], "empty");
    assert_eq!(details["serverDraft"]["message"], "May be an old replica");
    assert!(
        summary.is_some(),
        "an ambiguous remote version is still discoverable"
    );

    let omitted = begin(&mut a, TEAM);
    publish(&mut a, omitted, Vec::new());
    drop(b);
    let mut cold = open(dir.path());
    let repeated = begin(&mut a, TEAM);
    publish(
        &mut a,
        repeated,
        vec![serde_json::from_value(replay.clone()).unwrap()],
    );
    assert!(address(&mut cold, ROOM, Some(ROOT)).1.is_none());

    let other = begin(&mut a, TEAM);
    replay["updateAt"] = saved_remote["updateAt"].clone();
    replay["priority"] = json!({"priority":"urgent","requestedAck":false});
    replay["fileIds"] = json!([FILE, OTHER_FILE, FILE]);
    publish(&mut a, other, vec![serde_json::from_value(replay).unwrap()]);
    let (changed, summary) = address(&mut cold, ROOM, Some(ROOT));
    assert_eq!(changed["origin"], "empty");
    let alternative = &changed["serverDraft"];
    assert_eq!(alternative["fileIds"], json!([FILE, OTHER_FILE, FILE]));
    assert_eq!(
        alternative["metadata"]["files"].as_array().unwrap().len(),
        1
    );
    assert_eq!(summary.unwrap()["serverAlternative"]["fileCount"], 3);

    for (root, exact) in [(ROOT, &pending), (SECOND_ROOT, &unknown)] {
        let queued = cold.pending_posts(ROOM, Some(root), 0, 10).unwrap();
        assert_eq!(&serde_json::to_value(&queued[0]).unwrap(), exact);
    }
    cold.read(|tx| {
        let mark: (String, Vec<u8>) = tx.query_row(
            "SELECT message,discarded_server FROM composer_draft WHERE channel_id=?1 AND root_id=?2",
            [ROOM, ROOT],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        assert_eq!((mark.0.as_str(), mark.1.len()), ("", 32));
        Ok(())
    }).unwrap();
    let previous = cold.read_draft(ROOM, Some(ROOT)).unwrap();
    let next = saved(
        cold.save_draft(
            ROOM,
            Some(ROOT),
            previous.revision.as_deref(),
            "New input while the first post is on the wire",
        )
        .unwrap(),
    );
    let pending_id = pending["pendingId"].as_str().unwrap();
    assert!(
        a.confirm_delivery(
            crate::history::DeliverySource::Response {
                request_pending_id: pending_id.to_owned()
            },
            Some(pending_id),
            &crate::history::DeliveryPost {
                id: FILE.into(),
                user_id: USER.into(),
                channel_id: ROOM.into(),
                root_id: Some(ROOT.into()),
            },
        )
        .unwrap()
    );
    assert_eq!(cold.read_draft(ROOM, Some(ROOT)).unwrap(), next);
}

#[test]
fn local_sources_and_send_content_are_compared_without_clocks_or_file_descriptions() {
    let dir = tempdir().unwrap();
    let mut a = open(dir.path());
    seed(&mut a);
    let clean = |message| ServerDraft {
        r#type: None,
        props: None,
        metadata: None,
        priority: None,
        file_ids: vec![],
        ..draft(ROOM, None, 500, message)
    };
    let draft_save = saved(a.save_draft(ROOM, None, None, "Same").unwrap());
    let load = begin(&mut a, TEAM);
    publish(
        &mut a,
        load,
        vec![ServerDraft {
            r#type: Some(String::new()),
            props: Some(Map::new()),
            priority: Some(Map::new()),
            metadata: Some(
                json!({"arbitrary": "metadata"})
                    .as_object()
                    .unwrap()
                    .clone(),
            ),
            ..clean("Same")
        }],
    );
    for date in [100_i64, 500, 10000] {
        a.write(|tx| {
            tx.execute("UPDATE composer_draft SET edited_at=?1", [date])?;
            Ok(())
        })
        .unwrap();
        let (detail, row) = address(&mut a, ROOM, None);
        assert_eq!(detail["origin"], "local");
        assert_eq!(
            detail["local"]["revision"],
            draft_save.revision.as_ref().unwrap().as_str()
        );
        assert!(detail["serverDraft"].is_null());
        assert_eq!(row.unwrap()["editedAt"], date);
    }

    for remote in [
        ServerDraft {
            priority: Some(json!({"priority":"important"}).as_object().unwrap().clone()),
            ..clean("Same")
        },
        ServerDraft {
            props: Some(json!({"customExtension":null}).as_object().unwrap().clone()),
            ..clean("Same")
        },
        ServerDraft {
            r#type: Some("custom_draft".into()),
            ..clean("Same")
        },
        ServerDraft {
            file_ids: vec![FILE.into(), OTHER_FILE.into()],
            ..clean("Same")
        },
    ] {
        let load = begin(&mut a, TEAM);
        publish(&mut a, load, vec![remote]);
        let (detail, _) = address(&mut a, ROOM, None);
        assert_eq!(detail["origin"], "local");
        assert_eq!(detail["serverDraft"]["message"], "Same");
    }
    let (equals, _) = projected(
        &mut a,
        TEAM,
        ROOM,
        None,
        WorkingDraftFiles {
            count: 2,
            edited_at: Some(10001),
            ready_ids: Some(vec![FILE.into(), OTHER_FILE.into()]),
        },
    );
    assert!(equals["serverDraft"].is_null());
    let (reordered, _) = projected(
        &mut a,
        TEAM,
        ROOM,
        None,
        WorkingDraftFiles {
            count: 2,
            edited_at: Some(10001),
            ready_ids: Some(vec![OTHER_FILE.into(), FILE.into()]),
        },
    );
    assert_eq!(
        reordered["serverDraft"]["fileIds"],
        json!([FILE, OTHER_FILE])
    );
    let (file_only, row) = projected(
        &mut a,
        TEAM,
        GROUP,
        None,
        WorkingDraftFiles {
            count: 1,
            edited_at: Some(1600),
            ready_ids: None,
        },
    );
    assert_eq!(file_only["origin"], "local");
    assert_eq!(row.unwrap()["fileCount"], 1);
    assert!(address(&mut a, GROUP, None).1.is_none());
}

#[test]
fn v35_legacy_clear_is_distinct_from_a_fresh_and_synthetic_rejoin_address() {
    let dir = tempdir().unwrap();
    let mut old = HistoryDatabase::open_with(dir.path(), URL, &MIGRATIONS[..35]).unwrap();
    let owner = old.new_login(&account()).unwrap();
    let mut old = AccountHistory {
        owner,
        database: old,
        originals: crate::history::originals::OriginalLocations::new(
            dir.path(),
            &dir.path().join("cache"),
            &account(),
        ),
    };
    seed(&mut old);
    old.write(|tx| {
        tx.execute(
            "INSERT INTO composer_draft(channel_id,root_id,message,revision,cleared_by_submission)
                VALUES (?1,?2,'','0123456789abcdef0123456789abcdef',1)",
            [ROOM, ROOT],
        )?;
        tx.execute(
            "INSERT INTO channel_membership_change (channel_id,team_id,departed,empty_revision)
                VALUES (?1,?2,0,'abcdef0123456789abcdef0123456789')",
            [PRIVATE, OTHER],
        )?;
        Ok(())
    })
    .unwrap();
    let load = begin(&mut old, TEAM);
    publish(
        &mut old,
        load,
        vec![
            draft(ROOM, Some(ROOT), 200, "Legacy candidate"),
            draft(ROOM, Some(SECOND_ROOT), 201, "First observation"),
            draft(DIRECT, None, 202, "A and B"),
        ],
    );
    let load = begin(&mut old, OTHER);
    publish(
        &mut old,
        load,
        vec![
            draft(PRIVATE, None, 203, "Rejoined channel"),
            draft(DIRECT, None, 202, "A and B"),
        ],
    );
    drop(old);
    const INTERRUPTED: &[&str] = &[
        MIGRATIONS[35].statements[0],
        "CREATE INDEX missing_migration_test ON missing_draft_table (value)",
    ];
    let mut invalid = MIGRATIONS[..35]
        .iter()
        .map(|entry| Migration {
            statements: entry.statements,
            objects: entry.objects,
        })
        .collect::<Vec<_>>();
    invalid.push(Migration {
        statements: INTERRUPTED,
        objects: MIGRATIONS[35].objects,
    });
    assert!(matches!(
        HistoryDatabase::open_with(dir.path(), URL, &invalid),
        Err(HistoryError::Storage)
    ));
    let before = HistoryDatabase::open_with(dir.path(), URL, &MIGRATIONS[..35]).unwrap();
    drop(before);
    let mut current = open(dir.path());
    assert!(matches!(
        HistoryDatabase::open_with(dir.path(), URL, &MIGRATIONS[..35]),
        Err(HistoryError::UnsupportedSchema)
    ));
    let (legacy, _) = address(&mut current, ROOM, Some(ROOT));
    assert_eq!(legacy["origin"], "empty");
    assert_eq!(legacy["local"]["clearedBySubmission"], true);
    assert_eq!(legacy["serverDraft"]["message"], "Legacy candidate");
    let (fresh, _) = address(&mut current, ROOM, Some(SECOND_ROOT));
    assert_eq!(fresh["origin"], "server");
    assert!(fresh["local"]["revision"].is_null());
    let (synthetic, _) = projected(
        &mut current,
        OTHER,
        PRIVATE,
        None,
        WorkingDraftFiles::default(),
    );
    assert_eq!(synthetic["origin"], "server");
    assert_eq!(
        synthetic["local"]["revision"],
        "abcdef0123456789abcdef0123456789"
    );
    for team in [TEAM, OTHER] {
        let (direct, _) = projected(
            &mut current,
            team,
            DIRECT,
            None,
            WorkingDraftFiles::default(),
        );
        assert_eq!(direct["serverDraft"]["message"], "A and B");
    }

    let leaving = current
        .begin_channel_membership_update(OTHER, PRIVATE)
        .unwrap()
        .unwrap();
    assert!(
        current
            .finish_channel_membership_update(&leaving, false)
            .unwrap()
    );
    let (detail, row) = projected(
        &mut current,
        OTHER,
        PRIVATE,
        None,
        WorkingDraftFiles::default(),
    );
    assert!(detail.is_null());
    assert!(row.is_none());
    let (detail, row) = projected(
        &mut current,
        TEAM,
        PRIVATE,
        None,
        WorkingDraftFiles::default(),
    );
    assert!(detail.is_null());
    assert!(row.is_none());
    let other_user = crate::sessions::Account::new(URL, OTHER_FILE).unwrap();
    assert!(matches!(
        AccountHistory::open(dir.path(), &other_user),
        Err(HistoryError::OwnerConflict)
    ));
    HistoryDatabase::purge_account(dir.path(), &account()).unwrap();
    assert!(matches!(
        current.read(|tx| state(tx, TEAM)),
        Err(HistoryError::StaleOwner)
    ));
    let mut changed = AccountHistory::open(dir.path(), &other_user).unwrap();
    assert_eq!(
        changed.read(|tx| state(tx, TEAM)).unwrap(),
        ServerDraftState::Forbidden
    );
    assert!(
        changed
            .read(|tx| working_drafts(tx, TEAM, [], ServerDraftState::Forbidden))
            .unwrap()
            .is_empty()
    );
}

#[test]
fn manual_and_command_clear_record_one_observation_and_pending_command_wins() {
    let dir = tempdir().unwrap();
    let mut a = open(dir.path());
    let mut b = open(dir.path());
    seed(&mut a);
    let load = begin(&mut a, TEAM);
    publish(
        &mut a,
        load,
        vec![
            plain(ROOM, None, 200, "Typed"),
            draft(ROOM, Some(ROOT), 200, "Remote"),
        ],
    );
    let manual = saved(a.save_draft(ROOM, None, None, "Typed").unwrap());
    saved(
        a.save_draft(ROOM, None, manual.revision.as_deref(), "")
            .unwrap(),
    );
    assert!(address(&mut b, ROOM, None).1.is_none());

    let command = saved(a.save_draft(ROOM, Some(ROOT), None, "/fixture").unwrap());
    let late = begin(&mut b, TEAM);
    let running = saved(
        a.transition_draft_command(
            ROOM,
            Some(ROOT),
            command.revision.as_deref().unwrap(),
            DraftCommandAction::Start,
        )
        .unwrap(),
    );
    publish(
        &mut b,
        late,
        vec![
            plain(ROOM, None, 200, "Typed"),
            draft(ROOM, Some(ROOT), 201, "During command"),
        ],
    );
    let (active, _) = address(&mut b, ROOM, Some(ROOT));
    assert_eq!(active["origin"], "local");
    assert_eq!(active["local"]["commandPending"], true);
    assert_eq!(active["local"]["message"], "/fixture");
    assert_eq!(active["serverDraft"]["message"], "During command");
    let matching = begin(&mut b, TEAM);
    publish(
        &mut b,
        matching,
        vec![
            plain(ROOM, None, 200, "Typed"),
            plain(ROOM, Some(ROOT), 201, "/fixture"),
        ],
    );

    saved(
        a.transition_draft_command(
            ROOM,
            Some(ROOT),
            running.revision.as_deref().unwrap(),
            DraftCommandAction::Complete,
        )
        .unwrap(),
    );
    let (empty, row) = address(&mut b, ROOM, Some(ROOT));
    assert_eq!(empty["origin"], "empty");
    assert!(empty["serverDraft"].is_null());
    assert!(row.is_none());

    let newer_creation = begin(&mut b, TEAM);
    let mut same_content = plain(ROOM, Some(ROOT), 201, "/fixture");
    same_content.create_at = 109;
    publish(&mut b, newer_creation, vec![same_content]);
    let (alternative, row) = address(&mut b, ROOM, Some(ROOT));
    assert_eq!(alternative["origin"], "empty");
    assert_eq!(alternative["serverDraft"]["createAt"], 109);
    assert!(row.is_some());
}

#[test]
fn five_thousand_working_rows_keep_metadata_out_of_the_list_and_use_scoped_indexes() {
    use crate::history::working_drafts::{LIST_SERVER_CONTENT, STORED_LOCAL};
    let dir = tempdir().unwrap();
    let mut view = open(dir.path());
    seed(&mut view);
    let details = "description from the server ".repeat(300);
    let load = begin(&mut view, TEAM);
    let snapshot = (0..2500)
        .flat_map(|i| {
            let root = format!("{i:026}");
            [ROOM, if i % 2 == 0 { DIRECT } else { GROUP }].map(|channel| {
                let mut row = if channel == ROOM && i < 100 {
                    plain(channel, Some(&root), 500 + i / 3, "Different local draft")
                } else {
                    draft(channel, Some(&root), 500 + i / 3, "A preview for the list")
                };
                row.metadata
                    .get_or_insert_with(Map::new)
                    .insert("filenameDescription".into(), Value::String(details.clone()));
                row
            })
        })
        .collect();
    publish(&mut view, load, snapshot);
    for i in 0..100 {
        let root = format!("{i:026}");
        let edit = saved(
            view.save_draft(ROOM, Some(&root), None, "Different local draft")
                .unwrap(),
        );
        if i % 2 == 0 {
            saved(
                view.save_draft(ROOM, Some(&root), edit.revision.as_deref(), "")
                    .unwrap(),
            );
        }
    }

    view.read(|tx| {
        for (sql, values, expected) in [
            (LIST_SERVER_CONTENT, vec![TEAM], "SEARCH draft USING INDEX server_draft_scope_order"),
            (STORED_LOCAL, vec![ROOM, "00000000000000000000000000"], "SEARCH composer_draft USING PRIMARY KEY"),
            (ADDRESSED, vec![TEAM, ROOM, "00000000000000000000000000"], "SEARCH draft USING PRIMARY KEY"),
        ] {
            let steps = tx.prepare(&format!("EXPLAIN QUERY PLAN {sql}"))?
                .query_map(rusqlite::params_from_iter(values), |row| row.get::<_, String>(3))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            println!("{steps:?}");
            assert!(steps.iter().any(|step| step.starts_with(expected)));
            assert!(!steps.iter().any(|step| step.starts_with("USE TEMP B-TREE")));
        }
        let mut elapsed = [Vec::new(), Vec::new()];
        let mut transmitted = [0, 0];
        for run in 0..6 {
            for pass in [run % 2, 1 - run % 2] {
                let start = Instant::now();
                let count = if pass == 0 {
                    let snapshot = tx.prepare_cached(ORDERED)?
                        .query_map([TEAM], row_draft)?
                        .collect::<rusqlite::Result<Vec<_>>>()?;
                    assert_eq!(snapshot.len(), 5000);
                    serde_json::to_vec(&snapshot).unwrap().len()
                } else {
                    let work = working_drafts(tx, TEAM, [], ServerDraftState::Available)?;
                    assert_eq!(work.len(), 4950);
                    serde_json::to_vec(&work).unwrap().len()
                };
                if run != 0 {
                    elapsed[pass].push(start.elapsed().as_secs_f64() * 1e3);
                }
                if run == 0 {
                    transmitted[pass] = count;
                } else {
                    assert_eq!(transmitted[pass], count);
                }
            }
        }
        for samples in &mut elapsed {
            samples.sort_unstable_by(f64::total_cmp);
        }
        println!(
            "5000 scoped drafts, raw list {} bytes at {:.2} ms, working summaries {} bytes at {:.2} ms",
            transmitted[0], elapsed[0][2], transmitted[1], elapsed[1][2]
        );
        assert!(transmitted[1] * 30 < transmitted[0]);
        Ok(())
    }).unwrap();
}

#[test]
fn explicitly_clearing_a_server_draft_after_rejoin_stores_the_current_boundary() {
    let dir = tempdir().unwrap();
    let mut a = open(dir.path());
    seed(&mut a);
    a.write(|tx| {
        tx.execute(
            "INSERT INTO channel_membership_change (channel_id,team_id,departed,empty_revision)
                VALUES (?1,?2,0,'abcdef0123456789abcdef0123456789')",
            [ROOM, TEAM],
        )?;
        Ok(())
    })
    .unwrap();
    let load = begin(&mut a, TEAM);
    publish(
        &mut a,
        load,
        vec![draft(ROOM, Some(ROOT), 300, "Stored on the server")],
    );
    let observed = address(&mut a, ROOM, Some(ROOT)).0;
    assert_eq!(observed["origin"], "server");
    let version = observed["serverVersion"].as_str().unwrap();

    let revision = a.read_draft(ROOM, Some(ROOT)).unwrap().revision;
    assert!(matches!(
        a.save_draft(ROOM, Some(ROOT), None, "").unwrap(),
        DraftSave::Conflict(_)
    ));
    let no_remote = saved(
        a.save_draft(ROOM, Some(SECOND_ROOT), revision.as_deref(), "")
            .unwrap(),
    );
    assert_eq!(no_remote.revision, revision);
    assert!(
        a.clear_working_server_draft(TEAM, ROOM, Some(ROOT), revision.as_deref(), version)
            .unwrap()
    );
    assert_ne!(a.read_draft(ROOM, Some(ROOT)).unwrap().revision, revision);
    let (detail, summary) = address(&mut a, ROOM, Some(ROOT));
    assert_eq!(detail["origin"], "empty");
    assert!(detail["serverDraft"].is_null());
    assert!(summary.is_none());
}

#[test]
fn clearing_or_staging_old_local_work_keeps_a_different_server_version() {
    let dir = tempdir().unwrap();
    let mut a = open(dir.path());
    let mut b = open(dir.path());
    seed(&mut a);
    let manual = saved(a.save_draft(ROOM, None, None, "Visible old text").unwrap());
    let command = saved(
        a.save_draft(ROOM, Some(ROOT), None, "/visible-old")
            .unwrap(),
    );
    let command = saved(
        a.transition_draft_command(
            ROOM,
            Some(ROOT),
            command.revision.as_deref().unwrap(),
            DraftCommandAction::Start,
        )
        .unwrap(),
    );
    let newer = begin(&mut b, TEAM);
    publish(
        &mut b,
        newer,
        vec![
            draft(ROOM, None, 220, "New server text B"),
            draft(ROOM, Some(ROOT), 220, "/visible-old"),
            draft(ROOM, Some(SECOND_ROOT), 220, ""),
        ],
    );
    saved(
        a.save_draft(ROOM, None, manual.revision.as_deref(), "")
            .unwrap(),
    );
    saved(
        a.transition_draft_command(
            ROOM,
            Some(ROOT),
            command.revision.as_deref().unwrap(),
            DraftCommandAction::Complete,
        )
        .unwrap(),
    );
    let StagePost::Created { post, .. } = a
        .stage_post_with_files(
            ROOM,
            Some(SECOND_ROOT),
            None,
            &[crate::rest::file_upload::UploadedFile {
                id: OTHER_FILE.into(),
                name: "local-only.txt".into(),
                size: 17,
            }],
        )
        .unwrap()
    else {
        panic!("file-only draft must be staged");
    };
    assert_eq!(post.files[0].id, OTHER_FILE);

    for (root, message) in [
        (None, "New server text B"),
        (Some(ROOT), "/visible-old"),
        (Some(SECOND_ROOT), ""),
    ] {
        let (detail, row) = address(&mut b, ROOM, root);
        assert_eq!(detail["origin"], "empty");
        assert_eq!(detail["serverDraft"]["message"], message);
        assert_eq!(detail["serverDraft"]["fileIds"], json!([FILE]));
        assert!(row.is_some());
    }
}

#[test]
fn the_old_local_clear_api_cannot_discard_an_unseen_server_version() {
    let dir = tempdir().unwrap();
    let mut a = open(dir.path());
    let mut b = open(dir.path());
    seed(&mut a);
    let load = begin(&mut a, TEAM);
    publish(&mut a, load, vec![draft(ROOM, Some(ROOT), 230, "Shown A")]);
    let (visible, _) = address(&mut a, ROOM, Some(ROOT));
    assert_eq!(visible["origin"], "server");
    assert_eq!(visible["serverDraft"]["message"], "Shown A");

    let later = begin(&mut b, TEAM);
    publish(
        &mut b,
        later,
        vec![draft(ROOM, Some(ROOT), 230, "Unseen B")],
    );
    saved(a.save_draft(ROOM, Some(ROOT), None, "").unwrap());
    let (visible, row) = address(&mut b, ROOM, Some(ROOT));
    assert_eq!(visible["origin"], "empty");
    assert_eq!(visible["serverDraft"]["message"], "Unseen B");
    assert!(row.is_some());
}

#[test]
fn an_explicit_clear_compares_both_observations_and_preserves_an_edited_or_hidden_address() {
    let dir = tempdir().unwrap();
    let mut a = open(dir.path());
    let mut b = open(dir.path());
    seed(&mut a);
    let mut original = draft(ROOM, Some(ROOT), 230, "Equal text, different send content");
    original.props = Some(
        json!({"unordered":{"a":1,"b":2},"unknown":[1,2]})
            .as_object()
            .unwrap()
            .clone(),
    );
    let original_json = serde_json::to_value(&original).unwrap();
    let load = begin(&mut a, TEAM);
    publish(&mut a, load, vec![original]);
    let observed = address(&mut a, ROOM, Some(ROOT)).0;
    let original_version = observed["serverVersion"].as_str().unwrap();
    let mut replica = original_json.clone();
    replica["props"] =
        serde_json::from_str(r#"{"unknown":[1,2],"unordered":{"b":2,"a":1}}"#).unwrap();
    replica["metadata"] = json!({"files":[]});
    replica["updateAt"] = json!(215);
    let reread = begin(&mut b, TEAM);
    publish(
        &mut b,
        reread,
        vec![serde_json::from_value(replica).unwrap()],
    );
    assert_eq!(
        address(&mut b, ROOM, Some(ROOT)).0["serverVersion"],
        original_version
    );

    let mut changed = original_json.clone();
    changed["priority"] = json!({"priority":"urgent"});
    let fresh = begin(&mut b, TEAM);
    publish(
        &mut b,
        fresh,
        vec![serde_json::from_value(changed.clone()).unwrap()],
    );
    assert!(
        !a.clear_working_server_draft(TEAM, ROOM, Some(ROOT), None, original_version)
            .unwrap()
    );
    let observed = address(&mut a, ROOM, Some(ROOT)).0;
    let changed_version = observed["serverVersion"].as_str().unwrap();
    assert_ne!(changed_version, original_version);
    assert!(observed["local"]["revision"].is_null());

    let typed = saved(
        b.save_draft(ROOM, Some(ROOT), None, "Fresh local input")
            .unwrap(),
    );
    assert!(
        !a.clear_working_server_draft(TEAM, ROOM, Some(ROOT), None, changed_version)
            .unwrap()
    );
    assert_eq!(a.read_draft(ROOM, Some(ROOT)).unwrap(), typed);
    assert_eq!(
        address(&mut a, ROOM, Some(ROOT)).0["serverDraft"]["priority"]["priority"],
        "urgent"
    );
    let empty = saved(
        b.save_draft(ROOM, Some(ROOT), typed.revision.as_deref(), "")
            .unwrap(),
    );

    assert!(
        !a.clear_working_server_draft(
            OTHER,
            ROOM,
            Some(ROOT),
            empty.revision.as_deref(),
            changed_version
        )
        .unwrap()
    );
    let denied = begin(&mut b, TEAM);
    assert!(
        b.publish_server_drafts(denied, ServerDraftPublication::Forbidden, || false)
            .unwrap()
    );
    assert!(
        !a.clear_working_server_draft(
            TEAM,
            ROOM,
            Some(ROOT),
            empty.revision.as_deref(),
            changed_version
        )
        .unwrap()
    );
    assert_eq!(a.read_draft(ROOM, Some(ROOT)).unwrap(), empty);

    let restored = begin(&mut b, TEAM);
    publish(
        &mut b,
        restored,
        vec![serde_json::from_value(changed.clone()).unwrap()],
    );
    assert!(
        a.clear_working_server_draft(
            TEAM,
            ROOM,
            Some(ROOT),
            empty.revision.as_deref(),
            changed_version
        )
        .unwrap()
    );
    let after_clear = a.read_draft(ROOM, Some(ROOT)).unwrap();
    let next = saved(
        b.save_draft(
            ROOM,
            Some(ROOT),
            after_clear.revision.as_deref(),
            "Typed after clear",
        )
        .unwrap(),
    );
    assert!(
        !a.clear_working_server_draft(
            TEAM,
            ROOM,
            Some(ROOT),
            empty.revision.as_deref(),
            changed_version
        )
        .unwrap()
    );
    assert_eq!(a.read_draft(ROOM, Some(ROOT)).unwrap(), next);

    let repeated = begin(&mut b, TEAM);
    publish(
        &mut b,
        repeated,
        vec![serde_json::from_value(changed).unwrap()],
    );
    assert!(address(&mut a, ROOM, Some(ROOT)).0["serverDraft"].is_null());
    b.database.new_login(&account()).unwrap();
    assert_eq!(
        a.clear_working_server_draft(TEAM, ROOM, Some(ROOT), None, changed_version),
        Err(HistoryError::StaleOwner)
    );
}

#[test]
fn working_list_requires_text_or_file_ids_without_erasing_the_exact_address() {
    let dir = tempdir().unwrap();
    let mut view = open(dir.path());
    seed(&mut view);
    let whitespace = " \t\n\u{00a0}\u{feff}";
    let load = begin(&mut view, TEAM);
    let mut priority_only = plain(ROOM, Some(ROOT), 200, "");
    priority_only.priority = Some(json!({"priority":"important"}).as_object().unwrap().clone());
    let mut file_only = plain(ROOM, Some(SECOND_ROOT), 200, "");
    file_only.file_ids = vec![FILE.into()];
    publish(
        &mut view,
        load,
        vec![
            plain(ROOM, None, 200, whitespace),
            priority_only,
            file_only,
            plain(DIRECT, None, 200, ""),
        ],
    );

    let (spaces, row) = address(&mut view, ROOM, None);
    assert_eq!(spaces["serverDraft"]["message"], whitespace);
    assert!(row.is_none());
    let (empty, row) = address(&mut view, DIRECT, None);
    assert_eq!(empty["serverDraft"]["message"], "");
    assert!(row.is_none());
    let (priority, row) = address(&mut view, ROOM, Some(ROOT));
    assert_eq!(priority["serverDraft"]["priority"]["priority"], "important");
    assert!(row.is_none());
    let (missing_description, row) = address(&mut view, ROOM, Some(SECOND_ROOT));
    assert_eq!(missing_description["serverDraft"]["fileIds"], json!([FILE]));
    assert!(missing_description["serverDraft"]["metadata"].is_null());
    assert_eq!(row.unwrap()["fileCount"], 1);
}

#[test]
fn a_confirmed_clear_boundary_survives_disabling_and_reenabling_synced_drafts() {
    let dir = tempdir().unwrap();
    let mut a = open(dir.path());
    let mut b = open(dir.path());
    seed(&mut a);
    let load = begin(&mut a, TEAM);
    publish(
        &mut a,
        load,
        vec![plain(ROOM, Some(ROOT), 200, "Already dismissed")],
    );
    let observed = address(&mut a, ROOM, Some(ROOT)).0;
    let version = observed["serverVersion"].as_str().unwrap();
    assert!(
        b.clear_working_server_draft(TEAM, ROOM, Some(ROOT), None, version)
            .unwrap()
    );

    for scope in [DisabledScope::Installation, DisabledScope::User] {
        let load = begin(&mut a, TEAM);
        assert!(
            a.publish_server_drafts(load, ServerDraftPublication::Disabled { scope }, || false)
                .unwrap()
        );
        assert_eq!(
            b.read(|tx| state(tx, TEAM)).unwrap(),
            ServerDraftState::Disabled { scope }
        );
        assert!(address(&mut b, ROOM, Some(ROOT)).1.is_none());
        let load = begin(&mut a, TEAM);
        publish(
            &mut a,
            load,
            vec![plain(ROOM, Some(ROOT), 400, "Already dismissed")],
        );
        let (detail, row) = address(&mut b, ROOM, Some(ROOT));
        assert_eq!(detail["origin"], "empty");
        assert!(detail["serverDraft"].is_null());
        assert!(row.is_none());
    }
    let load = begin(&mut a, TEAM);
    let mut recreated = plain(ROOM, Some(ROOT), 400, "Already dismissed");
    recreated.create_at = 500;
    publish(&mut a, load, vec![recreated]);
    let (detail, row) = address(&mut b, ROOM, Some(ROOT));
    assert_eq!(detail["origin"], "empty");
    assert_eq!(detail["serverDraft"]["createAt"], 500);
    assert!(row.is_some());
}
