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
fn saved_unread_pages_join_on_a_shared_reply() -> Result<(), HistoryError> {
    for committed in [Up, Down] {
        check_pair(true, Up, committed, -5)?;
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
