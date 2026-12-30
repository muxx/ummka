use super::*;
use crate::{
    history::{
        HistoryDatabase,
        schema::{MIGRATIONS, Migration},
    },
    sessions::Account,
};
use serde_json::json;

const BASE: &str = "https://threads.example.test";
const ALICE: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaa";
const TEAM: &str = "tttttttttttttttttttttttttt";
const OTHER: &str = "oooooooooooooooooooooooooo";
const CHANNEL: &str = "cccccccccccccccccccccccccc";
const FIRST: &str = "ffffffffffffffffffffffffff";
const SECOND: &str = "ssssssssssssssssssssssssss";

fn open(path: &std::path::Path) -> Result<AccountHistory, HistoryError> {
    AccountHistory::open(path, &Account::new(BASE, ALICE).unwrap())
}
fn fixture(path: &std::path::Path) -> Result<AccountHistory, HistoryError> {
    let mut view = open(path)?;
    view.write(|tx| {
        tx.execute("INSERT INTO team_directory(owner,published) VALUES(1,1)",[])?;
        for (i, id) in (0_i64..).zip([TEAM, OTHER]) {
            tx.execute(
                "INSERT INTO joined_team(position, team_id, name, display_name) VALUES(?1,?2,?2,?2)",
                params![i, id],
            )?;
        }
        tx.execute("INSERT INTO sidebar_team(team_id,published) VALUES(?1,1)",[TEAM])?;
        tx.execute(
            "INSERT INTO sidebar_channel(team_id,position,channel_id,kind,name,display_name,header,purpose,delete_at,muted)
             VALUES(?1,0,?2,'P','channel','Channel','','',0,0)",
            [TEAM, CHANNEL],
        )?;
        Ok(())
    })?;
    let load = view.begin_channel_load(CHANNEL)?;
    let changes = [FIRST, SECOND].map(|id| {
        serde_json::from_value(json!({
            "kind": "save", "id": id, "channelId": CHANNEL, "userId": ALICE, "rootId": null,
            "createAt": 1, "updateAt": 10, "editAt": 0, "type": "",
            "message": "only in history", "hashtags": "", "isPinned": false
        }))
        .unwrap()
    });
    view.apply_channel_page(load, &changes)?;
    Ok(view)
}
fn row(id: &str) -> Membership {
    Membership {
        id: id.into(),
        channel_id: CHANNEL.into(),
        create_at: 1,
        update_at: 10,
        participant_ids: vec![ALICE.into()],
        last_viewed_at: 20,
        last_reply_at: 35,
        reply_count: 2,
        unread_replies: 1,
        unread_mentions: 0,
        is_urgent: false,
    }
}
fn start(view: &mut AccountHistory) -> Result<String, HistoryError> {
    let ResultPage::Pending { token } =
        view.thread_inbox_history(TEAM, Operation::Begin { unread: false })?
    else {
        panic!("expected a reservation")
    };
    Ok(token)
}
fn publish(
    view: &mut AccountHistory,
    token: &str,
    rows: Vec<Membership>,
) -> Result<bool, HistoryError> {
    Ok(matches!(
        view.thread_inbox_history(
            TEAM,
            Operation::Publish {
                token: token.to_owned(),
                unread: false,
                rows
            }
        )?,
        ResultPage::Applied
    ))
}
fn ids(view: &mut AccountHistory) -> Result<Vec<String>, HistoryError> {
    match view.thread_inbox_history(TEAM, Operation::Read { unread: false })? {
        ResultPage::Saved { items } => Ok(items
            .into_iter()
            .map(|item| {
                assert_eq!(item.post.id, item.membership.id);
                item.membership.id
            })
            .collect()),
        ResultPage::Missing => Ok(vec![]),
        _ => panic!("unexpected write result"),
    }
}

