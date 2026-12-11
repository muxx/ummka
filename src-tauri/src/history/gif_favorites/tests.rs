use super::*;
use crate::{
    history::{
        HistoryDatabase, filename,
        schema::{MIGRATIONS, Migration},
    },
    sessions::Account,
};
use rusqlite::params;
use std::{fs, path::Path, sync::Barrier, thread};
use tempfile::tempdir;

const BASE: &str = "https://chat.example.test/one";
const USER: &str = "uuuuuuuuuuuuuuuuuuuuuuuuuu";
const PEER: &str = "vvvvvvvvvvvvvvvvvvvvvvvvvv";
const POST: &str = "pppppppppppppppppppppppppp";
const PRIOR: usize = 95;

fn account() -> Account {
    Account::new(BASE, USER).unwrap()
}

fn open(path: &Path) -> AccountHistory {
    AccountHistory::open(path, &account()).unwrap()
}

fn physical_rows(view: &mut AccountHistory) -> i64 {
    view.read(|tx| tx.query_row("SELECT count(*) FROM gif_favorite", [], |r| r.get(0)))
        .unwrap()
}

#[test]
fn stars_in_order_ignore_repeats_and_survive_reopening() {
    let dir = tempdir().unwrap();
    let mut db = open(dir.path());
    assert!(db.read_gif_favorites().unwrap().is_empty());
    for id in ["first", "Second2", "third", "first", "Second2"] {
        db.add_gif_favorite(id).unwrap();
    }
    // A repeated star keeps the original position.
    assert_eq!(
        db.read_gif_favorites().unwrap(),
        ["third", "Second2", "first"]
    );
    assert_eq!(physical_rows(&mut db), 3);
    db.remove_gif_favorite("Second2").unwrap();
    db.remove_gif_favorite("Second2").unwrap();
    db.remove_gif_favorite("absent").unwrap();
    assert_eq!(db.read_gif_favorites().unwrap(), ["third", "first"]);
    // Starring again after removal moves the GIF to the front.
    db.add_gif_favorite("Second2").unwrap();
    assert_eq!(
        db.read_gif_favorites().unwrap(),
        ["Second2", "third", "first"]
    );
    let stamps: Vec<i64> = db
        .read(|tx| {
            tx.prepare("SELECT added_at FROM gif_favorite")?
                .query_map([], |row| row.get(0))?
                .collect()
        })
        .unwrap();
    assert!(
        stamps.iter().all(|&at| at > 1_700_000_000_000),
        "{stamps:?}"
    );

    let long = "a".repeat(65);
    for bad in ["", "../x", "a b", "ab-c", "ид", "a\0", long.as_str()] {
        assert_eq!(
            db.add_gif_favorite(bad),
            Err(HistoryError::InvalidGifFavorite)
        );
        assert_eq!(
            db.remove_gif_favorite(bad),
            Err(HistoryError::InvalidGifFavorite)
        );
    }
    db.add_gif_favorite(&"Z".repeat(64)).unwrap();
    // The table refuses identities the API would refuse.
    let direct = db.write(|tx| {
        tx.execute(
            "INSERT INTO gif_favorite(gif_id, added_at) VALUES ('a-b', 1)",
            [],
        )
    });
    assert_eq!(direct, Err(HistoryError::Storage));
    let before = db.read_gif_favorites().unwrap();
    assert_eq!(before.len(), 4);
    drop(db);
    assert_eq!(open(dir.path()).read_gif_favorites().unwrap(), before);
}

#[test]
fn the_two_hundred_first_star_is_refused_without_evicting() {
    let dir = tempdir().unwrap();
    let mut db = open(dir.path());
    for n in 0..GIF_FAVORITE_LIMIT {
        db.add_gif_favorite(&format!("gif{n}")).unwrap();
    }
    let full = db.read_gif_favorites().unwrap();
    assert_eq!(full.len(), 200);
    assert_eq!(full.first().map(String::as_str), Some("gif199"));
    assert_eq!(full.last().map(String::as_str), Some("gif0"));
    assert_eq!(
        db.add_gif_favorite("extra"),
        Err(HistoryError::GifFavoriteLimit)
    );
    // Starring a GIF that is already a favorite still succeeds at the limit.
    db.add_gif_favorite("gif0").unwrap();
    assert_eq!(db.read_gif_favorites().unwrap(), full);
    assert_eq!(physical_rows(&mut db), 200);
    db.remove_gif_favorite("gif5").unwrap();
    db.add_gif_favorite("extra").unwrap();
    let next = db.read_gif_favorites().unwrap();
    assert_eq!(next.len(), 200);
    assert_eq!(next[0], "extra");
    assert!(!next.contains(&"gif5".to_owned()));
}

