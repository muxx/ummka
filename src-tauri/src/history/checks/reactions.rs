use super::{
    ALICE, BOB, account,
    posts::{CHANNEL, ROOT},
};
use crate::history::{
    AccountHistory, ChannelHistoryPage, HistoryDatabase, HistoryError, PageWrite, PostChange,
    posts::READ,
    schema::{MIGRATIONS, Migration},
    windows::read::LATEST,
};
use rusqlite::params;
use serde_json::{Value, json};

const BASE: &str = "https://history.example.test/reactions";
const REPLY: &str = "pppppppppppppppppppppppppp";
const OTHER_CHANNEL: &str = "eeeeeeeeeeeeeeeeeeeeeeeeee";

fn reaction(post: &str, user: &str, name: &str, channel: &str) -> Value {
    json!({
        "postId": post,
        "channelId": channel,
        "userId": user,
        "emojiName": name,
        "createAt": 1_795_970_051_235_i64,
        "updateAt": 1_795_970_051_245_i64,
        "deleteAt": 0,
        "remoteId": if channel.is_empty() { None } else { Some("remote") },
    })
}

fn post(id: &str, version: i64, reactions: Option<Value>) -> Value {
    let mut row = json!({
        "kind": "save", "id": id, "channelId": CHANNEL, "userId": ALICE,
        "rootId": (id == REPLY).then_some(ROOT), "createAt": 1, "updateAt": version,
        "editAt": 0, "type": "", "message": "cached", "hashtags": "", "isPinned": false,
    });
    if let Some(reactions) = reactions {
        row["reactions"] = reactions;
    }
    row
}

fn window(source: Value, order: &[&str], changes: &[Value]) -> ChannelHistoryPage {
    serde_json::from_value(json!({
        "source": source,
        "channelId": CHANNEL,
        "collapsedThreads": false,
        "order": order,
        "changes": changes,
    }))
    .unwrap()
}

fn stored(view: &mut AccountHistory, id: &str) -> Result<Option<Value>, HistoryError> {
    Ok(view.read_post(id)?.and_then(|post| {
        serde_json::to_value(post)
            .unwrap()
            .get("reactions")
            .cloned()
    }))
}

#[test]
fn restores_channel_and_thread_reactions_and_orders_equal_versions_across_owners()
-> Result<(), HistoryError> {
    let dir = tempfile::tempdir().unwrap();
    let identity = account(BASE, ALICE);
    let mut channel = AccountHistory::open(dir.path(), &identity)?;
    let mut thread = AccountHistory::open(dir.path(), &identity)?;
    let first = json!([
        reaction(ROOT, ALICE, "thumbsup_tone3", CHANNEL),
        reaction(ROOT, BOB, "thumbsup_tone3", ""),
        reaction(ROOT, ALICE, "release_ok", ""),
    ]);
    let reply = json!([reaction(REPLY, BOB, "release_ok", CHANNEL)]);
    let earlier = channel.begin_channel_load(CHANNEL)?;
    let later = thread.begin_channel_load(CHANNEL)?;
    let thread_first = window(
        json!({"kind": "thread", "rootId": ROOT}),
        &[],
        &[
            post(ROOT, 10, Some(first.clone())),
            post(REPLY, 10, Some(reply.clone())),
        ],
    );
    assert!(matches!(
        thread.apply_channel_window(later, &thread_first)?,
        PageWrite::Thread { .. }
    ));
    let stale = window(
        json!({"kind": "latest"}),
        &[ROOT],
        &[post(ROOT, 10, Some(json!([])))],
    );
    assert_eq!(
        channel.apply_channel_window(earlier, &stale)?,
        PageWrite::Applied
    );

    let latest = channel.begin_channel_load(CHANNEL)?;
    let partial = window(
        json!({"kind": "latest"}),
        &[REPLY, ROOT],
        &[post(ROOT, 11, None), post(REPLY, 11, None)],
    );
    assert_eq!(
        channel.apply_channel_window(latest, &partial)?,
        PageWrite::Applied
    );
    drop(thread);
    drop(channel);
    let mut reopened = AccountHistory::open(dir.path(), &identity)?;
    assert_eq!(stored(&mut reopened, ROOT)?, Some(first.clone()));
    assert_eq!(stored(&mut reopened, REPLY)?, Some(reply.clone()));
    let recent = reopened.read_latest_window(CHANNEL, false, 60)?.unwrap();
    let recent = serde_json::to_value(recent.posts).unwrap();
    assert_eq!(recent[0]["id"], REPLY);
    assert_eq!(recent[0]["reactions"], reply);
    assert_eq!(recent[1]["id"], ROOT);
    assert_eq!(recent[1]["reactions"], first);

    let complete = reopened.begin_channel_load(CHANNEL)?;
    let older_version = reopened.begin_channel_load(CHANNEL)?;
    let empty = window(
        json!({"kind": "latest"}),
        &[ROOT],
        &[post(ROOT, 11, Some(json!([])))],
    );
    assert_eq!(
        reopened.apply_channel_window(complete, &empty)?,
        PageWrite::Applied
    );
    let stale = window(
        json!({"kind": "latest"}),
        &[ROOT],
        &[post(ROOT, 10, Some(first))],
    );
    assert_eq!(
        reopened.apply_channel_window(older_version, &stale)?,
        PageWrite::Applied
    );
    drop(reopened);
    let mut reopened = AccountHistory::open(dir.path(), &identity)?;
    assert_eq!(stored(&mut reopened, ROOT)?, Some(json!([])));
    assert_eq!(stored(&mut reopened, REPLY)?, Some(reply));
    Ok(())
}

