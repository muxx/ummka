use super::*;
use crate::{
    history::{
        DraftSave, HistoryDatabase, drafts::AdoptedDraftContent, pending::PendingPostFile,
        schema::MIGRATIONS,
    },
    sessions::Account,
};
use std::{path::Path, sync::Barrier};
use tempfile::tempdir;

const SITE: &str = "https://schedule-attempt.example.test/chat";
const AUTHOR: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaa";
const TEAM: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbb";
const OTHER_TEAM: &str = "cccccccccccccccccccccccccc";
const CHANNEL: &str = "dddddddddddddddddddddddddd";
const DIRECT: &str = "eeeeeeeeeeeeeeeeeeeeeeeeee";
const THREAD: &str = "ffffffffffffffffffffffffff";
const FILE: &str = "gggggggggggggggggggggggggg";
const TIME: i64 = 1_900_000_000_000;

fn account() -> Account {
    Account::new(SITE, AUTHOR).unwrap()
}

fn open(path: &Path) -> AccountHistory {
    AccountHistory::open(path, &account()).unwrap()
}

fn seed(history: &mut AccountHistory) {
    history.write(|tx| {
        tx.execute("INSERT INTO team_directory(owner,published) VALUES (1,1)", [])?;
        tx.execute(
            "INSERT INTO joined_team(position,team_id,name,display_name) VALUES
                (0,?1,'work','Work'), (1,?2,'side','Side')",
            [TEAM, OTHER_TEAM],
        )?;
        tx.execute("INSERT INTO sidebar_team(team_id,published) VALUES (?1,1), (?2,1)", [TEAM, OTHER_TEAM])?;
        tx.execute(
            "INSERT INTO sidebar_channel(team_id,position,channel_id,kind,name,display_name,header,purpose,delete_at,muted)
                VALUES (?1,0,?2,'O','room','Room','','',0,0), (?1,1,?3,'D','direct','Direct','','',0,0)",
            params![TEAM, CHANNEL, DIRECT],
        )?;
        Ok(())
    }).unwrap()
}

fn save(
    history: &mut AccountHistory,
    channel: &str,
    root: Option<&str>,
    revision: Option<&str>,
    text: &str,
) -> ComposerDraft {
    let DraftSave::Saved(draft) = history.save_draft(channel, root, revision, text).unwrap() else {
        panic!("draft revision changed");
    };
    draft
}

fn source<'a>(revision: Option<&'a str>) -> ScheduleSource<'a> {
    ScheduleSource {
        team: TEAM,
        channel: CHANNEL,
        root: Some(THREAD),
        revision,
        scheduled_at: TIME,
        manual_selected_at: None,
        replace_missing_id: None,
        selected: &[],
        files: &[],
    }
}

fn ready(reservation: ScheduleReservation<FileReservation>) -> ScheduleAttempt {
    let ScheduleReservation::Ready { attempt, .. } = reservation else {
        panic!("expected a new reservation, got {reservation:?}");
    };
    attempt
}

fn receipt(attempt: &ScheduleAttempt) -> ScheduleReceipt {
    ScheduleReceipt {
        id: attempt.id.clone(),
        user_id: AUTHOR.to_owned(),
        channel_id: attempt.channel_id.clone(),
        root_id: attempt.root_id.clone().unwrap_or_default(),
    }
}

#[test]
fn two_connections_reserve_only_one_request_for_the_same_draft() {
    let root = tempdir().unwrap();
    let mut setup = open(root.path());
    seed(&mut setup);
    let draft = save(&mut setup, CHANNEL, Some(THREAD), None, "Share the plan");
    let barrier = Barrier::new(2);
    let reservations = std::thread::scope(|scope| {
        let reserve = || {
            let mut history = open(root.path());
            barrier.wait();
            history
                .reserve_schedule_attempt(source(draft.revision.as_deref()), || Ok(()))
                .unwrap()
        };
        let one = scope.spawn(reserve);
        let two = scope.spawn(reserve);
        (one.join().unwrap(), two.join().unwrap())
    });
    let (created, duplicate) = match reservations {
        (
            ScheduleReservation::Ready {
                attempt: created,
                message,
                ..
            },
            ScheduleReservation::Existing { attempt: duplicate },
        )
        | (
            ScheduleReservation::Existing { attempt: duplicate },
            ScheduleReservation::Ready {
                attempt: created,
                message,
                ..
            },
        ) => {
            assert_eq!(message, "Share the plan");
            (created, duplicate)
        }
        reservations => panic!("expected one ready and one existing, got {reservations:?}"),
    };
    assert_eq!(created, duplicate);
    assert!(is_mattermost_id(&created.id));
    drop(setup);
    let mut restarted = open(root.path());
    assert_eq!(
        restarted
            .read_schedule_attempt(TEAM, CHANNEL, Some(THREAD))
            .unwrap(),
        Some(created),
    );
    assert_eq!(restarted.read_draft(CHANNEL, Some(THREAD)).unwrap(), draft);
}

