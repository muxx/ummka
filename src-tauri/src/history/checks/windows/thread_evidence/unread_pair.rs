use super::*;

#[derive(Clone, Copy, Debug, PartialEq)]
enum Side {
    Up,
    Down,
}
use Side::*;

fn half(rows: &[(&str, i64)], mark: i64, side: Side) -> ChannelHistoryPage {
    let mut part: Vec<_> = rows
        .iter()
        .copied()
        .filter(|(_, at)| (*at <= mark) == (side == Up))
        .collect();
    let direction = match side {
        Up => {
            part.reverse();
            "up"
        }
        Down => "down",
    };
    let mut page = signed_thread_page(&part, direction, None, None);
    page.source = serde_json::from_value(json!({"kind":"thread","rootId":A,"page":{
        "collapsed":true,"direction":direction,"fromCreateAt":mark+i64::from(side==Up),
        "limit":60,"next":null
    }}))
    .unwrap();
    page
}

fn pair(
    db: &mut AccountHistory,
    up: ChannelHistoryPage,
    down: ChannelHistoryPage,
    reserved: Side,
    committed: Side,
) -> Result<(), HistoryError> {
    let a = db.begin_channel_load(CHANNEL)?;
    let b = db.begin_channel_load(CHANNEL)?;
    let (first, last) = if reserved == committed {
        (a, b)
    } else {
        (b, a)
    };
    let (one, two) = if committed == Up {
        (up, down)
    } else {
        (down, up)
    };
    db.commit_channel_window(first, &one)?;
    db.commit_channel_window(last, &two)?;
    Ok(())
}

fn around(db: &mut AccountHistory, id: &str) -> Result<(Vec<String>, Edge, Edge), HistoryError> {
    match read(db, json!({"kind":"around","postId":id}), 120)? {
        Slice::Ready {
            replies, up, down, ..
        } => Ok((replies.into_iter().map(|p| p.id).collect(), up, down)),
        Slice::Missing => panic!("missing window around {id}"),
        Slice::Unavailable { reason } => panic!("unavailable {id}: {reason:?}"),
    }
}

fn check_pair(
    saved: bool,
    reserved: Side,
    committed: Side,
    delta: i64,
) -> Result<(), HistoryError> {
    for (n, added) in [(3, 2), (14, 1)] {
        let dir = tempfile::tempdir().unwrap();
        let owner = account(URL, ALICE);
        let mut db = AccountHistory::open(dir.path(), &owner)?;
        setup(&mut db)?;
        let ids: Vec<_> = (0..n + added)
            .map(|k| ((b'b' + k as u8) as char).to_string().repeat(26))
            .collect();
        let rows: Vec<_> = ids
            .iter()
            .enumerate()
            .map(|(i, id)| (id.as_str(), 110 + i as i64 * 10))
            .collect();
        let mark = rows[n - 1].1 + delta;
        if saved {
            let old: Vec<_> = rows[..n].iter().rev().copied().collect();
            apply(&mut db, &signed_thread_page(&old, "up", None, None))?;
        }
        pair(
            &mut db,
            half(&rows, mark, Up),
            half(&rows, mark, Down),
            reserved,
            committed,
        )?;
        for reopen in [false, true] {
            if reopen {
                drop(db);
                db = AccountHistory::open(dir.path(), &owner)?;
            }
            let visible: i64 = db.read(|tx| {
                tx.query_row(
                    "SELECT count(*) FROM history_visible_post WHERE root_id=?1",
                    [A],
                    |r| r.get(0),
                )
            })?;
            assert_eq!(visible as usize, ids.len());
            for target in [&ids[1], ids.last().unwrap()] {
                let (actual, up, down) = around(&mut db, target)?;
                let case = format!(
                    "{n}+{added} saved={saved} {reserved:?} {committed:?} {delta} {reopen} {target} {up:?} {down:?}"
                );
                assert_eq!(actual, ids, "{case}");
                assert!(matches!((up, down), (Edge::End, Edge::End)), "{case}");
            }
        }
    }
    Ok(())
}

#[test]
fn fresh_unread_pages_join_in_either_order() -> Result<(), HistoryError> {
    for reserved in [Up, Down] {
        for committed in [Up, Down] {
            for delta in [-5, 0, 5] {
                check_pair(false, reserved, committed, delta)?;
            }
        }
    }
    Ok(())
}

#[test]
fn saved_unread_pages_join_across_the_previous_tail() -> Result<(), HistoryError> {
    for reserved in [Up, Down] {
        for committed in [Up, Down] {
            for delta in [0, 5, -5] {
                check_pair(true, reserved, committed, delta)?;
            }
        }
    }
    Ok(())
}

#[test]
fn different_time_edges_do_not_bridge_a_gap() -> Result<(), HistoryError> {
    let dir = tempfile::tempdir().unwrap();
    let mut db = AccountHistory::open(dir.path(), &account(URL, ALICE))?;
    setup(&mut db)?;
    let rows = [(B, 110), (C, 120), (D, 130)];
    pair(
        &mut db,
        half(&rows, 110, Up),
        half(&rows, 120, Down),
        Up,
        Down,
    )?;
    let (left, _, down) = around(&mut db, B)?;
    let (right, up, _) = around(&mut db, D)?;
    assert_eq!(left, [B]);
    assert_eq!(right, [D]);
    assert!(
        matches!(
            up,
            Edge::Time {
                from_create_at: 121
            }
        ),
        "{up:?}"
    );
    assert!(
        matches!(
            down,
            Edge::Time {
                from_create_at: 110
            }
        ),
        "{down:?}"
    );
    Ok(())
}

