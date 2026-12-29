use super::{ALICE, BASE, BOB, CHANNEL, REPLY, ROOT, account, post, reaction};
use crate::history::{
    AccountHistory, HistoryDatabase, HistoryError, ReactionRead,
    received::CANDIDATES,
    schema::{MIGRATIONS, Migration},
};
use rusqlite::params;
use serde_json::json;

const TEAM: &str = "tttttttttttttttttttttttttt";
const OTHER: &str = "oooooooooooooooooooooooooo";

fn catalog(view: &mut AccountHistory) -> Result<(), HistoryError> {
    view.write(|tx| {
        tx.execute("INSERT INTO team_directory(owner,published) VALUES(1,1)", [])?;
        for (i, team) in (0_i64..).zip([TEAM, OTHER]) {
            tx.execute("INSERT INTO joined_team(position,team_id,name,display_name) VALUES(?1,?2,?2,?2)",params![i,team])?;
            tx.execute("INSERT INTO sidebar_team(team_id,published) VALUES(?1,1)",[team])?;
        }
        tx.execute("INSERT INTO sidebar_channel(team_id,position,channel_id,kind,name,display_name,header,purpose,delete_at,muted)
                    VALUES(?1,0,?2,'P','channel','Channel','','',0,0)", params![TEAM,CHANNEL])?;
        Ok(())
    })
}

#[test]
fn received_reactions_follow_the_accepted_snapshot_and_access() -> Result<(), HistoryError> {
    let dir = tempfile::tempdir().unwrap();
    let identity = account(BASE, ALICE);
    let mut view = AccountHistory::open(dir.path(), &identity)?;
    catalog(&mut view)?;
    let older = view.begin_channel_load(CHANNEL)?;
    let load = view.begin_channel_load(CHANNEL)?;
    let mut latest = reaction(REPLY, BOB, "wave", CHANNEL);
    latest["updateAt"] = json!(1_795_970_051_300_i64);
    let changes = [
        post(
            ROOT,
            10,
            Some(json!([reaction(ROOT, ALICE, "wave", CHANNEL)])),
        ),
        post(
            REPLY,
            10,
            Some(json!([
                reaction(REPLY, ALICE, "wave", CHANNEL),
                reaction(REPLY, BOB, "heart", ""),
                latest
            ])),
        ),
    ]
    .map(|p| serde_json::from_value(p).unwrap());
    view.apply_channel_page(load, &changes)?;
    view.apply_channel_page(
        older,
        &[serde_json::from_value(post(REPLY, 10, Some(json!([])))).unwrap()],
    )?;
    let partial = view.begin_channel_load(CHANNEL)?;
    view.apply_channel_page(
        partial,
        &[serde_json::from_value(post(REPLY, 11, None)).unwrap()],
    )?;
    drop(view);
    let mut view = AccountHistory::open(dir.path(), &identity)?;
    let page = view.read_received_reactions(TEAM, None, 30)?;
    assert_eq!(page.items.len(), 1);
    assert_eq!(page.items[0].at, 1_795_970_051_300);
    let peers = serde_json::to_value(&page.items[0].post.reactions).unwrap();
    assert_eq!(peers.as_array().unwrap().len(), 2);
    assert_eq!(peers[0]["emojiName"], "wave");
    assert_eq!(peers[1]["emojiName"], "heart");
    let ids = [ROOT.to_owned(), REPLY.to_owned()];
    let retained = view.retained_reactions(TEAM, &ids)?;
    assert_eq!(
        serde_json::to_value(retained).unwrap(),
        serde_json::to_value(page).unwrap()
    );
    assert!(view.retained_reactions(OTHER, &ids)?.items.is_empty());
    assert_eq!(view.read_post(REPLY)?.unwrap().reactions.unwrap().len(), 3);
    assert!(
        view.read_received_reactions(OTHER, None, 30)?
            .items
            .is_empty()
    );
    let address = crate::realtime::PostReactionAddress {
        channel_id: CHANNEL.into(),
        post_id: REPLY.into(),
    };
    let ReactionRead::Needed { load } = view.begin_live_reaction_load(address, true)? else {
        panic!()
    };
    view.store_live_reactions(
        load,
        serde_json::from_value(json!([reaction(REPLY, BOB, "heart", "")])).unwrap(),
    )?;
    assert_eq!(
        view.read_received_reactions(TEAM, None, 1)?.items[0].at,
        1_795_970_051_245
    );
    view.write(|tx| {
        tx.execute(
            "INSERT INTO history_access(channel_id,thread_id,cutoff,observation) VALUES(?1,?2,1,1)",
            [CHANNEL, ROOT],
        )
    })?;
    assert!(
        view.read_received_reactions(TEAM, None, 30)?
            .items
            .is_empty()
    );
    assert!(view.retained_reactions(TEAM, &ids)?.items.is_empty());
    view.write(|tx| tx.execute("DELETE FROM history_access", []))?;
    view.revoke_deleted_bodies(&[(CHANNEL.into(), ROOT.into(), true)])?;
    assert!(
        view.read_received_reactions(TEAM, None, 30)?
            .items
            .is_empty()
    );
    Ok(())
}

#[test]
fn received_migration_retries_and_pages_by_index_across_denied_neighbors()
-> Result<(), HistoryError> {
    let dir = tempfile::tempdir().unwrap();
    let identity = account(BASE, ALICE);
    let mut old = HistoryDatabase::open_with(dir.path(), BASE, &MIGRATIONS[..98])?;
    let owner = old.restore(&identity)?;
    old.write(&owner,|tx|{
        tx.execute("WITH RECURSIVE numbers(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM numbers WHERE i<5000)
            INSERT INTO history_post(id,channel_id,user_id,create_at,update_at,edit_at,type,message,hashtags,is_pinned,
            reactions,reaction_update_at,reaction_observation,from_webhook)
            SELECT printf('%026d',i),?1,CASE WHEN i=65 THEN ?3 ELSE ?2 END,1,100,0,CASE WHEN i=64 THEN 'system_join_channel' ELSE '' END,'saved','',0,
            CASE WHEN i<=65 THEN json_array(json_array(?3,'wave',1,80,json('false'),null)) END,100,1,i=63 FROM numbers",
            params![CHANNEL,ALICE,BOB])?;
        tx.execute("INSERT INTO permalink_restriction(channel_id,post_id) VALUES(?1,printf('%026d',35))",[CHANNEL])?;
        Ok(())
    })?;
    let mut steps = MIGRATIONS[..99]
        .iter()
        .map(|m| Migration {
            statements: m.statements,
            objects: m.objects,
        })
        .collect::<Vec<_>>();
    const BROKEN: &[&str] = &[MIGRATIONS[99].statements[0], "SELECT * FROM missing_table"];
    steps.push(Migration {
        statements: BROKEN,
        objects: MIGRATIONS[99].objects,
    });
    assert!(matches!(
        HistoryDatabase::open_with(dir.path(), BASE, &steps),
        Err(HistoryError::Storage)
    ));
    assert_eq!(
        old.read(&owner, |tx| tx.query_row(
            "SELECT count(*) FROM history_post",
            [],
            |r| r.get::<_, i64>(0)
        ))?,
        5000
    );
    drop(old);
    let mut view = AccountHistory::open(dir.path(), &identity)?;
    catalog(&mut view)?;
    view.write(|tx| {
        tx.execute("INSERT INTO sidebar_channel(team_id,position,channel_id,kind,name,display_name,header,purpose,delete_at,muted)
                    VALUES(?1,0,?1,'P','busy','Busy','','',0,0), (?2,1,?3,'D','dm','','','',0,0)", [OTHER,TEAM,ROOT])?;
        tx.execute("UPDATE history_post SET channel_id=?1 WHERE CAST(id AS INT)<=30",[ROOT])?;
        tx.execute("UPDATE history_post SET channel_id=?1,reactions=json_array(json_array(?2,'wave',1,200,json('false'),null))
            WHERE CAST(id AS INT)>65",[OTHER,BOB])?;
        tx.execute_batch("ANALYZE")
    })?;
    assert_eq!(
        view.read_received_reactions(OTHER, None, 1)?.items[0].at,
        200
    );
    // A channel-wide signed cutoff leaves the reaction keys intact.
    let load = view.begin_channel_load(OTHER)?;
    let mut cut = super::window(json!({"kind":"latest"}), &[], &[]);
    cut.channel_id = OTHER.into();
    cut.first_inaccessible_post_time = Some(1);
    view.apply_channel_window(load, &cut)?;
    let bounded = |view: &mut AccountHistory| -> Result<(), HistoryError> {
        view.read(|tx| {
            let count: i64 = tx.query_row(
                "SELECT count(*) FROM history_post
                 WHERE channel_id=?1 AND last_peer_reaction_at IS NOT NULL",
                [OTHER],
                |row| row.get(0),
            )?;
            assert_eq!(count, 4935);
            let mut query = tx.prepare(CANDIDATES)?;
            assert!(!query.exists(params![OTHER, 201, ""])?);
            let steps = query.get_status(rusqlite::StatementStatus::VmStep);
            assert!(steps < 100, "{steps} instructions to reject a hidden range");
            Ok(())
        })?;
        assert!(
            view.read_received_reactions(OTHER, None, 30)?
                .items
                .is_empty()
        );
        Ok(())
    };
    bounded(&mut view)?;
    view.write(|tx| tx.execute_batch("DELETE FROM sqlite_stat1; ANALYZE sqlite_schema"))?;
    bounded(&mut view)?;
    let load = view.begin_channel_load(OTHER)?;
    let mut plain = post(ROOT, 200, None);
    plain["channelId"] = json!(OTHER);
    plain["createAt"] = json!(2);
    view.apply_channel_events(
        load,
        vec![serde_json::from_value(plain).unwrap()],
        vec![],
        &[],
    )?;
    bounded(&mut view)?;
    view.write(|tx| tx.execute_batch("ANALYZE"))?;
    bounded(&mut view)?;
    let load = view.begin_channel_load(OTHER)?;
    let mut visible = post(ROOT, 201, Some(json!([reaction(ROOT, BOB, "wave", OTHER)])));
    visible["channelId"] = json!(OTHER);
    visible["createAt"] = json!(2);
    view.apply_channel_events(
        load,
        vec![serde_json::from_value(visible).unwrap()],
        vec![],
        &[],
    )?;
    assert_eq!(
        view.read_received_reactions(OTHER, None, 30)?.items.len(),
        1
    );
    // Creation order at the cutoff must not determine page order or the dot.
    for (created, at) in [(3, 300), (4, 200), (5, 400)] {
        let id = format!("x{created:025}");
        let mut r = reaction(&id, BOB, "wave", OTHER);
        r["createAt"] = json!(created);
        r["updateAt"] = json!(at);
        let mut row = post(&id, at, Some(json!([r])));
        row["channelId"] = json!(OTHER);
        row["createAt"] = json!(created);
        let load = view.begin_channel_load(OTHER)?;
        view.apply_channel_events(
            load,
            vec![serde_json::from_value(row).unwrap()],
            vec![],
            &[],
        )?;
    }
    view.read(|tx| {
        let sql = format!(
            "EXPLAIN QUERY PLAN {}",
            crate::history::received::retained_query()
        );
        let plan = tx
            .prepare(&sql)?
            .query_map([OTHER, ROOT], |row| row.get::<_, String>(3))?
            .collect::<Result<Vec<_>, _>>()?
            .join(" ");
        assert!(
            plan.contains("SEARCH p USING PRIMARY KEY") && !plan.contains("SCAN p "),
            "{plan}"
        );
        Ok(())
    })?;
    let first = view.read_received_reactions(OTHER, None, 2)?;
    assert_eq!(first.items[1].at, 400);
    let next = view.read_received_reactions(OTHER, first.next, 2)?;
    assert_eq!(
        next.items.iter().map(|item| item.at).collect::<Vec<_>>(),
        [300, 200]
    );
    assert!(next.next.is_none());
    view.set_permalink_membership(OTHER, false)?;
    assert!(
        view.read_received_reactions(OTHER, None, 30)?
            .items
            .is_empty()
    );
    view.read(|tx| {
        let plan = tx
            .prepare(&format!("EXPLAIN QUERY PLAN {CANDIDATES}"))?
            .query_map(params![CHANNEL, 81, ""], |r| r.get::<_, String>(3))?
            .collect::<Result<Vec<_>, _>>()?
            .join(" ");
        assert!(
            plan.contains("SEARCH p USING INDEX history_received_order (channel_id=?")
                && !plan.contains("TEMP B-TREE"),
            "{plan}"
        );
        Ok(())
    })?;
    drop(view);
    assert!(matches!(
        HistoryDatabase::open_with(dir.path(), BASE, &MIGRATIONS[..98]),
        Err(HistoryError::UnsupportedSchema)
    ));
    let mut view = AccountHistory::open(dir.path(), &identity)?;
    let mut before = None;
    let mut ids = Vec::new();
    for count in [30, 30, 1] {
        let page = view.read_received_reactions(TEAM, before, 30)?;
        assert_eq!(page.items.len(), count);
        ids.extend(
            page.items
                .into_iter()
                .map(|item| item.post.id.parse::<i32>().unwrap()),
        );
        before = page.next;
    }
    assert!(before.is_none());
    assert_eq!(ids, (1..=62).rev().filter(|n| *n != 35).collect::<Vec<_>>());
    Ok(())
}

#[test]
fn populated_cutoff_seeks_by_reaction_time_for_page() -> Result<(), HistoryError> {
    use rusqlite::StatementStatus::VmStep;
    let dir = tempfile::tempdir().unwrap();
    let mut view = AccountHistory::open(dir.path(), &account(BASE, ALICE))?;
    catalog(&mut view)?;
    let load = view.begin_channel_load(CHANNEL)?;
    let mut cut = super::window(json!({"kind":"latest"}), &[], &[]);
    cut.first_inaccessible_post_time = Some(1);
    view.apply_channel_window(load, &cut)?;
    view.write(|tx|{
        tx.execute("WITH RECURSIVE numbers(i) AS (VALUES(2) UNION ALL SELECT i+1 FROM numbers WHERE i<5001)
            INSERT INTO history_post(id,channel_id,user_id,create_at,update_at,edit_at,type,message,hashtags,is_pinned,
            reactions,reaction_update_at,reaction_observation,from_webhook,last_peer_reaction_at)
            SELECT printf('%026d',i),?1,?2,i,i,0,'','saved','',0,
            json_array(json_array(?3,'wave',i,i,json('false'),null)),i,1,0,i FROM numbers",params![CHANNEL,ALICE,BOB])?;
        Ok(())
    })?;
    for analyze in [false, true] {
        if analyze {
            view.write(|tx| tx.execute_batch("ANALYZE"))?;
        }
        view.read(|tx| {
            for (before, limit, expected) in [(5002, 31, 31), (5001, 1, 1), (2, 1, 0)] {
                let mut query = tx.prepare(CANDIDATES)?;
                let rows = query
                    .query_map(params![CHANNEL, before, ""], |row| row.get::<_, i64>(1))?
                    .take(limit + 1)
                    .collect::<Result<Vec<_>, _>>()?;
                assert_eq!(rows.len().min(limit), expected);
                let steps = query.get_status(VmStep);
                assert!(steps < 1500, "{steps} instructions at {before}");
            }
            Ok(())
        })?;
        let page = view.read_received_reactions(TEAM, None, 30)?;
        assert_eq!(page.items.len(), 30);
        assert_eq!(page.items[0].at, 5001);
        assert_eq!(page.items[29].at, 4972);
    }
    // Newer reactions on hidden posts must not force a scan
    // of either side of the cutoff. The visible creation order is reversed.
    let steps = |view: &mut AccountHistory| {
        view.read(|tx| Ok(tx.prepare_cached(CANDIDATES)?.reset_status(VmStep)))
    };
    for (hidden, replies) in [(32, false), (5000, false), (5000, true)] {
        view.write(|tx| {
            tx.execute("DELETE FROM history_post WHERE create_at=1", [])?;
            tx.execute("UPDATE history_post SET create_at=5003-last_peer_reaction_at", [])?;
            tx.execute("WITH RECURSIVE numbers(i) AS (VALUES(10001) UNION ALL SELECT i+1 FROM numbers WHERE i<10000+?4)
                INSERT INTO history_post(id,channel_id,user_id,create_at,update_at,edit_at,type,message,hashtags,is_pinned,
                reactions,reaction_update_at,reaction_observation,from_webhook)
                SELECT printf('%026d',i),?1,?2,1,i,0,'','saved','',0,
                json_array(json_array(?3,'wave',i,i,json('false'),null)),i,1,0 FROM numbers",params![CHANNEL,ALICE,BOB,hidden])?;
            tx.execute("UPDATE history_post SET reactions=reactions WHERE create_at=1", [])?;
            if replies {
                // A cached root below the cutoff hides even newer replies.
                tx.execute("UPDATE history_post SET root_id=?1,create_at=8000 WHERE create_at=1",[ROOT])?;
                tx.execute("INSERT INTO history_post(id,channel_id,user_id,create_at,update_at,edit_at,type,message,hashtags,is_pinned)
                    VALUES(?1,?2,?3,1,1,0,'','root','',0)",params![ROOT,CHANNEL,BOB])?;
                tx.execute("UPDATE history_post SET reactions=reactions WHERE root_id=?1",[ROOT])?;
            }
            tx.execute_batch("DELETE FROM sqlite_stat1; ANALYZE sqlite_schema")
        })?;
        for analyze in [false, true] {
            if analyze {
                view.write(|tx| tx.execute_batch("ANALYZE"))?;
            }
            steps(&mut view)?;
            let page = view.read_received_reactions(TEAM, None, 30)?;
            let work = steps(&mut view)?;
            assert!((1..1500).contains(&work), "{work} steps for mixed page");
            assert_eq!(
                page.items.iter().map(|item| item.at).collect::<Vec<_>>(),
                (4972..=5001).rev().collect::<Vec<_>>()
            );
            let next = view.read_received_reactions(TEAM, page.next, 30)?;
            assert_eq!(next.items[0].at, 4971);
        }
    }
    for (created, expected) in [(2, 15000), (1, 5001)] {
        view.write(|tx| {
            tx.execute(
                "UPDATE history_post SET create_at=?1 WHERE id=?2",
                params![created, ROOT],
            )
        })?;
        assert_eq!(
            view.read_received_reactions(TEAM, None, 1)?.items[0].at,
            expected
        );
    }
    for (cutoff, expected) in [(0, 15000), (2, 5000), (1, 5001)] {
        view.write(|tx| {
            tx.execute(
                "UPDATE history_access SET cutoff=?1 WHERE channel_id=?2 AND thread_id=''",
                params![cutoff, CHANNEL],
            )
        })?;
        assert_eq!(
            view.read_received_reactions(TEAM, None, 1)?.items[0].at,
            expected
        );
    }
    view.write(|tx| tx.execute("DELETE FROM history_access WHERE channel_id=?1", [CHANNEL]))?;
    assert_eq!(
        view.read_received_reactions(TEAM, None, 1)?.items[0].at,
        15000
    );
    Ok(())
}

#[test]
fn upgrade_preserves_the_compact_tab_and_discards_visits() -> Result<(), HistoryError> {
    use crate::history::received::{
        Operation::{Read, Select},
        Tab,
    };
    let dir = tempfile::tempdir().unwrap();
    let identity = account(BASE, ALICE);
    let mut previous = HistoryDatabase::open_with(dir.path(), BASE, &MIGRATIONS[..107])?;
    let owner = previous.restore(&identity)?;
    previous.write(&owner, |tx| {
        tx.execute(
            "INSERT INTO history_reaction_view(team_id,compact_tab,seen_through,pending_through)
             VALUES(?1,'reactions',42,NULL),(?2,'mentions',NULL,90)",
            params![TEAM, OTHER],
        )
    })?;
    drop(previous);
    let mut view = AccountHistory::open(dir.path(), &identity)?;
    catalog(&mut view)?;
    assert_eq!(
        view.reaction_activity(TEAM, Read)?.compact_tab,
        Tab::Reactions
    );
    assert_eq!(
        view.reaction_activity(OTHER, Read)?.compact_tab,
        Tab::Mentions
    );
    assert_eq!(
        view.read(
            |tx| tx.query_row("SELECT count(*) FROM history_reaction_view", [], |row| row
                .get::<_, i64>(
                0
            ))
        )?,
        1
    );
    view.reaction_activity(
        OTHER,
        Select {
            membership: "0".into(),
            tab: Tab::Reactions,
        },
    )?;
    view.remove_departed_team(TEAM)?;
    assert_eq!(view.reaction_activity(TEAM, Read)?.membership, "");
    assert_eq!(
        view.reaction_activity(OTHER, Read)?.compact_tab,
        Tab::Reactions
    );
    view.database.new_login(&identity)?;
    let mut fresh = AccountHistory::open(dir.path(), &identity)?;
    assert_eq!(
        fresh.reaction_activity(OTHER, Read)?.compact_tab,
        Tab::Mentions
    );
    Ok(())
}

#[test]
fn signed_root_access_can_restore_a_reply_without_caching_its_root() -> Result<(), HistoryError> {
    let dir = tempfile::tempdir().unwrap();
    let mut view = AccountHistory::open(dir.path(), &account(BASE, ALICE))?;
    catalog(&mut view)?;
    let load = view.begin_channel_load(CHANNEL)?;
    let reply = post(
        REPLY,
        10,
        Some(json!([reaction(REPLY, BOB, "heart", CHANNEL)])),
    );
    view.apply_channel_page(load, &[serde_json::from_value(reply).unwrap()])?;
    let check = |view: &mut AccountHistory, visible: bool| -> Result<(), HistoryError> {
        assert!(view.read_post(ROOT)?.is_none());
        assert_eq!(
            view.read_received_reactions(TEAM, None, 1)?.items.len(),
            usize::from(visible)
        );
        Ok(())
    };
    check(&mut view, true)?;
    let ticket = view.begin_cached_post_observation(ROOT.into())?;
    view.archive_cached_post(ticket)?;
    check(&mut view, false)?;
    let ticket = view.begin_cached_post_observation(ROOT.into())?;
    view.observe_cached_post(
        ticket,
        serde_json::from_value(
            json!({"channelId":CHANNEL,"userId":BOB,"createAt":1,"updateAt":10}),
        )
        .unwrap(),
    )?;
    check(&mut view, true)?;
    let old = view.read_received_reactions(TEAM, None, 1)?.membership;
    view.remove_departed_team(TEAM)?;
    view.write(|tx| {
        tx.execute(
            "INSERT INTO joined_team(position,team_id,name,display_name) VALUES(0,?1,?1,?1)",
            [TEAM],
        )
    })?;
    use crate::history::received::{
        Operation::{Read, Select},
        Tab,
    };
    let fresh = view.reaction_activity(TEAM, Read)?;
    assert_ne!(fresh.membership, old);
    let ignored = view.reaction_activity(
        TEAM,
        Select {
            tab: Tab::Reactions,
            membership: old,
        },
    )?;
    assert_eq!(ignored.compact_tab, Tab::Mentions);
    let load = view.begin_channel_load(CHANNEL)?;
    let change = post(
        REPLY,
        11,
        Some(json!([reaction(REPLY, BOB, "heart", CHANNEL)])),
    );
    view.apply_channel_events(
        load,
        vec![serde_json::from_value(change).unwrap()],
        vec![],
        &[],
    )?;
    check(&mut view, false)?;
    let ticket = view.begin_cached_post_observation(ROOT.into())?;
    view.observe_cached_post(
        ticket,
        serde_json::from_value(
            json!({"channelId":CHANNEL,"userId":BOB,"createAt":1,"updateAt":10}),
        )
        .unwrap(),
    )?;
    check(&mut view, true)?;
    view.set_permalink_membership(CHANNEL, false)?;
    check(&mut view, false)?;
    Ok(())
}

#[test]
fn shared_direct_messages_follow_the_catalog_and_accepted_origin() -> Result<(), HistoryError> {
    let dir = tempfile::tempdir().unwrap();
    let identity = account(BASE, ALICE);
    let mut view = AccountHistory::open(dir.path(), &identity)?;
    catalog(&mut view)?;
    view.write(|tx|{
        tx.execute("UPDATE sidebar_channel SET kind='D'",[])?;
        tx.execute("INSERT INTO sidebar_channel(team_id,position,channel_id,kind,name,display_name,header,purpose,delete_at,muted)
                    VALUES(?1,0,?2,'D','dm','','','',0,0)", [OTHER,CHANNEL])?;
        Ok(())
    })?;
    let change = post(
        ROOT,
        10,
        Some(json!([reaction(ROOT, BOB, "wave", CHANNEL)])),
    );
    let load = view.begin_channel_load(CHANNEL)?;
    view.apply_channel_page(load, &[serde_json::from_value(change).unwrap()])?;
    for team in [TEAM, OTHER] {
        assert_eq!(view.read_received_reactions(team, None, 30)?.items.len(), 1);
    }
    view.write(|tx| tx.execute("DELETE FROM sidebar_channel WHERE team_id=?1", [OTHER]))?;
    assert!(
        view.read_received_reactions(OTHER, None, 30)?
            .items
            .is_empty()
    );
    assert_eq!(view.read_received_reactions(TEAM, None, 30)?.items.len(), 1);
    let mut webhook = post(ROOT, 11, None);
    webhook["fromWebhook"] = json!(true);
    let load = view.begin_channel_load(CHANNEL)?;
    view.apply_channel_page(load, &[serde_json::from_value(webhook).unwrap()])?;
    assert!(
        view.read_received_reactions(TEAM, None, 30)?
            .items
            .is_empty()
    );
    Ok(())
}

#[test]
fn signed_search_uses_dispatch_order_and_never_opens_a_channel_window() -> Result<(), HistoryError>
{
    let dir = tempfile::tempdir().unwrap();
    let identity = account(BASE, ALICE);
    let mut view = AccountHistory::open(dir.path(), &identity)?;
    catalog(&mut view)?;
    let own = || {
        serde_json::from_value(post(
            REPLY,
            10,
            Some(json!([reaction(REPLY, BOB, "wave", CHANNEL)])),
        ))
        .unwrap()
    };
    let empty = |id| serde_json::from_value(post(id, 11, Some(json!([])))).unwrap();
    view.write(|tx| {
        tx.execute(
            "UPDATE sidebar_channel SET delete_at=5 WHERE channel_id=?1",
            [CHANNEL],
        )
    })?;
    let before_join = view.begin_reaction_search(TEAM.into())?;
    view.write(|tx| {
        tx.execute(
            "UPDATE sidebar_channel SET delete_at=0 WHERE channel_id=?1",
            [CHANNEL],
        )
    })?;
    let skipped = view.store_reaction_search(before_join, vec![own()])?;
    assert!(matches!(
        skipped.unwrap().get(CHANNEL),
        Some(crate::history::posts::PostEventWrite::Superseded)
    ));
    assert!(view.read_post(REPLY)?.is_none());
    let first = view.begin_reaction_search(TEAM.into())?;
    let written = view.store_reaction_search(first, vec![own(), empty(ROOT)])?;
    assert_eq!(
        serde_json::to_value(written).unwrap()[CHANNEL]["confirmedReactions"],
        json!([REPLY])
    );
    assert!(view.read_latest_window(CHANNEL, false, 30)?.is_none());
    assert!(view.read_post(ROOT)?.is_none());
    assert_eq!(
        view.read_received_reactions(TEAM, None, 30)?.items[0]
            .post
            .id,
        REPLY
    );
    let late = view.begin_reaction_search(TEAM.into())?;
    let address = crate::realtime::PostReactionAddress {
        channel_id: CHANNEL.into(),
        post_id: REPLY.into(),
    };
    let ReactionRead::Needed { load } = view.begin_live_reaction_load(address.clone(), true)?
    else {
        panic!()
    };
    view.store_live_reactions(load, vec![])?;
    let newer = view.store_reaction_search(late, vec![own()])?;
    assert_eq!(
        serde_json::to_value(newer).unwrap()[CHANNEL]["confirmedReactions"],
        json!([REPLY])
    );
    let lost = view.begin_reaction_search(TEAM.into())?;
    assert!(matches!(
        view.begin_live_reaction_load(address, true)?,
        ReactionRead::Needed { .. }
    ));
    let fenced = serde_json::to_value(view.store_reaction_search(lost, vec![own()])?).unwrap();
    assert!(fenced[CHANNEL]["confirmedReactions"].is_null());
    assert_eq!(fenced[CHANNEL]["confirmed"], json!([REPLY]));
    assert!(
        view.read_received_reactions(TEAM, None, 30)?
            .items
            .is_empty()
    );
    let fresh = view.begin_reaction_search(TEAM.into())?;
    view.store_reaction_search(fresh, vec![own()])?;
    assert_eq!(view.read_received_reactions(TEAM, None, 30)?.items.len(), 1);
    let clear = view.begin_reaction_search(TEAM.into())?;
    view.store_reaction_search(clear, vec![empty(REPLY)])?;
    assert!(
        view.read_received_reactions(TEAM, None, 30)?
            .items
            .is_empty()
    );
    let late = view.begin_reaction_search(TEAM.into())?;
    view.remove_departed_team(TEAM)?;
    assert!(view.store_reaction_search(late, vec![own()])?.is_none());
    Ok(())
}

#[test]
fn reaction_journal_recovers_dirty_own_posts_after_upgrade() -> Result<(), HistoryError> {
    use crate::history::sync::Operation;
    for version in [98, 101, 102] {
        let dir = tempfile::tempdir().unwrap();
        let identity = account(BASE, ALICE);
        let mut old = HistoryDatabase::open_with(dir.path(), BASE, &MIGRATIONS[..version])?;
        let owner = old.restore(&identity)?;
        old.write(&owner, |tx| {
            tx.execute("INSERT INTO history_post(id,channel_id,user_id,create_at,update_at,edit_at,type,message,hashtags,is_pinned,
                reactions,reaction_update_at,reaction_observation,reaction_event_observation)
                VALUES (?1,?4,?5,1,1,0,'','dirty','',0,'[]',1,9,10),
                       (?2,?4,?5,1,1,0,'','current','',0,'[]',1,11,11),
                       (?3,?4,?6,1,1,0,'','peer','',0,NULL,NULL,NULL,12)",
                params![ROOT,REPLY,OTHER,CHANNEL,ALICE,BOB])?;
            if version == 102 {
                tx.execute("INSERT INTO history_reaction_work(channel_id, post_id, revision) VALUES (?1,?2,10)",params![CHANNEL,ROOT])?;
            }
            Ok(())
        })?;
        drop(old);
        drop(AccountHistory::open(dir.path(), &identity)?);
        let mut view = AccountHistory::open(dir.path(), &identity)?;
        let rows = Operation::PendingReactions {
            except: vec![],
            except_posts: vec![],
        }
        .apply(&mut view)?;
        assert_eq!(
            serde_json::to_value(rows).unwrap(),
            json!([{"channelId":CHANNEL,"postId":ROOT,"action":"dirty","revision":"10"}])
        );
    }
    Ok(())
}

fn pending_reactions(view: &mut AccountHistory) -> Result<serde_json::Value, HistoryError> {
    Ok(serde_json::to_value(
        crate::history::sync::Operation::PendingReactions {
            except: vec![],
            except_posts: vec![],
        }
        .apply(view)?,
    )
    .unwrap())
}

#[test]
fn reaction_journal_survives_suspension_and_orders_repeated_frames() -> Result<(), HistoryError> {
    use crate::{
        history::sync::{Operation, PENDING_REACTIONS},
        realtime::PostReactionAddress,
    };
    let dir = tempfile::tempdir().unwrap();
    let identity = account(BASE, ALICE);
    let mut view = AccountHistory::open(dir.path(), &identity)?;
    catalog(&mut view)?;
    let address = |id: &str| PostReactionAddress {
        channel_id: CHANNEL.into(),
        post_id: id.into(),
    };
    let load = view.begin_channel_load(CHANNEL)?;
    let changes = [serde_json::from_value(post(ROOT, 10, Some(json!([])))).unwrap()];
    view.apply_channel_page(load, &changes)?;
    view.invalidate_post_reactions(vec![address(ROOT), address(ROOT), address(REPLY)])?;
    drop(view);
    let mut view = AccountHistory::open(dir.path(), &identity)?;
    let work = pending_reactions(&mut view)?;
    assert_eq!(work.as_array().unwrap().len(), 2);
    assert_eq!(work[0]["action"], "body");
    let other = Operation::PendingReactions {
        except: vec![],
        except_posts: vec![REPLY.into()],
    }
    .apply(&mut view)?;
    assert_eq!(serde_json::to_value(other).unwrap(), json!([work[1]]));
    assert_eq!(work[1]["action"], "dirty");
    view.invalidate_post_reactions(vec![address(ROOT)])?;
    Operation::Finish {
        ownership_only: false,
        channel_id: CHANNEL.into(),
        post_id: ROOT.into(),
        revision: work[1]["revision"].as_str().unwrap().into(),
    }
    .apply(&mut view)?;
    let probe = view.begin_channel_load(CHANNEL)?;
    let reservation = view.begin_live_reaction_load(address(ROOT), true)?;
    assert!(matches!(reservation, ReactionRead::Needed { .. }));
    let receipt = view.apply_channel_events(
        probe,
        vec![serde_json::from_value(post(ROOT, 10, Some(json!([])))).unwrap()],
        vec![],
        &[],
    )?;
    let receipt = serde_json::to_value(receipt).unwrap();
    assert_eq!(receipt["kind"], "applied");
    assert_eq!(receipt["changes"][0]["id"], ROOT);
    assert!(receipt["changes"][0]["reactionObservation"].is_string());
    assert!(receipt["confirmedReactions"].is_null());
    let next = pending_reactions(&mut view)?;
    assert_eq!(next[1]["action"], "dirty");
    assert_ne!(work[1]["revision"], next[1]["revision"]);
    let load = view.begin_channel_load(CHANNEL)?;
    view.apply_channel_page(
        load,
        &[serde_json::from_value(post(REPLY, 30, Some(json!([])))).unwrap()],
    )?;
    assert_eq!(pending_reactions(&mut view)?[0]["action"], "done");
    view.read(|tx| {
        let plan = tx
            .prepare(&format!("EXPLAIN QUERY PLAN {PENDING_REACTIONS}"))?
            .query_map(["[]", "[]"], |r| r.get::<_, String>(3))?
            .collect::<Result<Vec<_>, _>>()?
            .join(" ");
        assert!(
            plan.contains("SEARCH p USING PRIMARY KEY") && !plan.contains("TEMP B-TREE"),
            "{plan}"
        );
        Ok(())
    })?;
    Operation::Retain { channels: vec![] }.apply(&mut view)?;
    assert_eq!(pending_reactions(&mut view)?.as_array().unwrap().len(), 2);
    Operation::Forget {
        channel_id: CHANNEL.into(),
    }
    .apply(&mut view)?;
    assert_eq!(pending_reactions(&mut view)?, json!([]));
    Ok(())
}

#[test]
fn offscreen_peer_reactions_update_history_without_entering_received_reactions()
-> Result<(), HistoryError> {
    use crate::{history::sync::Operation, realtime::PostReactionAddress};
    let dir = tempfile::tempdir().unwrap();
    let identity = account(BASE, ALICE);
    let mut view = AccountHistory::open(dir.path(), &identity)?;
    catalog(&mut view)?;
    let address = |id: &str| PostReactionAddress {
        channel_id: CHANNEL.into(),
        post_id: id.into(),
    };
    let mut foreign = post(OTHER, 10, None);
    foreign["userId"] = json!(BOB);
    let load = view.begin_channel_load(CHANNEL)?;
    view.apply_channel_page(load, &[serde_json::from_value(foreign).unwrap()])?;
    view.invalidate_post_reactions(vec![address(OTHER), address(OTHER)])?;
    drop(view);
    let mut view = AccountHistory::open(dir.path(), &identity)?;
    let first = pending_reactions(&mut view)?;
    assert_eq!(first.as_array().unwrap().len(), 1);
    let peer = &first[0];
    assert_eq!(peer["postId"], OTHER);
    assert_eq!(peer["action"], "dirty");
    let ReactionRead::Needed { load } = view.begin_live_reaction_load(address(OTHER), false)?
    else {
        panic!("missing pending event");
    };
    let heart = serde_json::from_value(reaction(OTHER, BOB, "heart", CHANNEL)).unwrap();
    view.store_live_reactions(load, vec![heart])?.unwrap();
    assert!(matches!(
        view.begin_live_reaction_load(address(OTHER), false)?,
        ReactionRead::Confirmed { .. }
    ));
    assert_eq!(view.read_post(OTHER)?.unwrap().reactions.unwrap().len(), 1);
    assert!(
        view.read_received_reactions(TEAM, None, 30)?
            .items
            .is_empty()
    );
    assert_eq!(pending_reactions(&mut view)?[0]["action"], "done");
    view.invalidate_post_reactions(vec![address(OTHER)])?;
    Operation::Finish {
        ownership_only: false,
        channel_id: CHANNEL.into(),
        post_id: OTHER.into(),
        revision: peer["revision"].as_str().unwrap().into(),
    }
    .apply(&mut view)?;
    let again = pending_reactions(&mut view)?;
    let removal = &again[0];
    assert_eq!(removal["action"], "dirty");
    let ReactionRead::Needed { load } = view.begin_live_reaction_load(address(OTHER), false)?
    else {
        panic!("missing removal");
    };
    view.store_live_reactions(load, vec![])?.unwrap();
    Operation::Finish {
        ownership_only: false,
        channel_id: CHANNEL.into(),
        post_id: OTHER.into(),
        revision: removal["revision"].as_str().unwrap().into(),
    }
    .apply(&mut view)?;
    assert!(
        view.read_post(OTHER)?
            .unwrap()
            .reactions
            .unwrap()
            .is_empty()
    );
    assert_eq!(pending_reactions(&mut view)?, json!([]));
    Ok(())
}

#[test]
fn an_event_before_the_first_peer_page_requires_exact_confirmation() -> Result<(), HistoryError> {
    for id in [ROOT, REPLY] {
        for finish_first in [false, true] {
            check_first_peer_page(id, finish_first)?;
        }
    }
    Ok(())
}

fn check_first_peer_page(id: &str, finish_first: bool) -> Result<(), HistoryError> {
    let dir = tempfile::tempdir().unwrap();
    let identity = account(BASE, ALICE);
    let mut view = AccountHistory::open(dir.path(), &identity)?;
    catalog(&mut view)?;
    let address = crate::realtime::PostReactionAddress {
        channel_id: CHANNEL.into(),
        post_id: id.into(),
    };
    let mut reader = AccountHistory::open(dir.path(), &identity)?;
    let load = reader.begin_channel_load(CHANNEL)?;
    view.invalidate_post_reactions(vec![address.clone()])?;
    let selected = pending_reactions(&mut view)?;
    assert_eq!(selected[0]["action"], "body");
    // Add the first reaction in a channel, remove the last one in a thread.
    let heart = reaction(id, ALICE, "heart", CHANNEL);
    let mut peer = post(
        id,
        10,
        Some(if id == ROOT {
            json!([])
        } else {
            json!([heart])
        }),
    );
    peer["userId"] = json!(BOB);
    let page = if id == ROOT {
        super::window(json!({"kind":"latest"}), &[ROOT], &[peer])
    } else {
        super::window(
            json!({"kind":"thread","rootId":ROOT}),
            &[],
            &[post(ROOT, 10, Some(json!([]))), peer],
        )
    };
    let finish = crate::history::sync::Operation::Finish {
        channel_id: CHANNEL.into(),
        post_id: id.into(),
        revision: selected[0]["revision"].as_str().unwrap().into(),
        ownership_only: true,
    };
    if finish_first {
        finish.apply(&mut view)?;
        reader.apply_channel_window(load, &page)?;
    } else {
        reader.apply_channel_window(load, &page)?;
        finish.apply(&mut view)?;
    }
    let work = pending_reactions(&mut view)?;
    assert_eq!(work[0]["revision"], selected[0]["revision"]);
    assert_eq!(work[0]["action"], "exact");
    let ReactionRead::Needed { load } = view.begin_live_reaction_load(address, true)? else {
        panic!("missing exact read")
    };
    let exact = if id == ROOT {
        vec![serde_json::from_value(heart).unwrap()]
    } else {
        vec![]
    };
    view.store_live_reactions(load, exact)?.unwrap();
    assert_eq!(pending_reactions(&mut view)?[0]["action"], "done");
    drop(reader);
    drop(view);
    let mut offline = AccountHistory::open(dir.path(), &identity)?;
    assert_eq!(
        offline.read_post(id)?.unwrap().reactions.unwrap().len(),
        usize::from(id == ROOT)
    );
    Ok(())
}

#[test]
fn a_rolled_back_reservation_cannot_release_its_replacement() -> Result<(), HistoryError> {
    use crate::history::ChannelPostLoad;
    let dir = tempfile::tempdir().unwrap();
    let identity = account(BASE, ALICE);
    let mut view = AccountHistory::open(dir.path(), &identity)?;
    let mut reader = AccountHistory::open(dir.path(), &identity)?;
    // A failed commit releases the writer before the caller drops the ticket.
    let tx = view
        .database
        .transaction(rusqlite::TransactionBehavior::Immediate)?;
    let abandoned = ChannelPostLoad::begin(&tx, view.owner.clone(), CHANNEL.into())?;
    tx.rollback()?;
    let replacement = reader.begin_channel_load(CHANNEL)?;
    drop(abandoned);
    assert!(ChannelPostLoad::pending_before(
        view.owner.generation,
        CHANNEL,
        i64::MAX
    ));
    drop(replacement);
    assert!(!ChannelPostLoad::pending_before(
        view.owner.generation,
        CHANNEL,
        i64::MAX
    ));
    Ok(())
}

#[test]
fn only_earlier_reads_of_the_same_channel_and_login_delay_retirement() -> Result<(), HistoryError> {
    use crate::history::sync::{Operation, State};
    let dir = tempfile::tempdir().unwrap();
    let identity = account(BASE, ALICE);
    let mut other = AccountHistory::open(dir.path(), &account("https://other.example.test", BOB))?;
    let _other_account = other.begin_channel_load(CHANNEL)?;
    let mut view = AccountHistory::open(dir.path(), &identity)?;
    catalog(&mut view)?;
    let _other_channel = view.begin_channel_load(super::OTHER_CHANNEL)?;
    let first = view.begin_channel_load(CHANNEL)?;
    let second = view.begin_channel_load(CHANNEL)?;
    view.invalidate_post_reactions(vec![crate::realtime::PostReactionAddress {
        channel_id: CHANNEL.into(),
        post_id: ROOT.into(),
    }])?;
    let selected = pending_reactions(&mut view)?;
    let finish = || Operation::Finish {
        channel_id: CHANNEL.into(),
        post_id: ROOT.into(),
        revision: selected[0]["revision"].as_str().unwrap().into(),
        ownership_only: true,
    };
    drop(first);
    assert!(matches!(finish().apply(&mut view)?, State::Changed(false)));
    drop(second);
    drop(view);
    let mut view = AccountHistory::open(dir.path(), &identity)?;
    assert_eq!(pending_reactions(&mut view)?, selected);
    let _later = view.begin_channel_load(CHANNEL)?;
    assert!(matches!(finish().apply(&mut view)?, State::Changed(true)));
    assert_eq!(pending_reactions(&mut view)?, json!([]));
    assert!(view.read_post(ROOT)?.is_none());
    Ok(())
}

#[test]
fn partial_body_restoration_resumes_reactions_after_a_cutoff() -> Result<(), HistoryError> {
    for author in [ALICE, BOB] {
        let dir = tempfile::tempdir().unwrap();
        let mut view = AccountHistory::open(dir.path(), &account(BASE, ALICE))?;
        catalog(&mut view)?;
        let load = view.begin_channel_load(CHANNEL)?;
        let mut body = post(ROOT, 10, Some(json!([])));
        body["userId"] = json!(author);
        view.apply_channel_page(load, &[serde_json::from_value(body.clone()).unwrap()])?;
        view.invalidate_post_reactions(vec![crate::realtime::PostReactionAddress {
            channel_id: CHANNEL.into(),
            post_id: ROOT.into(),
        }])?;
        let expected = pending_reactions(&mut view)?;
        let load = view.begin_channel_load(CHANNEL)?;
        let mut cut = super::window(json!({"kind":"latest"}), &[], &[]);
        cut.first_inaccessible_post_time = Some(1);
        view.apply_channel_window(load, &cut)?;
        assert_eq!(pending_reactions(&mut view)?[0]["action"], "hidden");
        let load = view.begin_channel_load(CHANNEL)?;
        body.as_object_mut().unwrap().remove("reactions");
        body["updateAt"] = json!(11);
        view.apply_channel_events(
            load,
            vec![serde_json::from_value(body).unwrap()],
            vec![],
            &[],
        )?;
        assert_eq!(pending_reactions(&mut view)?, expected);
    }
    Ok(())
}

#[test]
fn an_uncached_peer_probe_retires_only_the_selected_revision() -> Result<(), HistoryError> {
    use crate::history::sync::{FINISH_UNCACHED_REACTION, Operation};
    let dir = tempfile::tempdir().unwrap();
    let mut view = AccountHistory::open(dir.path(), &account(BASE, ALICE))?;
    catalog(&mut view)?;
    let address = crate::realtime::PostReactionAddress {
        channel_id: CHANNEL.into(),
        post_id: OTHER.into(),
    };
    let selected = |row: &serde_json::Value| Operation::Finish {
        channel_id: CHANNEL.into(),
        post_id: OTHER.into(),
        revision: row["revision"].as_str().unwrap().into(),
        ownership_only: true,
    };
    view.invalidate_post_reactions(vec![address.clone()])?;
    let old = pending_reactions(&mut view)?;
    view.invalidate_post_reactions(vec![address])?;
    selected(&old[0]).apply(&mut view)?;
    let current = pending_reactions(&mut view)?;
    assert_ne!(old, current);
    selected(&current[0]).apply(&mut view)?;
    assert_eq!(pending_reactions(&mut view)?, json!([]));
    view.read(|tx| {
        let plan = tx
            .prepare(&format!("EXPLAIN QUERY PLAN {FINISH_UNCACHED_REACTION}"))?
            .query_map(params![CHANNEL, OTHER, 1], |row| row.get::<_, String>(3))?
            .collect::<Result<Vec<_>, _>>()?
            .join(" ");
        assert!(
            plan.contains("SEARCH history_reaction_work USING PRIMARY KEY")
                && plan.contains("SEARCH history_post USING PRIMARY KEY"),
            "{plan}"
        );
        Ok(())
    })
}