#[test]
fn exact_receipt_keeps_a_later_draft_and_clears_only_the_reserved_source() {
    let root = tempdir().unwrap();
    let mut history = open(root.path());
    seed(&mut history);
    let initial = save(&mut history, CHANNEL, Some(THREAD), None, "Old plan");
    let attempt = ready(
        history
            .reserve_schedule_attempt(source(initial.revision.as_deref()), || Ok(()))
            .unwrap(),
    );

    let wrong_owner = ScheduleReceipt {
        user_id: DIRECT.into(),
        ..receipt(&attempt)
    };
    assert!(matches!(
        history.confirm_schedule_attempt(&wrong_owner, |_| true, || Ok(())),
        Err(HistoryError::InvalidPost)
    ));
    for receipt in [
        ScheduleReceipt {
            id: FILE.into(),
            ..receipt(&attempt)
        },
        ScheduleReceipt {
            channel_id: DIRECT.into(),
            ..receipt(&attempt)
        },
        ScheduleReceipt {
            root_id: String::new(),
            ..receipt(&attempt)
        },
    ] {
        assert_eq!(
            history
                .confirm_schedule_attempt(&receipt, |_| true, || Ok(()))
                .unwrap(),
            ScheduleConfirmation::Changed
        );
    }
    assert_eq!(
        history
            .read_schedule_attempt(TEAM, CHANNEL, Some(THREAD))
            .unwrap()
            .as_ref(),
        Some(&attempt)
    );

    let mut second = open(root.path());
    let later = save(
        &mut second,
        CHANNEL,
        Some(THREAD),
        initial.revision.as_deref(),
        "New plan",
    );
    assert_eq!(
        history
            .confirm_schedule_attempt(&receipt(&attempt), |_| true, || Ok(()))
            .unwrap(),
        ScheduleConfirmation::Confirmed {
            draft: None,
            recent_manual_choice: None,
        }
    );
    assert_eq!(
        second
            .read_schedule_attempt(TEAM, CHANNEL, Some(THREAD))
            .unwrap(),
        None
    );
    assert_eq!(second.read_draft(CHANNEL, Some(THREAD)).unwrap(), later);

    let next = ready(
        second
            .reserve_schedule_attempt(source(later.revision.as_deref()), || Ok(()))
            .unwrap(),
    );
    assert_ne!(next.id, attempt.id);
    assert_eq!(
        history
            .confirm_schedule_attempt(&receipt(&attempt), |_| true, || Ok(()))
            .unwrap(),
        ScheduleConfirmation::Changed
    );
    let ScheduleConfirmation::Confirmed {
        draft: Some(cleared),
        recent_manual_choice: None,
    } = history
        .confirm_schedule_attempt(&receipt(&next), |_| true, || Ok(()))
        .unwrap()
    else {
        panic!("expected the exact current draft to clear");
    };
    assert!(cleared.message.is_empty());
    assert_ne!(cleared.revision, later.revision);
    assert_eq!(cleared.cleared_by_submission, Some(true));
    assert_eq!(second.read_draft(CHANNEL, Some(THREAD)).unwrap(), cleared);
}

