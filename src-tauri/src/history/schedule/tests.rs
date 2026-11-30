use super::*;
use crate::{
    history::{
        HistoryDatabase,
        schema::{MIGRATIONS, Migration},
    },
    sessions::Account,
};
use serde_json::json;
use std::{
    io::{BufRead, BufReader, Write},
    path::Path,
    process::{Command, Stdio},
};
use tempfile::tempdir;

const SITE: &str = "https://schedule.example.test/work";
const OTHER_SITE: &str = "https://schedule.example.test/other";
const USER: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaa";
const PEER: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbb";
const TEAM: &str = "cccccccccccccccccccccccccc";
const OTHER: &str = "dddddddddddddddddddddddddd";
const CHANNEL: &str = "eeeeeeeeeeeeeeeeeeeeeeeeee";
const THREAD: &str = "ffffffffffffffffffffffffff";
const DIRECT: &str = "gggggggggggggggggggggggggg";
const FILE: &str = "hhhhhhhhhhhhhhhhhhhhhhhhhh";
const FIRST: &str = "iiiiiiiiiiiiiiiiiiiiiiiiii";
const SECOND: &str = "jjjjjjjjjjjjjjjjjjjjjjjjjj";
const THIRD: &str = "kkkkkkkkkkkkkkkkkkkkkkkkkk";
const SHARED: &str = "llllllllllllllllllllllllll";
const FOURTH: &str = "mmmmmmmmmmmmmmmmmmmmmmmmmm";
const SENTINEL: &str = "unique-private-scheduled-owner-content";

fn open(root: &Path, site: &str, user: &str) -> AccountHistory {
    AccountHistory::open(root, &Account::new(site, user).unwrap()).unwrap()
}

fn post(id: &str, user: &str, created: i64, time: i64) -> ScheduledPost {
    serde_json::from_value(json!({
        "id": id, "userId": user, "channelId": CHANNEL, "rootId": THREAD,
        "message": "", "createAt": created, "updateAt": created + 1, "deleteAt": 0,
        "scheduledAt": time, "processedAt": 900, "errorCode": "no_channel_member",
        "props": {"nested":[null,false,0,{"test":true}]},
        "fileIds": [FILE], "priority": {"priority":"important","requested_ack":false},
        "metadata": {"files":[{"id":FILE,"extension":{"future":[0,1]}}]}
    }))
    .unwrap()
}

fn direct(message: &str) -> ScheduledPost {
    let mut row = post(SHARED, USER, 100, 200);
    row.channel_id = DIRECT.to_owned();
    row.root_id.clear();
    row.message = message.to_owned();
    row.repeat_type = Some("weekly".to_owned());
    row.repeat_timezone = Some("Europe/Berlin".to_owned());
    row.props = None;
    row.file_ids = None;
    row
}

fn snapshot(
    team: Vec<ScheduledPost>,
    direct_channels: Option<Vec<ScheduledPost>>,
) -> ScheduleSnapshot {
    ScheduleSnapshot {
        team: Some(team),
        direct_channels,
    }
}

fn publish(view: &mut AccountHistory, team: &str, report: ScheduleSnapshot) {
    let load = view
        .begin_schedule_load(team.to_owned(), report.direct_channels.is_some())
        .unwrap();
    assert!(view.publish_schedule(load, report, || false).unwrap());
}

#[test]
fn shared_snapshot_obeys_start_order_independently_of_each_team() {
    for reverse in [false, true] {
        let data = tempdir().unwrap();
        let mut a = open(data.path(), SITE, USER);
        let mut b = open(data.path(), SITE, USER);
        let first = a.begin_schedule_load(TEAM.to_owned(), true).unwrap();
        let second = b.begin_schedule_load(OTHER.to_owned(), true).unwrap();
        let report_a = snapshot(
            vec![
                post(THIRD, USER, 8, 100),
                post(SECOND, USER, 4, 100),
                post(FIRST, USER, 4, 100),
            ],
            Some(vec![direct("older shared snapshot")]),
        );
        let report_b = snapshot(
            vec![post(FOURTH, USER, 1, 300)],
            Some(vec![direct("latest shared snapshot")]),
        );
        if reverse {
            assert!(b.publish_schedule(second, report_b, || false).unwrap());
            assert!(a.publish_schedule(first, report_a, || false).unwrap());
        } else {
            assert!(a.publish_schedule(first, report_a, || false).unwrap());
            assert!(b.publish_schedule(second, report_b, || false).unwrap());
        }

        let expected = vec![
            post(FIRST, USER, 4, 100),
            post(SECOND, USER, 4, 100),
            post(THIRD, USER, 8, 100),
        ];
        // No sidebar data, and the server's error retains our record from a left channel.
        assert_eq!(
            a.read_schedule(TEAM).unwrap(),
            snapshot(expected, Some(vec![direct("latest shared snapshot")]))
        );
        assert_eq!(
            a.read_schedule(OTHER).unwrap(),
            snapshot(
                vec![post(FOURTH, USER, 1, 300)],
                Some(vec![direct("latest shared snapshot")])
            )
        );

        publish(&mut b, TEAM, snapshot(vec![], None));
        drop((a, b));
        let mut cold = open(data.path(), SITE, USER);
        assert_eq!(
            cold.read_schedule(TEAM).unwrap(),
            snapshot(vec![], Some(vec![direct("latest shared snapshot")]))
        );
        publish(&mut cold, OTHER, snapshot(vec![], Some(vec![])));
        assert_eq!(
            cold.read_schedule(TEAM).unwrap(),
            snapshot(vec![], Some(vec![]))
        );
    }
}

