use super::{
    ALICE, BOB, account,
    posts::{CHANNEL, ROOT},
};
use crate::history::{
    AccountHistory, ChannelHistoryPage, HistoryDatabase, HistoryError, PageWrite,
    PostAcknowledgements, PostChange,
    posts::{CachedPostRead, READ},
    schema::{MIGRATIONS, Migration},
    windows::read::LATEST,
};
use rusqlite::params;
use serde_json::{Value, json};

const BASE: &str = "https://history.example.test/acknowledgements";
const REPLY: &str = "pppppppppppppppppppppppppp";

fn post(id: &str, version: i64, acknowledgements: Option<&Value>) -> Value {
    let mut row = json!({
        "kind": "save", "id": id, "channelId": CHANNEL, "userId": ALICE,
        "rootId": (id == REPLY).then_some(ROOT), "createAt": 1, "updateAt": version,
        "editAt": 0, "type": "", "message": "cached", "hashtags": "", "isPinned": false,
        "displayPriority": "important",
    });
    if let Some(acknowledgements) = acknowledgements {
        row["acknowledgements"] = acknowledgements.clone();
    }
    row
}

fn requested(participants: Value) -> Value {
    json!({ "kind": "requested", "participants": participants })
}

fn window(source: Value, order: &[&str], changes: &[Value]) -> ChannelHistoryPage {
    serde_json::from_value(json!({
        "source": source, "channelId": CHANNEL, "collapsedThreads": false,
        "order": order, "changes": changes,
    }))
    .unwrap()
}

fn read(view: &mut AccountHistory, id: &str) -> Result<Option<Value>, HistoryError> {
    Ok(view
        .read_post(id)?
        .and_then(|post| post.acknowledgements)
        .map(|state| serde_json::to_value(state).unwrap()))
}

#[test]
fn complete_thread_and_channel_share_acknowledgements_across_reads_and_account_switches()
-> Result<(), HistoryError> {
    let dir = tempfile::tempdir().unwrap();
    let identity = account(BASE, ALICE);
    let mut channel = AccountHistory::open(dir.path(), &identity)?;
    let mut thread = AccountHistory::open(dir.path(), &identity)?;
    let two = requested(json!([
        { "userId": ALICE, "acknowledgedAt": 120 },
        { "userId": BOB, "acknowledgedAt": 125 },
    ]));
    let zero = requested(json!([]));
    let disabled = json!({ "kind": "notRequested" });
    let first = channel.begin_channel_load(CHANNEL)?;
    channel.apply_channel_window(
        first,
        &window(
            json!({ "kind": "latest" }),
            &[ROOT],
            &[post(ROOT, 10, Some(&two))],
        ),
    )?;
    assert_eq!(read(&mut thread, ROOT)?, Some(two.clone()));

    let stale = channel.begin_channel_load(CHANNEL)?;
    let fresh = thread.begin_channel_load(CHANNEL)?;
    let PageWrite::Thread {
        acknowledgements, ..
    } = thread.apply_channel_window(
        fresh,
        &window(
            json!({ "kind": "thread", "rootId": ROOT }),
            &[],
            &[
                post(ROOT, 10, Some(&zero)),
                post(REPLY, 10, Some(&disabled)),
            ],
        ),
    )?
    else {
        panic!("Expected a stored thread page");
    };
    assert_eq!(
        serde_json::to_value(acknowledgements).unwrap(),
        json!([zero, disabled])
    );
    // A late response can contain newer post text. Its older participant snapshot
    // still cannot restore a removed acknowledgement.
    channel.apply_channel_window(
        stale,
        &window(
            json!({ "kind": "latest" }),
            &[ROOT],
            &[post(ROOT, 11, Some(&two))],
        ),
    )?;
    assert_eq!(channel.read_post(ROOT)?.unwrap().update_at, 11);

    let partial = channel.begin_channel_load(CHANNEL)?;
    channel.apply_channel_window(
        partial,
        &window(
            json!({ "kind": "latest" }),
            &[REPLY],
            &[post(ROOT, 12, None), post(REPLY, 12, Some(&disabled))],
        ),
    )?;
    assert_eq!(read(&mut thread, ROOT)?, Some(zero));

    let disable = channel.begin_channel_load(CHANNEL)?;
    channel.apply_channel_window(
        disable,
        &window(
            json!({ "kind": "latest" }),
            &[ROOT],
            &[post(ROOT, 12, Some(&disabled))],
        ),
    )?;
    let latest = thread.read_latest_window(CHANNEL, false, 10)?.unwrap();
    assert_eq!(
        latest.posts[0].acknowledgements,
        Some(PostAcknowledgements::NotRequested)
    );

    let reenable = thread.begin_channel_load(CHANNEL)?;
    thread.apply_channel_window(
        reenable,
        &window(
            json!({ "kind": "thread", "rootId": ROOT }),
            &[],
            &[post(ROOT, 12, Some(&two))],
        ),
    )?;
    drop(channel);
    drop(thread);

    let mut cold = AccountHistory::open(dir.path(), &identity)?;
    let window = cold.read_latest_window(CHANNEL, false, 10)?.unwrap();
    assert_eq!(
        serde_json::to_value(&window.posts[0].acknowledgements).unwrap(),
        two
    );
    let other_installation = account("https://history.example.test/other", BOB);
    let mut other = AccountHistory::open(dir.path(), &other_installation)?;
    assert_eq!(read(&mut other, ROOT)?, None);
    let other_load = other.begin_channel_load(CHANNEL)?;
    other.apply_channel_page(
        other_load,
        &[serde_json::from_value(post(ROOT, 12, Some(&disabled))).unwrap()],
    )?;
    assert_eq!(read(&mut other, ROOT)?, Some(disabled));
    assert_eq!(read(&mut cold, ROOT)?, Some(two));

    let remove = cold.begin_channel_load(CHANNEL)?;
    cold.apply_channel_page(
        remove,
        &[PostChange::Remove {
            id: ROOT.into(),
            channel_id: CHANNEL.into(),
        }],
    )?;
    assert!(cold.read_post(ROOT)?.is_none());
    assert!(cold.read_post(REPLY)?.is_none());
    assert!(other.read_post(ROOT)?.unwrap().acknowledgements.is_some());
    HistoryDatabase::purge_account(dir.path(), &other_installation)?;
    let mut replacement = AccountHistory::open(
        dir.path(),
        &account(other_installation.installation(), ALICE),
    )?;
    assert!(replacement.read_post(ROOT)?.is_none());
    Ok(())
}