#[test]
fn exact_receipt_keeps_a_revised_file_selection_and_publishes_the_original_complete_input() {
    let directory = tempdir().unwrap();
    let mut history = open(directory.path());
    seed(&mut history);
    let adopted = AdoptedDraftContent {
        files: vec![PendingPostFile {
            id: FILE.to_owned(),
            name: Some("same.txt".into()),
            size: None,
        }],
        fields: PublicationFields {
            props: serde_json::json!({ "frozen": [false, 0, null] })
                .as_object()
                .cloned(),
            priority: serde_json::json!({ "priority": "important", "requested_ack": false })
                .as_object()
                .cloned(),
        },
    };
    let draft = history
        .write(|tx| {
            drafts::write_draft(
                tx,
                CHANNEL,
                THREAD,
                DraftWrite {
                    content: DraftContentChange::Adopt(&adopted),
                    ..DraftWrite::default()
                },
            )
        })
        .unwrap();
    let selected = [Uuid::new_v4(), Uuid::new_v4()];
    let uploaded = [FILE.to_owned(), AUTHOR.to_owned()].map(|id| UploadedFile {
        image: Default::default(),
        id,
        name: "same.txt".into(),
        size: 1,
    });
    let ScheduleReservation::Ready {
        attempt,
        message,
        file_ids,
        publication,
        ..
    } = history
        .reserve_schedule_attempt(
            ScheduleSource {
                selected: &selected,
                files: &uploaded,
                ..source(draft.revision.as_deref())
            },
            || Ok(()),
        )
        .unwrap()
    else {
        panic!("an adopted and uploaded file can be scheduled without body text");
    };
    assert_eq!(message, "");
    assert_eq!(file_ids, [FILE, AUTHOR]);
    assert_eq!(publication, adopted.fields);
    let edited_selection = [selected[0], selected[1], Uuid::new_v4()];
    assert_eq!(
        history
            .confirm_schedule_attempt(
                &receipt(&attempt),
                |pending| {
                    assert_eq!(pending, selected);
                    pending == edited_selection
                },
                || Ok(())
            )
            .unwrap(),
        ScheduleConfirmation::Confirmed {
            draft: None,
            recent_manual_choice: None,
        }
    );
    assert_eq!(history.read_draft(CHANNEL, Some(THREAD)).unwrap(), draft);
}

#[cfg(unix)]
mod processes {
    use super::*;
    use std::{
        io::{BufRead, BufReader, stdin},
        process::{Command, Stdio},
    };

    const CHILD_ROOT: &str = "UMMKA_TEST_SCHEDULE_ATTEMPT_ROOT";