#[test]
fn stale_empty_invalid_and_cancelled_groups_preserve_the_committed_snapshot() {
    let data = tempdir().unwrap();
    let mut view = open(data.path(), SITE, USER);
    let unloaded = view.read_schedule(TEAM).unwrap();
    assert_eq!(unloaded.team, None);
    assert_eq!(unloaded.direct_channels, None);

    let warm = || {
        snapshot(
            vec![post(FIRST, USER, 31, 100)],
            Some(vec![direct("warm shared")]),
        )
    };
    let earlier = view.begin_schedule_load(TEAM.to_owned(), true).unwrap();
    publish(&mut view, TEAM, warm());
    assert!(
        !view
            .publish_schedule(earlier, snapshot(vec![], Some(vec![])), || false)
            .unwrap()
    );

    let bad = [
        snapshot(vec![post(FIRST, PEER, 31, 100)], Some(vec![])),
        snapshot(
            vec![post(FIRST, USER, 31, 100)],
            Some(vec![post(FIRST, USER, 31, 100)]),
        ),
        snapshot(vec![], None),
    ];
    for snapshot in bad {
        let load = view.begin_schedule_load(TEAM.to_owned(), true).unwrap();
        assert_eq!(
            view.publish_schedule(load, snapshot, || false),
            Err(HistoryError::InvalidPost)
        );
        assert_eq!(view.read_schedule(TEAM).unwrap(), warm());
    }

    let load = view.begin_schedule_load(TEAM.to_owned(), true).unwrap();
    let mut checked = 0;
    assert_eq!(
        view.publish_schedule(load, snapshot(vec![], Some(vec![])), || {
            checked += 1;
            checked == 2
        }),
        Err(HistoryError::Cancelled)
    );
    assert_eq!(checked, 2);
    assert_eq!(view.read_schedule(TEAM).unwrap(), warm());
}

#[test]
fn installation_owners_survive_restart_then_retirement_purges_only_the_signed_out_account() {
    let data = tempdir().unwrap();
    let root = data.path();
    let mut first = open(root, SITE, USER);
    let mut other = open(root, OTHER_SITE, PEER);
    let mut owned = post(FIRST, USER, 1, 100);
    owned.message = SENTINEL.to_owned();
    publish(&mut first, TEAM, snapshot(vec![owned], None));
    publish(
        &mut other,
        TEAM,
        snapshot(vec![post(SECOND, PEER, 2, 100)], Some(vec![])),
    );
    let stale = first.begin_schedule_load(TEAM.to_owned(), false).unwrap();
    drop((first, other));
    let mut first = open(root, SITE, USER);
    let mut other = open(root, OTHER_SITE, PEER);
    assert_eq!(
        first.read_schedule(TEAM).unwrap().team.unwrap()[0].message,
        SENTINEL
    );
    assert_eq!(
        other.read_schedule(TEAM).unwrap().team.unwrap()[0].id,
        SECOND
    );
    let account = Account::new(SITE, USER).unwrap();
    HistoryDatabase::purge_account(root, &account).unwrap();
    assert_eq!(first.read_schedule(TEAM), Err(HistoryError::StaleOwner));
    let old_file = root.join("history").join(crate::history::filename(SITE));
    assert!(
        !std::fs::read(old_file)
            .unwrap()
            .windows(SENTINEL.len())
            .any(|bytes| bytes == SENTINEL.as_bytes())
    );
    let mut first = open(root, SITE, USER);
    assert_eq!(first.read_schedule(TEAM).unwrap().team, None);
    assert_eq!(
        first.publish_schedule(stale, snapshot(vec![], None), || false),
        Err(HistoryError::StaleOwner)
    );
    assert_eq!(
        other.read_schedule(TEAM).unwrap(),
        snapshot(vec![post(SECOND, PEER, 2, 100)], Some(vec![]))
    );
}