#[test]
fn restores_server_order_but_checks_current_bodies_and_membership() -> Result<(), HistoryError> {
    let dir = tempfile::tempdir().unwrap();
    let mut view = fixture(dir.path())?;
    let token = start(&mut view)?;
    assert!(publish(&mut view, &token, vec![row(SECOND), row(FIRST)])?);
    let json: String = view.read(|tx| {
        tx.query_row("SELECT rows_json FROM history_thread_inbox", [], |row| {
            row.get(0)
        })
    })?;
    assert!(!json.contains("only in history"));
    drop(view);
    let mut view = open(dir.path())?;
    assert_eq!(ids(&mut view)?, [SECOND, FIRST]);
    for (team, unread) in [(TEAM, true), (OTHER, false)] {
        assert!(matches!(
            view.thread_inbox_history(team, Operation::Read { unread })?,
            ResultPage::Missing
        ));
    }
    view.write(|tx| {
        tx.execute(
            "INSERT INTO history_access(channel_id,thread_id,cutoff,observation) VALUES(?1,?2,1,1)",
            [CHANNEL, SECOND],
        )
    })?;
    assert_eq!(ids(&mut view)?, [FIRST]);
    view.revoke_deleted_bodies(&[(CHANNEL.into(), FIRST.into(), true)])?;
    assert!(ids(&mut open(dir.path())?)?.is_empty());
    Ok(())
}

#[test]
fn only_the_latest_attempt_can_publish_and_clear_retires_pending_writers()
-> Result<(), HistoryError> {
    let dir = tempfile::tempdir().unwrap();
    let mut view = fixture(dir.path())?;
    let mut other = open(dir.path())?;
    let first = start(&mut view)?;
    let second = start(&mut other)?;
    assert!(publish(&mut other, &second, vec![row(FIRST)])?);
    assert!(!publish(&mut other, &second, vec![])?);
    assert!(!publish(&mut view, &first, vec![])?);
    let third = start(&mut view)?;
    assert_eq!(ids(&mut other)?, [FIRST]);
    assert!(publish(&mut view, &third, vec![row(FIRST), row(FIRST)]).is_err());
    let mut newer = row(FIRST);
    newer.update_at = 11;
    assert!(publish(&mut view, &third, vec![newer, row(SECOND)])?);
    assert_eq!(ids(&mut other)?, [SECOND]);
    let fourth = start(&mut view)?;
    other.thread_inbox_history(TEAM, Operation::Clear { thread_id: None })?;
    assert!(!publish(&mut view, &fourth, vec![row(FIRST)])?);
    assert!(ids(&mut view)?.is_empty());
    let invalid = start(&mut view)?;
    assert!(
        publish(
            &mut view,
            &invalid,
            (0..26).map(|i| row(&format!("{i:026}"))).collect()
        )
        .is_err()
    );
    let last = start(&mut view)?;
    other.remove_departed_team(TEAM)?;
    assert!(!publish(&mut view, &last, vec![row(FIRST)])?);
    assert!(matches!(
        view.thread_inbox_history(TEAM, Operation::Begin { unread: false })?,
        ResultPage::Missing
    ));
    Ok(())
}

#[test]
fn membership_is_not_reused_for_another_session_or_absent_channel() -> Result<(), HistoryError> {
    let dir = tempfile::tempdir().unwrap();
    let mut view = fixture(dir.path())?;
    let token = start(&mut view)?;
    assert!(publish(&mut view, &token, vec![row(FIRST)])?);
    view.write(|tx| tx.execute("DELETE FROM sidebar_channel WHERE channel_id=?1", [CHANNEL]))?;
    assert!(ids(&mut view)?.is_empty());
    view.database
        .new_login(&Account::new(BASE, ALICE).unwrap())?;
    assert!(ids(&mut view).is_err());
    assert_eq!(
        open(dir.path())?.read(|tx| tx.query_row(
            "SELECT count(*) FROM history_thread_inbox",
            [],
            |row| row.get::<_, i64>(0)
        ))?,
        0
    );
    Ok(())
}

#[test]
fn another_account_cannot_read_or_replace_the_membership_page() -> Result<(), HistoryError> {
    let dir = tempfile::tempdir().unwrap();
    let mut view = fixture(dir.path())?;
    let token = start(&mut view)?;
    assert!(publish(&mut view, &token, vec![row(FIRST)])?);
    let account = Account::new(BASE, "bbbbbbbbbbbbbbbbbbbbbbbbbb").unwrap();
    assert!(matches!(
        AccountHistory::open(dir.path(), &account),
        Err(HistoryError::OwnerConflict)
    ));
    assert!(matches!(
        view.database.new_login(&account),
        Err(HistoryError::OwnerConflict)
    ));
    assert_eq!(ids(&mut open(dir.path())?)?, [FIRST]);
    view.write(|tx| tx.execute("DELETE FROM history_owner WHERE slot=1", []))?;
    let mut replacement = AccountHistory::open(dir.path(), &account)?;
    assert!(ids(&mut replacement)?.is_empty());
    assert_eq!(
        replacement.read(|tx| tx.query_row(
            "SELECT count(*) FROM history_thread_inbox",
            [],
            |row| row.get::<_, i64>(0)
        ))?,
        0
    );
    Ok(())
}