    #[test]
    fn an_empty_check_cannot_replace_another_process_dispatch_until_death() {
        let directory = tempdir().unwrap();
        let mut parent = open(directory.path());
        seed(&mut parent);
        let draft = save(&mut parent, CHANNEL, Some(THREAD), None, "Shared draft");
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "history::schedule_attempt::tests::processes::hold_before_dispatch",
                "--nocapture",
            ])
            .env(CHILD_ROOT, directory.path())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let id = BufReader::new(child.stdout.take().unwrap())
            .lines()
            .map(Result::unwrap)
            .find_map(|line| line.strip_prefix("Held schedule: ").map(str::to_owned))
            .expect("the first process reserved and committed but has not sent");
        let begin = |history: &mut AccountHistory| {
            history
                .begin_schedule_verification(TEAM, CHANNEL, Some(THREAD), &id)
                .unwrap()
                .unwrap()
        };
        let mark_empty = |history: &mut AccountHistory, verification: ScheduleVerification| {
            history
                .record_schedule_attempt_missing(
                    TEAM,
                    CHANNEL,
                    Some(THREAD),
                    &verification.attempt.id,
                    verification.may_record_missing,
                    || Ok(()),
                )
                .unwrap()
                .unwrap()
        };
        let replace = |time| ScheduleSource {
            scheduled_at: time,
            replace_missing_id: Some(&id),
            ..source(draft.revision.as_deref())
        };
        let before_release = begin(&mut parent);
        assert!(!before_release.may_record_missing);
        let live_check = begin(&mut parent);
        let first = mark_empty(&mut parent, live_check);
        assert!(!first.checked_missing);
        assert_eq!(first.id, id);
        for time in [TIME, TIME + 60_000] {
            assert!(matches!(
                parent.reserve_schedule_attempt(replace(time), || Ok(())).unwrap(),
                ScheduleReservation::Existing { attempt } if attempt.id == id
            ));
        }
        assert_eq!(parent.read_draft(CHANNEL, Some(THREAD)).unwrap(), draft);

        child.kill().unwrap();
        assert!(!child.wait().unwrap().success());
        assert!(!mark_empty(&mut parent, before_release).checked_missing);
        let fresh = begin(&mut parent);
        assert!(fresh.may_record_missing);
        assert!(mark_empty(&mut parent, fresh).checked_missing);
        let barrier = Barrier::new(2);
        let (left, right) = std::thread::scope(|scope| {
            let enter = || {
                let mut history = open(directory.path());
                barrier.wait();
                history
                    .reserve_schedule_attempt(replace(TIME), || Ok(()))
                    .unwrap()
            };
            let sibling = scope.spawn(enter);
            (enter(), sibling.join().unwrap())
        });
        let next = match (left, right) {
            (
                ScheduleReservation::Ready { attempt: next, .. },
                ScheduleReservation::Existing { attempt: existing },
            )
            | (
                ScheduleReservation::Existing { attempt: existing },
                ScheduleReservation::Ready { attempt: next, .. },
            ) => {
                assert_eq!(next, existing);
                next
            }
            reservations => panic!("only one explicit replacement may reserve: {reservations:?}"),
        };
        assert_ne!(next.id, id);
        assert_eq!(next.scheduled_at, first.scheduled_at);
        assert!(!next.checked_missing);
        let mut third = open(directory.path());
        assert!(matches!(
            third.reserve_schedule_attempt(replace(TIME+120_000), || Ok(())).unwrap(),
            ScheduleReservation::Existing { attempt } if attempt == next
        ));
        assert_eq!(
            third
                .confirm_schedule_attempt(&receipt(&first), |_| true, || Ok(()))
                .unwrap(),
            ScheduleConfirmation::Changed,
        );
        assert_eq!(third.read_draft(CHANNEL, Some(THREAD)).unwrap(), draft);
        assert_eq!(
            third
                .read_schedule_attempt(TEAM, CHANNEL, Some(THREAD))
                .unwrap(),
            Some(next)
        );
    }

    #[test]
    fn hold_before_dispatch() {
        let Some(path) = std::env::var_os(CHILD_ROOT) else {
            return;
        };
        let mut history = open(Path::new(&path));
        let draft = history.read_draft(CHANNEL, Some(THREAD)).unwrap();
        let ScheduleReservation::Ready {
            attempt,
            reservation,
            ..
        } = history
            .reserve_schedule_attempt(source(draft.revision.as_deref()), || Ok(()))
            .unwrap()
        else {
            panic!("no attempt was reserved");
        };
        println!("Held schedule: {}", attempt.id);
        stdin().lock().read_line(&mut String::new()).unwrap();
        drop(reservation);
    }
}

#[test]
fn refusal_leaves_the_original_and_logout_erases_same_installation_attempts() {
    let directory = tempdir().unwrap();
    let mut history = open(directory.path());
    seed(&mut history);
    let draft = save(&mut history, DIRECT, None, None, "Private plan");
    let direct = |team| ScheduleSource {
        team,
        channel: DIRECT,
        root: None,
        ..source(draft.revision.as_deref())
    };
    let attempt = ready(
        history
            .reserve_schedule_attempt(direct(TEAM), || Ok(()))
            .unwrap(),
    );
    assert!(attempt.include_direct_channels);
    assert!(matches!(
        history.reserve_schedule_attempt(direct(OTHER_TEAM), || Ok(())).unwrap(),
        ScheduleReservation::Existing { attempt: found } if found == attempt
    ));

    let mut reopened = open(directory.path());
    reopened
        .refuse_schedule_attempt(&attempt.id, || Ok(()))
        .unwrap();
    assert_eq!(reopened.read_draft(DIRECT, None).unwrap(), draft);
    let pending = ready(
        reopened
            .reserve_schedule_attempt(direct(OTHER_TEAM), || Ok(()))
            .unwrap(),
    );
    assert_ne!(pending.id, attempt.id);
    HistoryDatabase::purge_account(directory.path(), &account()).unwrap();
    assert!(matches!(
        history.read_schedule_attempt(TEAM, DIRECT, None),
        Err(HistoryError::StaleOwner)
    ));
    let peer = Account::new(SITE, CHANNEL).unwrap();
    let mut peer = AccountHistory::open(directory.path(), &peer).unwrap();
    seed(&mut peer);
    assert_eq!(
        peer.read_schedule_attempt(TEAM, DIRECT, None).unwrap(),
        None
    );
}