#[test]
fn migration_preserves_history_rejects_old_clients_and_uses_the_scope_order_index() {
    let data = tempdir().unwrap();
    let root = data.path();
    let account = Account::new(SITE, USER).unwrap();
    let migration = 47;
    let mut old = HistoryDatabase::open_with(root, SITE, &MIGRATIONS[..migration]).unwrap();
    let owner = old.restore(&account).unwrap();
    old.write(&owner, |tx| {
        tx.execute(
            "INSERT INTO history_post(id, channel_id, user_id, create_at, update_at, edit_at,
                 type, message, hashtags, is_pinned)
             VALUES (?1,?2,?3,11,12,0,'','existing conversation','',0)",
            [FIRST, CHANNEL, USER],
        )?;
        Ok(())
    })
    .unwrap();
    drop(old);

    let schedule = &MIGRATIONS[migration];
    let mut fail = MIGRATIONS[..migration]
        .iter()
        .map(|version| Migration {
            statements: version.statements,
            objects: version.objects,
        })
        .collect::<Vec<_>>();
    const INTERRUPTED: &[&str] = &[
        MIGRATIONS[47].statements[0],
        "SELECT intentionally_missing_function()",
    ];
    fail.push(Migration {
        statements: INTERRUPTED,
        objects: schedule.objects,
    });
    assert!(matches!(
        HistoryDatabase::open_with(root, SITE, &fail),
        Err(HistoryError::Storage)
    ));
    let mut previous = HistoryDatabase::open_with(root, SITE, &MIGRATIONS[..migration]).unwrap();
    assert_eq!(
        previous
            .read(&owner, |tx| tx.query_row(
                "SELECT message FROM history_post WHERE id=?1",
                [FIRST],
                |r| r.get::<_, String>(0)
            ))
            .unwrap(),
        "existing conversation"
    );
    drop(previous);

    let mut upgraded = open(root, SITE, USER);
    assert_eq!(upgraded.read_schedule(TEAM).unwrap().team, None);
    publish(
        &mut upgraded,
        OTHER,
        snapshot(
            (1..=5_000)
                .map(|id| post(&format!("{id:026}"), USER, id, id + 10))
                .collect(),
            None,
        ),
    );
    publish(
        &mut upgraded,
        TEAM,
        snapshot(vec![post(FIRST, USER, 4, 100)], None),
    );
    upgraded.write(|tx| tx.execute_batch("ANALYZE")).unwrap();
    let plan: Vec<String> = upgraded
        .read(|tx| {
            tx.prepare(&format!("EXPLAIN QUERY PLAN {ORDERED}"))?
                .query_map([TEAM], |row| row.get(3))?
                .collect()
        })
        .unwrap();
    assert_eq!(plan.len(), 1, "{plan:?}");
    assert!(
        plan[0].contains("USING INDEX scheduled_post_order (scope=?)"),
        "{plan:?}"
    );
    assert_eq!(upgraded.read_schedule(TEAM).unwrap().team.unwrap().len(), 1);
    drop(upgraded);
    assert!(matches!(
        HistoryDatabase::open_with(root, SITE, &MIGRATIONS[..migration]),
        Err(HistoryError::UnsupportedSchema)
    ));
    let mut upgraded = open(root, SITE, USER);
    let message: String = upgraded
        .read(|tx| {
            tx.query_row(
                "SELECT message FROM history_post WHERE id=?1",
                [FIRST],
                |r| r.get(0),
            )
        })
        .unwrap();
    assert_eq!(message, "existing conversation");
    assert_eq!(
        upgraded.read_schedule(OTHER).unwrap().team.unwrap().len(),
        5000
    );
}

#[test]
fn interrupted_schedule_transaction_rolls_back_both_groups_on_disk() {
    let data = tempdir().unwrap();
    let root = data.path();
    let warm = || {
        snapshot(
            vec![post(FIRST, USER, 1, 100)],
            Some(vec![direct("confirmed before crash")]),
        )
    };
    publish(&mut open(root, SITE, USER), TEAM, warm());
    let mut child = Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "history::schedule::tests::schedule_writer_before_commit",
            "--nocapture",
        ])
        .env("UMMKA_SCHEDULE_INTERRUPTION_TEST", root)
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let output = BufReader::new(child.stdout.take().unwrap());
    let marking = output
        .lines()
        .map_while(Result::ok)
        .any(|line| line == "schedule-both-groups-written");
    assert!(marking, "the worker died before entering the transaction");
    child.kill().unwrap();
    assert!(!child.wait().unwrap().success());
    assert_eq!(open(root, SITE, USER).read_schedule(TEAM).unwrap(), warm());
}

#[test]
fn schedule_writer_before_commit() {
    let Some(root) = std::env::var_os("UMMKA_SCHEDULE_INTERRUPTION_TEST") else {
        return;
    };
    let mut view = open(Path::new(&root), SITE, USER);
    let load = view.begin_schedule_load(TEAM.to_owned(), true).unwrap();
    view.publish_schedule(load, snapshot(vec![], Some(vec![])), {
        let mut first_check = true;
        move || {
            if std::mem::take(&mut first_check) {
                return false;
            }
            // Signal from inside the existing transaction, after both groups were replaced.
            println!("schedule-both-groups-written");
            std::io::stdout().flush().unwrap();
            loop {
                std::thread::park();
            }
        }
    })
    .unwrap();
}
