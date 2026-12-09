// Only the daemon that allocated a number may remove that notification.
// Bus IDs distinguish concurrent graphical sessions sharing one data profile.
use super::Result;
use gtk::gio;
use rusqlite::{Connection, params};
use std::path::Path;

pub(super) struct Receipts {
    db: Connection,
    bus: String,
}

impl Receipts {
    pub(super) fn open(root: &Path, bus: String) -> Result<Self> {
        if !gio::dbus_is_guid(&bus) {
            return Err("invalid_notification_bus");
        }
        let mut db = Connection::open(root.join("notification-receipts.sqlite"))
            .map_err(|_| "notification_receipts_unavailable")?;
        let tx = db
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|_| "notification_receipts_unavailable")?;
        let version: u32 = tx
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .map_err(|_| "notification_receipts_unavailable")?;
        match version {
            0 => {
                let objects: i64 = tx
                    .query_row("SELECT count(*) FROM sqlite_schema", [], |row| row.get(0))
                    .map_err(|_| "notification_receipts_unavailable")?;
                if objects != 0 {
                    return Err("unsupported_notification_receipts");
                }
                tx.execute_batch("CREATE TABLE receipts (
                    bus TEXT NOT NULL, owner TEXT NOT NULL, id INTEGER NOT NULL CHECK(id BETWEEN 1 AND 4294967295),
                    PRIMARY KEY(bus,owner,id)) WITHOUT ROWID, STRICT;
                    PRAGMA user_version=1;").map_err(|_| "notification_receipts_unavailable")?;
            }
            1 => (),
            _ => return Err("unsupported_notification_receipts"),
        }
        tx.commit()
            .map_err(|_| "notification_receipts_unavailable")?;
        Ok(Self { db, bus })
    }

    pub(super) fn replace(&mut self, owner: &str, previous: u32, id: u32) -> Result<()> {
        if previous == id {
            return Ok(());
        }
        let tx = self
            .db
            .transaction()
            .map_err(|_| "notification_receipts_unavailable")?;
        tx.execute(
            "INSERT INTO receipts (bus,owner,id) VALUES (?1,?2,?3)",
            params![self.bus, owner, id],
        )
        .map_err(|_| "notification_receipts_unavailable")?;
        if previous != 0 {
            tx.execute(
                "DELETE FROM receipts WHERE bus=?1 AND owner=?2 AND id=?3",
                params![self.bus, owner, previous],
            )
            .map_err(|_| "notification_receipts_unavailable")?;
        }
        tx.commit().map_err(|_| "notification_receipts_unavailable")
    }

    pub(super) fn remove(&self, owner: &str, id: u32) -> Result<()> {
        self.db
            .execute(
                "DELETE FROM receipts WHERE bus=?1 AND owner=?2 AND id=?3",
                params![self.bus, owner, id],
            )
            .map(|_| ())
            .map_err(|_| "notification_receipts_unavailable")
    }

    pub(super) fn forget_owner(&self, owner: &str) -> Result<()> {
        self.db
            .execute(
                "DELETE FROM receipts WHERE bus=?1 AND owner=?2",
                params![self.bus, owner],
            )
            .map(|_| ())
            .map_err(|_| "notification_receipts_unavailable")
    }

    pub(super) fn pending(&self) -> Result<Vec<(String, u32)>> {
        let mut query = self
            .db
            .prepare("SELECT owner,id FROM receipts WHERE bus=?1 ORDER BY owner,id")
            .map_err(|_| "notification_receipts_unavailable")?;
        query
            .query_map([&self.bus], |row| Ok((row.get(0)?, row.get(1)?)))
            .and_then(Iterator::collect)
            .map_err(|_| "notification_receipts_unavailable")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const A: &str = "11111111111111111111111111111111";
    const B: &str = "22222222222222222222222222222222";

    #[test]
    fn reopening_retires_only_the_original_bus_and_daemon_receipts() {
        let root = tempfile::tempdir().unwrap();
        let mut a = Receipts::open(root.path(), A.into()).unwrap();
        let mut b = Receipts::open(root.path(), B.into()).unwrap();
        a.replace(":1.2", 0, 7).unwrap();
        b.replace(":1.2", 0, 7).unwrap();
        a.replace(":1.4", 0, 7).unwrap();
        a.replace(":1.2", 7, 9).unwrap();
        drop(a);
        let a = Receipts::open(root.path(), A.into()).unwrap();
        assert_eq!(
            a.pending().unwrap(),
            vec![(":1.2".into(), 9), (":1.4".into(), 7)]
        );
        a.forget_owner(":1.2").unwrap();
        assert_eq!(a.pending().unwrap(), vec![(":1.4".into(), 7)]);
        assert_eq!(b.pending().unwrap(), vec![(":1.2".into(), 7)]);
    }

    #[test]
    fn a_newer_format_survives_an_older_client() {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("notification-receipts.sqlite");
        let db = Connection::open(&file).unwrap();
        db.execute_batch("CREATE TABLE future (data TEXT); INSERT INTO future VALUES ('retain'); PRAGMA user_version=2;").unwrap();
        drop(db);
        assert!(Receipts::open(root.path(), A.into()).is_err());
        let db = Connection::open(&file).unwrap();
        assert_eq!(
            db.query_row("SELECT data FROM future", [], |r| r.get::<_, String>(0))
                .unwrap(),
            "retain"
        );
    }
}