#[test]
fn old_database_migrates_without_writing_a_new_attempt_and_stale_claims_do_not_reserve() {
    let directory = tempdir().unwrap();
    let mut database =
        HistoryDatabase::open_with(directory.path(), SITE, &MIGRATIONS[..52]).unwrap();
    let owner = database.restore(&account()).unwrap();
    database.write(&owner, |tx| {
        tx.execute(
            "INSERT INTO composer_draft(channel_id,root_id,message,revision) VALUES (?1,?2,'Original',?3)",
            params![CHANNEL, THREAD, "f".repeat(32)],
        )?;
        Ok(())
    }).unwrap();
    let mut history = open(directory.path());
    seed(&mut history);
    assert_eq!(
        history.read_draft(CHANNEL, Some(THREAD)).unwrap().message,
        "Original"
    );
    assert!(matches!(
        database.read(&owner, |_| Ok(())),
        Err(HistoryError::UnsupportedSchema)
    ));
    assert!(matches!(
        history
            .reserve_schedule_attempt(source(None), || Ok(()))
            .unwrap(),
        ScheduleReservation::Changed
    ));
    assert!(matches!(
        history.reserve_schedule_attempt(source(Some(&"f".repeat(32))), || Err::<(), _>(
            HistoryError::StaleOwner
        )),
        Err(HistoryError::StaleOwner)
    ));
    assert_eq!(
        history
            .read_schedule_attempt(TEAM, CHANNEL, Some(THREAD))
            .unwrap(),
        None
    );
}

#[test]
fn a_checked_missing_attempt_with_an_expired_deadline_keeps_its_id_and_draft() {
    let directory = tempdir().unwrap();
    let mut history = open(directory.path());
    seed(&mut history);
    let draft = save(&mut history, CHANNEL, Some(THREAD), None, "Still here");
    let expired = || ScheduleSource {
        scheduled_at: 1,
        ..source(draft.revision.as_deref())
    };
    let attempt = ready(
        history
            .reserve_schedule_attempt(expired(), || Ok(()))
            .unwrap(),
    );
    let verification = history
        .begin_schedule_verification(TEAM, CHANNEL, Some(THREAD), &attempt.id)
        .unwrap()
        .unwrap();
    let checked = history
        .record_schedule_attempt_missing(
            TEAM,
            CHANNEL,
            Some(THREAD),
            &attempt.id,
            verification.may_record_missing,
            || Ok(()),
        )
        .unwrap()
        .unwrap();
    assert!(checked.checked_missing);
    assert!(matches!(
        history
            .reserve_schedule_attempt(
                ScheduleSource {
                    replace_missing_id: Some(&checked.id),
                    ..expired()
                },
                || Ok(())
            )
            .unwrap(),
        ScheduleReservation::Changed
    ));
    assert_eq!(
        history
            .read_schedule_attempt(TEAM, CHANNEL, Some(THREAD))
            .unwrap(),
        Some(checked)
    );
    assert_eq!(history.read_draft(CHANNEL, Some(THREAD)).unwrap(), draft);
}

#[test]
fn a_late_exact_receipt_cannot_restore_an_earlier_manual_choice_after_deletion() {
    let dir = tempdir().unwrap();
    let mut earlier = open(dir.path());
    let mut later = open(dir.path());
    seed(&mut earlier);
    let draft = save(
        &mut earlier,
        CHANNEL,
        Some(THREAD),
        None,
        "Waiting for confirmation",
    );
    let selected_at = TIME - 12_345;
    let attempt = ready(
        earlier
            .reserve_schedule_attempt(
                ScheduleSource {
                    manual_selected_at: Some(selected_at),
                    ..source(draft.revision.as_deref())
                },
                || Ok(()),
            )
            .unwrap(),
    );
    for observed in [
        Some(RecentSchedule::new(TIME + 60_000, selected_at + 1)),
        None,
    ] {
        let load = later.begin_composer_preferences_read().unwrap();
        let preferences = serde_json::from_value(serde_json::json!({
            "formattingBarHidden": {"post": false, "comment": false, "edit": false},
            "emojiTone": "default",
            "recentSchedule": observed,
        }))
        .unwrap();
        later
            .store_composer_preferences_read(load, &preferences)
            .unwrap();
    }
    drop(later);
    drop(earlier);

    let mut reopened = open(dir.path());
    assert!(matches!(
        reopened.confirm_schedule_attempt(&receipt(&attempt), |_| true, || Ok(())),
        Ok(ScheduleConfirmation::Confirmed { .. })
    ));
    assert!(
        reopened
            .read_draft(CHANNEL, Some(THREAD))
            .unwrap()
            .message
            .is_empty()
    );
    let saved = serde_json::to_value(reopened.read_composer_preferences().unwrap()).unwrap();
    assert!(saved.get("recentSchedule").is_none());
}