#[test]
fn rejects_bad_reaction_rows_atomically_and_does_not_resurrect_a_deleted_thread()
-> Result<(), HistoryError> {
    let dir = tempfile::tempdir().unwrap();
    let identity = account(BASE, ALICE);
    let mut view = AccountHistory::open(dir.path(), &identity)?;
    let original = json!([reaction(ROOT, ALICE, "+1", CHANNEL)]);
    let load = view.begin_channel_load(CHANNEL)?;
    let original_post = post(ROOT, 10, Some(original.clone()));
    view.apply_channel_page(load, &[serde_json::from_value(original_post).unwrap()])?;

    let mut inactive = reaction(ROOT, BOB, "thumbsup", CHANNEL);
    inactive["deleteAt"] = json!(50);
    let row = reaction(ROOT, BOB, "wave", CHANNEL);
    for invalid in [
        json!([reaction(ROOT, BOB, "wave", OTHER_CHANNEL)]),
        json!([reaction(REPLY, BOB, "wave", CHANNEL)]),
        json!([reaction(ROOT, "invalid", "wave", CHANNEL)]),
        json!([reaction(ROOT, BOB, "👋", CHANNEL)]),
        json!([row.clone(), row]),
        json!([inactive]),
    ] {
        let ticket = view.begin_channel_load(CHANNEL)?;
        let page = window(
            json!({"kind": "latest"}),
            &[ROOT, REPLY],
            &[
                post(REPLY, 11, Some(json!([]))),
                post(ROOT, 11, Some(invalid)),
            ],
        );
        assert_eq!(
            view.apply_channel_window(ticket, &page),
            Err(HistoryError::InvalidPost)
        );
        assert_eq!(stored(&mut view, ROOT)?, Some(original.clone()));
        assert!(view.read_post(REPLY)?.is_none(), "all changes rolled back");
    }
    let outstanding = view.begin_channel_load(CHANNEL)?;
    let current = view.begin_channel_load(CHANNEL)?;
    view.apply_channel_page(
        current,
        &[PostChange::Remove {
            id: ROOT.into(),
            channel_id: CHANNEL.into(),
        }],
    )?;
    let stale = window(
        json!({"kind": "thread", "rootId": ROOT}),
        &[],
        &[
            post(ROOT, 11, Some(original)),
            post(REPLY, 11, Some(json!([reaction(REPLY, BOB, "wave", "")]))),
        ],
    );
    assert_eq!(
        view.apply_channel_window(outstanding, &stale)?,
        PageWrite::Superseded
    );
    assert!(view.read_post(ROOT)?.is_none());
    assert!(view.read_post(REPLY)?.is_none());
    Ok(())
}