#[test]
fn upgrade_is_atomic_and_older_clients_preserve_the_snapshot_schema() -> Result<(), HistoryError> {
    for n in [107, 108] {
        let dir = tempfile::tempdir().unwrap();
        let identity = Account::new(BASE, ALICE).unwrap();
        let mut previous = HistoryDatabase::open_with(dir.path(), BASE, &MIGRATIONS[..n])?;
        let owner = previous.restore(&identity)?;
        previous.write(&owner, |tx| {
            tx.execute(
                "INSERT INTO history_reaction_view(team_id,compact_tab) VALUES(?1,'reactions')",
                [TEAM],
            )
        })?;
        drop(previous);
        let mut broken: Vec<_> = MIGRATIONS[..109]
            .iter()
            .map(|m| Migration {
                statements: m.statements,
                objects: m.objects,
            })
            .collect();
        broken.push(Migration {
            statements: &["SELECT * FROM test_missing_table"],
            objects: MIGRATIONS[108].objects,
        });
        assert!(HistoryDatabase::open_with(dir.path(), BASE, &broken).is_err());
        let mut old = HistoryDatabase::open_with(dir.path(), BASE, &MIGRATIONS[..n])?;
        old.restore(&identity)?;
        drop(old);
        drop(open(dir.path())?);
        assert!(matches!(
            HistoryDatabase::open_with(dir.path(), BASE, &MIGRATIONS[..108]),
            Err(HistoryError::UnsupportedSchema)
        ));
        let mut current = open(dir.path())?;
        assert!(ids(&mut current)?.is_empty());
        assert_eq!(
            current.read(|tx| tx.query_row(
                "SELECT compact_tab FROM history_reaction_view WHERE team_id=?1",
                [TEAM],
                |row| row.get::<_, String>(0)
            ))?,
            "reactions"
        );
    }
    Ok(())
}

#[test]
fn plans_seek_the_page_and_channel_even_with_many_teams() -> Result<(), HistoryError> {
    let dir = tempfile::tempdir().unwrap();
    let mut view = fixture(dir.path())?;
    view.write(|tx| {
        for i in 2_i64..258 {
            let id = format!("{i:026}");
            tx.execute(
                "INSERT INTO joined_team(position,team_id,name,display_name) VALUES(?1,?2,?2,?2)",
                params![i,id],
            )?;
            tx.execute("INSERT INTO sidebar_team(team_id,published) VALUES(?1,1)",[&id])?;
            tx.execute(
                "INSERT INTO sidebar_channel(team_id,position,channel_id,kind,name,display_name,header,purpose,delete_at,muted)
                 VALUES(?1,0,?2,'P','channel','Channel','','',0,0)",
                [&id,CHANNEL],
            )?;
            tx.execute("INSERT INTO history_thread_inbox(team_id,unread) VALUES(?1,0),(?1,1)",[&id])?;
        }
        tx.execute_batch("ANALYZE")?;
        let plan=tx.prepare(&format!("EXPLAIN QUERY PLAN {INVALIDATE}"))?.query_map([FIRST],|row|row.get::<_,String>(3))?.collect::<Result<Vec<_>,_>>()?.join(" ");
        // Only the two bounded JSON pages per team need to be inspected.
        assert!(!plan.contains("TEMP B-TREE") && !plan.contains("history_post"),"{plan}");
        for (query, values) in [
            (PAGE,vec![TEAM,"0"]),
            (VISIBLE_CHANNEL,vec![TEAM,CHANNEL]),
            (CLEAR,vec![TEAM]),
            (EMPTY_UNREAD,vec![TEAM,"1"]),
            (BEGIN,vec![TEAM,"0"]),
            (PUBLISH,vec![TEAM,"0","token","[]"]),
        ] {
            let plan = tx.prepare(&format!("EXPLAIN QUERY PLAN {query}"))?
                .query_map(rusqlite::params_from_iter(values), |row|row.get::<_,String>(3))?
                .collect::<Result<Vec<_>,_>>()?.join(" ");
            assert!(plan.contains("SEARCH") && !plan.contains("SCAN ") && !plan.contains("TEMP B-TREE"),"{query} {plan}");
        }
        Ok(())
    })?;
    Ok(())
}