#[test]
fn manual_selection_survives_reopen_and_only_its_exact_confirmation_returns_it() {
    let directory = tempdir().unwrap();
    let mut history = open(directory.path());
    seed(&mut history);
    let chosen = TIME - 12_345;
    for manual_selected_at in [Some(chosen), None] {
        let prior = history.read_draft(CHANNEL, Some(THREAD)).unwrap();
        let draft = save(
            &mut history,
            CHANNEL,
            Some(THREAD),
            prior.revision.as_deref(),
            "Saved until receipt",
        );
        let entry = ready(
            history
                .reserve_schedule_attempt(
                    ScheduleSource {
                        manual_selected_at,
                        ..source(draft.revision.as_deref())
                    },
                    || Ok(()),
                )
                .unwrap(),
        );
        drop(history);
        history = open(directory.path());
        let verification = history
            .begin_schedule_verification(TEAM, CHANNEL, Some(THREAD), &entry.id)
            .unwrap()
            .unwrap();
        assert_eq!(verification.attempt, entry);
        assert_eq!(verification.attempt.manual_selected_at, manual_selected_at);
        if manual_selected_at.is_some() {
            history.write(|tx| {
                tx.execute_batch(
                    "CREATE TEMP TRIGGER reject_recent_schedule BEFORE INSERT ON pending_recent_schedule
                     BEGIN SELECT RAISE(ABORT, 'fixture refuses preference write'); END;",
                )
            }).unwrap();
            assert!(matches!(
                history.confirm_schedule_attempt(&receipt(&entry), |_| true, || Ok(())),
                Err(HistoryError::Storage)
            ));
            assert_eq!(history.read_draft(CHANNEL, Some(THREAD)).unwrap(), draft);
            assert_eq!(
                history
                    .read_schedule_attempt(TEAM, CHANNEL, Some(THREAD))
                    .unwrap()
                    .as_ref(),
                Some(&entry)
            );
            history
                .write(|tx| tx.execute_batch("DROP TRIGGER reject_recent_schedule"))
                .unwrap();
        }
        let result = history
            .confirm_schedule_attempt(&receipt(&entry), |_| true, || Ok(()))
            .unwrap();
        let ScheduleConfirmation::Confirmed {
            draft: Some(cleared),
            recent_manual_choice,
        } = result
        else {
            panic!("expected confirmation and a cleared draft");
        };
        assert!(cleared.message.is_empty());
        assert_eq!(
            recent_manual_choice,
            manual_selected_at.map(|updated_at| RecentSchedule::new(TIME, updated_at))
        );
        assert_eq!(
            history
                .read_schedule_attempt(TEAM, CHANNEL, Some(THREAD))
                .unwrap(),
            None
        );
        drop(history);
        history = open(directory.path());
        assert_eq!(
            serde_json::to_value(history.read_composer_preferences().unwrap()).unwrap()["recentSchedule"],
            serde_json::json!(RecentSchedule::new(TIME, chosen))
        );
        assert_eq!(
            history
                .confirm_schedule_attempt(&receipt(&entry), |_| true, || Ok(()))
                .unwrap(),
            ScheduleConfirmation::Changed
        );
    }
}