#[test]
fn upgrades_populated_history_after_a_rolled_back_reaction_schema_change()
-> Result<(), HistoryError> {
    let dir = tempfile::tempdir().unwrap();
    let identity = account(BASE, ALICE);
    let v43 = &MIGRATIONS[..43];
    let mut old = HistoryDatabase::open_with(dir.path(), BASE, v43)?;
    let owner = old.restore(&identity)?;
    old.write(&owner, |tx| {
        tx.execute(
            "WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<4000)
             INSERT INTO history_post(id,channel_id,user_id,create_at,update_at,edit_at,type,message,hashtags,is_pinned)
             SELECT CASE WHEN n=4000 THEN ?1 ELSE printf('%026d',n) END,?2,?3,n,n,0,'','cached','',0 FROM seq",
            params![ROOT, CHANNEL, ALICE],
        )?;
        tx.execute(
            "INSERT INTO history_window(id,channel_id,collapsed,recent) VALUES(1,?1,0,1)",
            [CHANNEL],
        )?;
        tx.execute("INSERT INTO history_window_post SELECT id,0,1,create_at,0 FROM history_post", [])?;
        tx.execute("INSERT INTO history_post_attachment(post_id,payload) SELECT id,NULL FROM history_post", [])?;
        Ok(())
    })?;

    let mut interrupted: Vec<_> = v43
        .iter()
        .map(|step| Migration {
            statements: step.statements,
            objects: step.objects,
        })
        .collect();
    const BROKEN: &[&str] = &[
        MIGRATIONS[43].statements[0],
        MIGRATIONS[43].statements[1],
        "INSERT INTO missing_table VALUES(1)",
    ];
    interrupted.push(Migration {
        statements: BROKEN,
        objects: MIGRATIONS[43].objects,
    });
    assert!(matches!(
        HistoryDatabase::open_with(dir.path(), BASE, &interrupted),
        Err(HistoryError::Storage)
    ));
    assert_eq!(
        old.read(&owner, |tx| tx.query_row(
            "SELECT count(*) FROM history_post",
            [],
            |row| row.get::<_, u32>(0)
        ))?,
        4_000
    );
    assert_eq!(
        old.read(&owner, |tx| tx.query_row(
            "SELECT count(*) FROM pragma_table_info('history_post') WHERE name LIKE 'reaction%'",
            [],
            |row| row.get::<_, u32>(0)
        ))?,
        0
    );

    let mut upgraded = AccountHistory::open(dir.path(), &identity)?;
    let recent = upgraded.read_latest_window(CHANNEL, false, 60)?.unwrap();
    assert_eq!(recent.posts[0].id, ROOT);
    assert!(recent.posts.iter().all(|post| post.reactions.is_none()));
    assert_eq!(recent.posts[0].message, "cached");
    assert_eq!(
        old.write(&owner, |_| -> rusqlite::Result<()> {
            panic!("old writer opened v44")
        }),
        Err(HistoryError::UnsupportedSchema)
    );
    assert!(matches!(
        HistoryDatabase::open_with(dir.path(), BASE, v43),
        Err(HistoryError::UnsupportedSchema)
    ));

    let load = upgraded.begin_channel_load(CHANNEL)?;
    let change = post(
        ROOT,
        4_000,
        Some(json!([reaction(ROOT, BOB, "wave", CHANNEL)])),
    );
    upgraded.apply_channel_page(load, &[serde_json::from_value(change).unwrap()])?;
    upgraded.write(|tx| tx.execute_batch("ANALYZE"))?;
    upgraded.read(|tx| {
        let payload: String = tx.query_row(
            "SELECT reactions FROM history_post WHERE id=?1",
            [ROOT],
            |row| row.get(0),
        )?;
        assert!(!payload.contains(ROOT));
        assert!(!payload.contains(CHANNEL));
        assert!(payload.contains(BOB));
        for (sql, values, index) in [
            (READ, vec![ROOT], "USING PRIMARY KEY"),
            (LATEST, vec!["1", "60"], "history_window_order"),
        ] {
            let plan = tx
                .prepare(&format!("EXPLAIN QUERY PLAN {sql}"))?
                .query_map(rusqlite::params_from_iter(values), |row| {
                    row.get::<_, String>(3)
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?
                .join(" ");
            assert!(plan.contains(index) && !plan.contains("SCAN"), "{plan}");
        }
        Ok(())
    })?;
    drop(upgraded);
    let mut reopened = AccountHistory::open(dir.path(), &identity)?;
    assert_eq!(
        stored(&mut reopened, ROOT)?,
        Some(json!([reaction(ROOT, BOB, "wave", CHANNEL)]))
    );
    Ok(())
}