#[test]
fn listing_walks_the_primary_key_backwards_on_a_full_list() {
    let dir = tempdir().unwrap();
    let mut db = open(dir.path());
    for n in 0..GIF_FAVORITE_LIMIT {
        db.add_gif_favorite(&format!("gif{n}")).unwrap();
    }
    db.write(|tx| tx.execute_batch("ANALYZE")).unwrap();
    db.read(|tx| {
        let plan = |sql: &str, args: &[&dyn rusqlite::ToSql]| -> rusqlite::Result<Vec<String>> {
            tx.prepare(&format!("EXPLAIN QUERY PLAN {sql}"))?
                .query_map(args, |row| row.get::<_, String>(3))?
                .collect()
        };
        assert_eq!(plan(LIST, &[&GIF_FAVORITE_LIMIT])?, ["SCAN gif_favorite"]);
        // No sort step: the rowid order serves ORDER BY position DESC.
        let operations = tx
            .prepare(&format!("EXPLAIN {LIST}"))?
            .query_map([GIF_FAVORITE_LIMIT], |row| row.get::<_, String>(1))?
            .collect::<Result<Vec<_>, _>>()?;
        assert!(operations.iter().any(|op| op == "Last"));
        assert!(operations.iter().any(|op| op == "Prev"));
        assert!(!operations.iter().any(|op| op == "SorterOpen"));
        let search =
            "SEARCH gif_favorite USING COVERING INDEX sqlite_autoindex_gif_favorite_1 (gif_id=?)";
        assert_eq!(
            plan(EXISTS, &[&"gif1"])?,
            ["SCAN CONSTANT ROW", "SCALAR SUBQUERY 1", search]
        );
        assert_eq!(
            plan(REMOVE, &[&"gif1"])?,
            ["SEARCH gif_favorite USING INDEX sqlite_autoindex_gif_favorite_1 (gif_id=?)"]
        );
        // The limit counts the smallest index rather than the table.
        let add = plan(ADD, &[&"gif1", &GIF_FAVORITE_LIMIT])?;
        assert_eq!(
            add,
            [
                "SCAN CONSTANT ROW",
                "SCALAR SUBQUERY 1",
                "SCAN gif_favorite USING COVERING INDEX sqlite_autoindex_gif_favorite_1"
            ]
        );
        Ok(())
    })
    .unwrap();
}

#[test]
fn windows_share_favorites_installations_stay_apart_and_sign_out_purges() {
    let dir = tempdir().unwrap();
    let path = dir.path();
    let mut first = open(path);
    let mut second = open(path);
    let other_installation = Account::new("https://chat.example.test/two", USER).unwrap();
    let mut other = AccountHistory::open(path, &other_installation).unwrap();
    other.add_gif_favorite("elsewhere").unwrap();
    let peer = Account::new(BASE, PEER).unwrap();
    assert_eq!(
        AccountHistory::open(path, &peer).err(),
        Some(HistoryError::OwnerConflict)
    );

    let start = Barrier::new(2);
    thread::scope(|scope| {
        for (prefix, db) in [("left", &mut first), ("right", &mut second)] {
            let start = &start;
            scope.spawn(move || {
                start.wait();
                for n in 0..20 {
                    db.add_gif_favorite(&format!("{prefix}{n}")).unwrap();
                }
            });
        }
    });
    let shared = first.read_gif_favorites().unwrap();
    assert_eq!(shared.len(), 40);
    assert_eq!(second.read_gif_favorites().unwrap(), shared);
    second.remove_gif_favorite("left3").unwrap();
    assert!(
        !first
            .read_gif_favorites()
            .unwrap()
            .contains(&"left3".into())
    );
    first.add_gif_favorite("privateGifMarker").unwrap();
    assert_eq!(other.read_gif_favorites().unwrap(), ["elsewhere"]);

    HistoryDatabase::purge_account(path, &account()).unwrap();
    let bytes = fs::read(path.join("history").join(filename(BASE))).unwrap();
    let marker = b"privateGifMarker";
    assert!(!bytes.windows(marker.len()).any(|value| value == marker));
    assert_eq!(first.read_gif_favorites(), Err(HistoryError::StaleOwner));
    assert_eq!(
        second.add_gif_favorite("late"),
        Err(HistoryError::StaleOwner)
    );
    let mut next = AccountHistory::open(path, &peer).unwrap();
    assert_eq!(physical_rows(&mut next), 0);
    assert!(next.read_gif_favorites().unwrap().is_empty());
    assert_eq!(other.read_gif_favorites().unwrap(), ["elsewhere"]);
}