#[test]
fn shared_thread_invalidation_retires_pages_and_pending_writes_across_teams()
-> Result<(), HistoryError> {
    let dir = tempfile::tempdir().unwrap();
    let mut db = fixture(dir.path())?;
    let token = start(&mut db)?;
    assert!(publish(&mut db, &token, vec![row(FIRST)])?);
    db.write(|tx|{
   tx.execute("INSERT INTO history_thread_inbox(team_id,unread,rows_json) SELECT ?1,1,rows_json FROM history_thread_inbox WHERE team_id=?2",[OTHER,TEAM])?;
   Ok(())
 })?;
    let next = start(&mut db)?;
    db.invalidate_thread_inboxes(Some(SECOND))?;
    assert_eq!(ids(&mut db)?, [FIRST]);
    assert!(!publish(&mut db, &next, vec![row(SECOND)])?);
    let next = start(&mut db)?;
    db.invalidate_thread_inboxes(Some(FIRST))?;
    assert!(ids(&mut db)?.is_empty());
    assert!(!publish(&mut db, &next, vec![row(FIRST)])?);
    db.read(|tx|{
   assert_eq!(tx.query_row("SELECT count(*) FROM history_thread_inbox WHERE rows_json IS NOT NULL OR pending IS NOT NULL",[],|row|row.get::<_,i64>(0))?,0);
   Ok(())
 })?;
    let next = start(&mut db)?;
    assert!(publish(&mut db, &next, vec![row(SECOND)])?);
    db.inbox_channels_read(&[OTHER.into()])?;
    assert_eq!(ids(&mut db)?, [SECOND]);
    let pending = start(&mut db)?;
    db.inbox_channels_read(&[CHANNEL.into()])?;
    assert!(ids(&mut open(dir.path())?)?.is_empty());
    assert!(!publish(&mut db, &pending, vec![row(FIRST)])?);
    let next = start(&mut db)?;
    assert!(publish(&mut db, &next, vec![row(SECOND)])?);
    db.invalidate_thread_inboxes(None)?;
    assert!(ids(&mut open(dir.path())?)?.is_empty());
    Ok(())
}

#[test]
fn zero_count_retires_only_unread_rows_and_keeps_the_next_signed_page() -> Result<(), HistoryError>
{
    let dir = tempfile::tempdir().unwrap();
    let mut db = fixture(dir.path())?;
    let list = start(&mut db)?;
    assert!(publish(&mut db, &list, vec![row(FIRST)])?);
    let next = |db: &mut AccountHistory| -> Result<String, HistoryError> {
        let ResultPage::Pending { token } =
            db.thread_inbox_history(TEAM, Operation::Begin { unread: true })?
        else {
            panic!()
        };
        Ok(token)
    };
    let save = |db: &mut AccountHistory, token| -> Result<(), HistoryError> {
        assert!(matches!(
            db.thread_inbox_history(
                TEAM,
                Operation::Publish {
                    token,
                    unread: true,
                    rows: vec![row(SECOND)]
                }
            )?,
            ResultPage::Applied
        ));
        Ok(())
    };
    let first = next(&mut db)?;
    save(&mut db, first)?;
    let pending = next(&mut db)?;
    db.thread_inbox_history(TEAM, Operation::EmptyUnread { keep: true })?;
    let mut other = open(dir.path())?;
    assert!(matches!(
        other.thread_inbox_history(TEAM, Operation::Read { unread: true })?,
        ResultPage::Missing
    ));
    assert_eq!(ids(&mut other)?, [FIRST]);
    save(&mut db, pending)?;
    assert!(matches!(
        other.thread_inbox_history(TEAM, Operation::Read { unread: true })?,
        ResultPage::Saved { .. }
    ));
    let token = next(&mut db)?;
    db.thread_inbox_history(TEAM, Operation::EmptyUnread { keep: false })?;
    assert!(matches!(
        db.thread_inbox_history(
            TEAM,
            Operation::Publish {
                token,
                unread: true,
                rows: vec![row(SECOND)]
            }
        )?,
        ResultPage::Superseded
    ));
    Ok(())
}