#[test]
fn an_exact_read_and_history_pages_use_the_same_acknowledgement_observation_order()
-> Result<(), HistoryError> {
    let dir = tempfile::tempdir().unwrap();
    let alice = account(BASE, ALICE);
    let mut channel = AccountHistory::open(dir.path(), &alice)?;
    let mut anchor = AccountHistory::open(dir.path(), &alice)?;
    let one = requested(json!([{ "userId": ALICE, "acknowledgedAt": 120 }]));
    let zero = requested(json!([]));
    let latest = |version, participants| {
        window(
            json!({ "kind": "latest" }),
            &[ROOT],
            &[post(ROOT, version, Some(participants))],
        )
    };
    let point = |version, participants: &Value| {
        serde_json::from_value(json!({
            "channelId": CHANNEL,
            "createAt": version,
            "updateAt": version,
            "acknowledgements": participants
        }))
        .unwrap()
    };

    let original = channel.begin_channel_load(CHANNEL)?;
    channel.apply_channel_window(original, &latest(10, &one))?;
    let stale = channel.begin_channel_load(CHANNEL)?;
    let current = anchor.begin_cached_post_observation(ROOT.into())?;
    assert!(matches!(
        anchor.observe_cached_post(current, point(12, &zero))?,
        CachedPostRead::Cached { changed: true, .. },
    ));
    let stale_replica = channel.begin_channel_load(CHANNEL)?;
    channel.apply_channel_window(stale_replica, &latest(11, &one))?;
    assert_eq!(read(&mut channel, ROOT)?, Some(zero.clone()));
    channel.apply_channel_window(stale, &latest(12, &one))?;
    assert_eq!(read(&mut channel, ROOT)?, Some(zero.clone()));

    let held_anchor = anchor.begin_cached_post_observation(ROOT.into())?;
    let latest_request = channel.begin_channel_load(CHANNEL)?;
    channel.apply_channel_window(latest_request, &latest(12, &zero))?;
    let observed = anchor.observe_cached_post(held_anchor, point(12, &one))?;
    let CachedPostRead::Cached {
        changed,
        acknowledgements,
        ..
    } = observed
    else {
        panic!("Expected a still-cached exact post");
    };
    assert!(!changed);
    assert_eq!(serde_json::to_value(acknowledgements).unwrap(), zero);

    let stale_version = anchor.begin_cached_post_observation(ROOT.into())?;
    assert!(matches!(
        anchor.observe_cached_post(stale_version, point(11, &one))?,
        CachedPostRead::Cached { changed: false, .. },
    ));
    assert_eq!(read(&mut channel, ROOT)?, Some(zero));
    Ok(())
}