fn populate_prior(path: &Path, version: usize) -> [u8; 16] {
    let mut old = HistoryDatabase::open_with(path, BASE, &MIGRATIONS[..version]).unwrap();
    let owner = old.restore(&account()).unwrap();
    old.write(&owner, |tx| {
        tx.execute("INSERT INTO recent_emoji(name) VALUES ('wave')", [])?;
        tx.execute("INSERT INTO history_post(id,channel_id,user_id,create_at,update_at,edit_at,type,message,hashtags,is_pinned) VALUES (?1,?2,?3,1,1,0,'','old post','',0)", params![POST, PEER, USER])?;
        Ok(())
    })
    .unwrap();
    owner.generation
}

#[test]
fn an_interrupted_0096_keeps_the_populated_0095_and_an_older_client_refuses_the_upgrade() {
    assert_eq!(MIGRATIONS.len(), PRIOR + 1);
    let dir = tempdir().unwrap();
    let generation = populate_prior(dir.path(), PRIOR);
    let mut broken: Vec<_> = MIGRATIONS[..PRIOR]
        .iter()
        .map(|m| Migration {
            statements: m.statements,
            objects: m.objects,
        })
        .collect();
    broken.push(Migration {
        statements: &[
            include_str!("../migrations/0096_gif_favorite.sql"),
            "CREATE INDEX broken_gif_index ON absent(position)",
        ],
        objects: MIGRATIONS[PRIOR].objects,
    });
    assert_eq!(
        HistoryDatabase::open_with(dir.path(), BASE, &broken).err(),
        Some(HistoryError::Storage)
    );
    let old = HistoryDatabase::open_with(dir.path(), BASE, &MIGRATIONS[..PRIOR]).unwrap();
    assert_eq!(old.version, PRIOR as i64);
    let untouched: (i64, String) = old
        .connection
        .query_row(
            "SELECT (SELECT count(*) FROM sqlite_schema WHERE name = 'gif_favorite'), message FROM history_post WHERE id = ?1",
            [POST],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(untouched, (0, "old post".to_owned()));
    drop(old);

    let mut db = open(dir.path());
    assert_eq!(db.database.version, MIGRATIONS.len() as i64);
    assert_eq!(db.owner.generation, generation);
    assert_eq!(db.read_post(POST).unwrap().unwrap().message, "old post");
    assert_eq!(db.read_recent_emoji().unwrap().len(), 1);
    assert!(db.read_gif_favorites().unwrap().is_empty());
    db.add_gif_favorite("kept").unwrap();
    drop(db);
    // An older client leaves the newer file untouched.
    assert_eq!(
        HistoryDatabase::open_with(dir.path(), BASE, &MIGRATIONS[..PRIOR]).err(),
        Some(HistoryError::UnsupportedSchema)
    );
    let mut reopened = open(dir.path());
    assert_eq!(reopened.read_gif_favorites().unwrap(), ["kept"]);
    assert_eq!(
        reopened.read_post(POST).unwrap().unwrap().message,
        "old post"
    );
}

#[test]
fn skipped_releases_upgrade_straight_to_favorites() {
    for version in [42, 90, 92] {
        let dir = tempdir().unwrap();
        populate_prior(dir.path(), version);
        let mut db = open(dir.path());
        assert_eq!(db.database.version, MIGRATIONS.len() as i64, "{version}");
        assert_eq!(db.read_recent_emoji().unwrap().len(), 1);
        assert_eq!(db.read_post(POST).unwrap().unwrap().message, "old post");
        db.add_gif_favorite("skip").unwrap();
        drop(db);
        assert_eq!(open(dir.path()).read_gif_favorites().unwrap(), ["skip"]);
    }
}