#[test]
fn an_intervening_observation_blocks_a_held_half() -> Result<(), HistoryError> {
    for replace_cut in [false, true] {
        let dir = tempfile::tempdir().unwrap();
        let mut db = AccountHistory::open(dir.path(), &account(URL, ALICE))?;
        setup(&mut db)?;
        let rows = [(B, 110), (C, 120), (D, 130), (E, 140)];
        let held = db.begin_channel_load(CHANNEL)?;
        let latest =
            signed_thread_page(&[(E, 140), (D, 130), (C, 120), (B, 110)], "up", None, None);
        let up = half(&rows, 120, Up);
        let (first, second) = if replace_cut {
            (&up, &latest)
        } else {
            (&latest, &up)
        };
        apply(&mut db, first)?;
        apply(&mut db, second)?;
        // The held page saw only D. Replacing the newer suffix would drop E.
        db.commit_channel_window(held, &half(&rows[..3], 120, Down))?;
        assert_eq!(around(&mut db, B)?.0, [B, C, D, E]);
    }
    Ok(())
}

#[test]
fn equal_timestamps_and_limited_pages_retain_their_continuations() -> Result<(), HistoryError> {
    for committed in [Up, Down] {
        let dir = tempfile::tempdir().unwrap();
        let mut db = AccountHistory::open(dir.path(), &account(URL, ALICE))?;
        setup(&mut db)?;
        let rows = [(B, 120), (C, 120), (D, 130), (E, 130)];
        apply(
            &mut db,
            &signed_thread_page(&[(C, 120), (B, 120)], "up", None, None),
        )?;
        let limited = |side, id, at| {
            let mut page = half(&rows, 120, side);
            let mut source = json!({"kind":"thread","rootId":A,"page":{
                "collapsed":true,"limit":2,"next":{"id":id,"createAt":at}
            }});
            source["page"]["fromCreateAt"] = json!(if side == Up { 121 } else { 120 });
            source["page"]["direction"] = json!(if side == Up { "up" } else { "down" });
            page.source = serde_json::from_value(source).unwrap();
            page
        };
        pair(
            &mut db,
            limited(Up, B, 120),
            limited(Down, E, 130),
            Down,
            committed,
        )?;
        let (ids, up, down) = around(&mut db, C)?;
        assert_eq!(ids, [B, C, D, E]);
        assert!(matches!(up,Edge::Remote{cursor} if cursor.id==B));
        assert!(matches!(down,Edge::Remote{cursor} if cursor.id==E));
    }
    Ok(())
}

#[test]
fn time_cut_upgrade_is_atomic_and_does_not_invent_evidence() -> Result<(), HistoryError> {
    use crate::history::schema::{Migration, version};
    for start in [105, 106] {
        let dir = tempfile::tempdir().unwrap();
        let identity = account(URL, ALICE);
        let mut old = HistoryDatabase::open_with(dir.path(), URL, &MIGRATIONS[..start])?;
        let owner = old.restore(&identity)?;
        old.write(&owner,|tx|{
            tx.execute("INSERT INTO history_post(id,channel_id,user_id,create_at,update_at,edit_at,type,message,hashtags,is_pinned) VALUES(?1,?2,?3,100,100,0,'','old','',0)",params![A,CHANNEL,ALICE])?;
            tx.execute("INSERT INTO thread_window(channel_id,root_id,collapsed,lower_time,lower_id,upper_time,upper_id,observation) VALUES(?1,?2,1,100,?2,120,?3,1)",params![CHANNEL,A,C])?;
            Ok(())
        })?;
        drop(old);
        let mut broken = MIGRATIONS[..107]
            .iter()
            .map(|m| Migration {
                statements: m.statements,
                objects: m.objects,
            })
            .collect::<Vec<_>>();
        broken[106].statements = &[
            include_str!("../../../migrations/0107_thread_time_cut.sql"),
            "SELECT * FROM absent_table",
        ];
        assert!(matches!(
            HistoryDatabase::open_with(dir.path(), URL, &broken),
            Err(HistoryError::Storage)
        ));
        let mut previous = HistoryDatabase::open_with(dir.path(), URL, &MIGRATIONS[..start])?;
        assert_eq!(previous.read(&owner, |tx| version(tx))?, start as i64);
        drop(previous);
        drop(HistoryDatabase::open(dir.path(), URL)?);
        assert!(matches!(
            HistoryDatabase::open_with(dir.path(), URL, &MIGRATIONS[..106]),
            Err(HistoryError::UnsupportedSchema)
        ));
        let mut db = AccountHistory::open(dir.path(), &identity)?;
        db.read(|tx| {
            assert_eq!(tx.query_row("SELECT count(*) FROM thread_time_cut",[],|row|row.get::<_,i64>(0))?,0);
            let message=tx.query_row("SELECT p.message FROM thread_window w JOIN history_post p ON p.id=w.root_id WHERE w.upper_id=?1",[C],|row|row.get::<_,String>(0))?;
            assert_eq!(message,"old");
            Ok(())
        })?;
    }
    Ok(())
}