#[test]
fn migration_preserves_v53_history_after_rollback_upgrade_and_old_open() -> Result<(), HistoryError>
{
    const PRIOR: &[Migration] = MIGRATIONS.split_at(53).0;
    const UPGRADE: &str = MIGRATIONS[53].statements[0];
    let dir = tempfile::tempdir().unwrap();
    let identity = account(BASE, ALICE);
    let mut old = HistoryDatabase::open_with(dir.path(), BASE, PRIOR)?;
    let owner = old.restore(&identity)?;
    old.write(&owner, |tx| {
        tx.execute(
            "WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<500)
             INSERT INTO history_post(id,channel_id,user_id,create_at,update_at,edit_at,type,message,hashtags,is_pinned,display_priority)
             SELECT CASE WHEN n=500 THEN ?1 ELSE printf('%026d',n) END,?2,?3,n,n,0,'','cached','',0,'important' FROM seq",
            params![ROOT, CHANNEL, ALICE],
        )?;
        tx.execute("INSERT INTO history_window(id,channel_id,collapsed,recent) VALUES(1,?1,0,1)", [CHANNEL])?;
        tx.execute("INSERT INTO history_window_post SELECT id,0,1,create_at,0 FROM history_post", [])?;
        tx.execute("INSERT INTO history_post_attachment(post_id,payload) SELECT id,NULL FROM history_post", [])?;
        Ok(())
    })?;
    let mut failing: Vec<_> = PRIOR
        .iter()
        .map(|migration| Migration {
            statements: migration.statements,
            objects: migration.objects,
        })
        .collect();
    failing.push(Migration {
        statements: &[UPGRADE, "INSERT INTO missing_table VALUES(1)"],
        objects: MIGRATIONS[53].objects,
    });
    assert!(matches!(
        HistoryDatabase::open_with(dir.path(), BASE, &failing),
        Err(HistoryError::Storage),
    ));
    old.read(&owner, |tx| {
        assert_eq!(crate::history::schema::version(tx)?, 53);
        let count: u32 = tx.query_row(
            "SELECT count(*) FROM pragma_table_info('history_post') WHERE name IN ('acknowledgements','acknowledgement_observation','acknowledgement_update_at')",
            [],
            |row| row.get(0),
        )?;
        assert_eq!(count, 0);
        Ok(())
    })?;
    drop(old);

    let mut upgraded = AccountHistory::open(dir.path(), &identity)?;
    let latest = upgraded.read_latest_window(CHANNEL, false, 40)?.unwrap();
    assert_eq!(latest.posts[0].id, ROOT);
    assert_eq!(latest.posts[0].message, "cached");
    assert_eq!(
        latest.posts[0].display_priority,
        Some(crate::history::posts::DisplayPriority::Important)
    );
    assert!(
        latest
            .posts
            .iter()
            .all(|post| post.acknowledgements.is_none())
    );
    let state = requested(json!([
        { "userId": ALICE, "acknowledgedAt": 120 },
        { "userId": BOB, "acknowledgedAt": 125 },
    ]));
    let load = upgraded.begin_channel_load(CHANNEL)?;
    upgraded.apply_channel_page(
        load,
        &[serde_json::from_value(post(ROOT, 500, Some(&state))).unwrap()],
    )?;
    upgraded.write(|tx| tx.execute_batch("ANALYZE"))?;
    upgraded.read(|tx| {
        for (query, values, index) in [
            (READ, vec![ROOT], "USING PRIMARY KEY"),
            (LATEST, vec!["1", "40"], "history_window_order"),
        ] {
            let plan = tx
                .prepare(&format!("EXPLAIN QUERY PLAN {query}"))?
                .query_map(rusqlite::params_from_iter(values), |row| {
                    row.get::<_, String>(3)
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?
                .join(" ");
            assert!(plan.contains(index) && !plan.contains("SCAN"), "{plan}");
            println!("v54 {plan}");
        }
        Ok(())
    })?;
    drop(upgraded);
    assert!(matches!(
        HistoryDatabase::open_with(dir.path(), BASE, PRIOR),
        Err(HistoryError::UnsupportedSchema),
    ));
    let mut cold = AccountHistory::open(dir.path(), &identity)?;
    assert_eq!(read(&mut cold, ROOT)?, Some(state));
    assert_eq!(cold.read_post(ROOT)?.unwrap().message, "cached");
    Ok(())
}