#[test]
fn upgrades_populated_attempts_without_inventing_a_manual_selection() {
    use crate::history::{
        filename,
        schema::{self, Migration},
    };
    let revision = "f".repeat(32);
    let id = "g".repeat(26);
    for version in [53, 56] {
        let directory = tempdir().unwrap();
        let prior = &MIGRATIONS[..version];
        let mut database = HistoryDatabase::open_with(directory.path(), SITE, prior).unwrap();
        let owner = database.restore(&account()).unwrap();
        database.write(&owner, |tx| {
            tx.execute("INSERT INTO composer_draft(channel_id,root_id,message,revision) VALUES (?1,?2,'Original',?3)", params![CHANNEL, THREAD, revision])?;
            tx.execute("INSERT INTO schedule_attempt(channel_id,root_id,id,team_id,direct,scheduled_at,draft_revision,selected,file_ids,checked_missing)
             VALUES (?1,?2,?3,?4,0,?5,?6,'[]','[]',1)", params![CHANNEL, THREAD, id, TEAM, TIME, revision])?;
            Ok(())
        }).unwrap();
        drop(database);

        let mut failing = MIGRATIONS[..56]
            .iter()
            .map(|entry| Migration {
                statements: entry.statements,
                objects: entry.objects,
            })
            .collect::<Vec<_>>();
        failing.push(Migration {
            statements: &[
                "ALTER TABLE schedule_attempt ADD COLUMN manual_selected_at INTEGER",
                "SELECT missing_migration_target FROM schedule_attempt",
            ],
            objects: MIGRATIONS[56].objects,
        });
        assert!(matches!(
            HistoryDatabase::open_with(directory.path(), SITE, &failing),
            Err(HistoryError::Storage)
        ));
        let raw = rusqlite::Connection::open(directory.path().join("history").join(filename(SITE)))
            .unwrap();
        assert_eq!(schema::version(&raw).unwrap(), version as i64);
        assert!(!raw.query_row("SELECT EXISTS (SELECT 1 FROM pragma_table_info('schedule_attempt') WHERE name='manual_selected_at')", [], |row| row.get::<_, bool>(0)).unwrap());

        let mut current = open(directory.path());
        seed(&mut current);
        let attempt = current
            .read_schedule_attempt(TEAM, CHANNEL, Some(THREAD))
            .unwrap()
            .unwrap();
        assert_eq!(attempt.id, id);
        assert!(attempt.checked_missing);
        assert_eq!(attempt.scheduled_at, TIME);
        assert_eq!(attempt.manual_selected_at, None);
        assert!(matches!(
            HistoryDatabase::open_with(directory.path(), SITE, prior),
            Err(HistoryError::UnsupportedSchema)
        ));
        assert_eq!(schema::version(&raw).unwrap(), MIGRATIONS.len() as i64);
        assert!(matches!(
            current
                .confirm_schedule_attempt(&receipt(&attempt), |_| true, || Ok(()))
                .unwrap(),
            ScheduleConfirmation::Confirmed {
                draft: Some(_),
                recent_manual_choice: None
            }
        ));
    }
}

#[test]
fn schedule_schema_57_keeps_existing_attempts_readable_by_the_current_runtime() {
    let directory = tempdir().unwrap();
    let mut previous =
        HistoryDatabase::open_with(directory.path(), SITE, &MIGRATIONS[..56]).unwrap();
    let owner = previous.restore(&account()).unwrap();
    let id = "g".repeat(26);
    previous.write(&owner, |tx| {
        tx.execute(
            "INSERT INTO schedule_attempt(channel_id,root_id,id,team_id,direct,scheduled_at,selected,file_ids,checked_missing)
             VALUES (?1,?2,?3,?4,0,?5,'[]','[]',1)",
            params![CHANNEL, THREAD, id, TEAM, TIME],
        )?;
        Ok(())
    }).unwrap();
    drop(previous);

    let mut upgraded = open(directory.path());
    seed(&mut upgraded);
    let attempt = upgraded
        .read_schedule_attempt(TEAM, CHANNEL, Some(THREAD))
        .unwrap()
        .unwrap();
    assert_eq!(attempt.id, id);
    assert_eq!(attempt.scheduled_at, TIME);
    assert!(attempt.checked_missing);
    let manual: Option<i64> = upgraded
        .read(|tx| {
            tx.query_row(
                "SELECT manual_selected_at FROM schedule_attempt WHERE id=?1",
                [&id],
                |row| row.get(0),
            )
        })
        .unwrap();
    assert_eq!(manual, None);
    assert!(matches!(
        HistoryDatabase::open_with(directory.path(), SITE, &MIGRATIONS[..56]),
        Err(HistoryError::UnsupportedSchema)
    ));
}
