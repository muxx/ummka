use super::{AccountHistory, HistoryError, HistoryOwner, posts::reserve_observation};
use crate::rest::is_mattermost_id;
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct CommandCatalogRow {
    pub trigger: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub display_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auto_complete: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auto_complete_hint: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub auto_complete_desc: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub autocomplete_icon_data: Option<String>,
}

pub(crate) struct CommandCatalogLoad {
    owner: HistoryOwner,
    team: String,
    issued: i64,
}

const SELECT_CATALOG: &str =
    "SELECT snapshot FROM team_command_catalog WHERE team_id = ?1 AND generation = ?2";

impl AccountHistory {
    pub(crate) fn read_command_catalog(
        &mut self,
        team: &str,
    ) -> Result<Option<Vec<CommandCatalogRow>>, HistoryError> {
        if !is_mattermost_id(team) {
            return Err(HistoryError::InvalidDirectory);
        }
        let generation = self.owner.generation;
        let raw: Option<String> = self.read(|tx| {
            Ok(tx
                .query_row(SELECT_CATALOG, params![team, generation], |row| row.get(0))
                .optional()?
                .flatten())
        })?;
        raw.map(|json| serde_json::from_str(&json).map_err(|_| HistoryError::Storage))
            .transpose()
    }

    pub(crate) fn begin_command_catalog_load(
        &mut self,
        team: &str,
    ) -> Result<Option<CommandCatalogLoad>, HistoryError> {
        if !is_mattermost_id(team) {
            return Err(HistoryError::InvalidDirectory);
        }
        let owner = self.owner.clone();
        self.write(|tx| {
            let joined: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM joined_team WHERE team_id = ?1)",
                [team],
                |row| row.get(0),
            )?;
            if !joined {
                return Ok(None);
            }
            let issued = reserve_observation(tx)?;
            tx.execute(
                "INSERT INTO team_command_catalog (team_id, generation, issued) VALUES (?1, ?2, ?3)
                 ON CONFLICT(team_id) DO UPDATE SET issued=excluded.issued, generation=excluded.generation,
                 snapshot=CASE WHEN generation=excluded.generation THEN snapshot ELSE NULL END",
                params![team, owner.generation, issued],
            )?;
            Ok(Some(CommandCatalogLoad { owner, team: team.to_owned(), issued }))
        })
    }

    pub(crate) fn publish_command_catalog(
        &mut self,
        load: CommandCatalogLoad,
        rows: Option<Vec<CommandCatalogRow>>,
    ) -> Result<bool, HistoryError> {
        if self.owner != load.owner {
            return Err(HistoryError::StaleOwner);
        }
        let snapshot = rows
            .map(|rows| {
                let mut triggers = HashSet::with_capacity(rows.len());
                if rows
                    .iter()
                    .any(|row| row.trigger.is_empty() || !triggers.insert(&row.trigger))
                {
                    return Err(HistoryError::InvalidDirectory);
                }
                serde_json::to_string(&rows).map_err(|_| HistoryError::InvalidDirectory)
            })
            .transpose()?;
        self.write(|tx| Ok(tx.execute(
            "UPDATE team_command_catalog SET snapshot=?1 WHERE team_id=?2 AND generation=?3 AND issued=?4",
            params![snapshot, load.team, load.owner.generation, load.issued],
        )? == 1))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        history::{DirectoryTeam, HistoryDatabase, schema::MIGRATIONS},
        sessions::Account,
    };

    const INSTALLATION: &str = "https://commands.example.test/mm";
    const USER: &str = "uuuuuuuuuuuuuuuuuuuuuuuuuu";
    const A: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaa";
    const B: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbb";

    fn account(installation: &str) -> Account {
        Account::new(installation, USER).unwrap()
    }

    fn set_teams(view: &mut AccountHistory, ids: &[&str]) {
        let teams = ids
            .iter()
            .map(|id| DirectoryTeam {
                id: (*id).into(),
                name: (*id).into(),
                display_name: (*id).into(),
                preference_rank: None,
                roles: None,
                group_constrained: None,
                last_team_icon_update: None,
            })
            .collect::<Vec<_>>();
        let load = view.begin_team_directory_load().unwrap();
        assert!(view.store_team_directory(load, &teams, None).unwrap());
    }

    fn command(name: &str) -> CommandCatalogRow {
        serde_json::from_value(serde_json::json!({
            "trigger": name, "id": "", "autoComplete": false,
            "autoCompleteHint": "  пример ✓ ", "autocompleteIconData": "catalog-icon"
        }))
        .unwrap()
    }

    fn load(view: &mut AccountHistory, team: &str) -> CommandCatalogLoad {
        view.begin_command_catalog_load(team).unwrap().unwrap()
    }

    #[test]
    fn complete_replacement_is_ordered_and_rejects_superseded_or_duplicate_results() {
        let root = tempfile::tempdir().unwrap();
        let mut a = AccountHistory::open(root.path(), &account(INSTALLATION)).unwrap();
        let mut b = AccountHistory::open(root.path(), &account(INSTALLATION)).unwrap();
        assert!(a.begin_command_catalog_load(A).unwrap().is_none());
        set_teams(&mut a, &[A, B]);
        assert_eq!(a.read_command_catalog(A).unwrap(), None);
        let initial = load(&mut a, A);
        let stale = load(&mut a, B);
        assert!(
            a.publish_command_catalog(initial, Some(vec![command("release"), command("help")]))
                .unwrap()
        );
        let denied = load(&mut b, B);
        assert!(b.publish_command_catalog(denied, None).unwrap());
        assert!(
            !a.publish_command_catalog(stale, Some(vec![command("old")]))
                .unwrap()
        );
        assert_eq!(b.read_command_catalog(B).unwrap(), None);
        assert_eq!(
            b.read_command_catalog(A).unwrap(),
            Some(vec![command("release"), command("help")])
        );
        let broken = load(&mut b, A);
        assert_eq!(
            b.publish_command_catalog(broken, Some(vec![command("help"), command("help")])),
            Err(HistoryError::InvalidDirectory)
        );
        assert_eq!(
            a.read_command_catalog(A).unwrap(),
            Some(vec![command("release"), command("help")])
        );
        let refreshed = load(&mut b, A);
        assert!(
            b.publish_command_catalog(refreshed, Some(vec![command("help")]))
                .unwrap()
        );
        set_teams(&mut a, &[A, B]);
        assert_eq!(
            a.read_command_catalog(A).unwrap(),
            Some(vec![command("help")])
        );
        let stale = load(&mut a, A);
        set_teams(&mut b, &[B]);
        set_teams(&mut b, &[A, B]);
        assert!(
            !a.publish_command_catalog(stale, Some(vec![command("old")]))
                .unwrap()
        );
        assert_eq!(b.read_command_catalog(A).unwrap(), None);
        let empty = load(&mut b, A);
        assert!(b.publish_command_catalog(empty, Some(vec![])).unwrap());
        drop(a);
        drop(b);
        let mut reopened = AccountHistory::open(root.path(), &account(INSTALLATION)).unwrap();
        assert_eq!(reopened.read_command_catalog(A).unwrap(), Some(vec![]));
        assert_eq!(reopened.read_command_catalog(B).unwrap(), None);
    }

    #[test]
    fn another_installation_and_a_new_login_cannot_read_or_restore_the_old_catalog() {
        let root = tempfile::tempdir().unwrap();
        let current = account(INSTALLATION);
        let mut old = AccountHistory::open(root.path(), &current).unwrap();
        set_teams(&mut old, &[A]);
        let seed = load(&mut old, A);
        assert!(
            old.publish_command_catalog(seed, Some(vec![command("help")]))
                .unwrap()
        );
        let mut other = AccountHistory::open(
            root.path(),
            &account("https://commands.example.test/elsewhere"),
        )
        .unwrap();
        assert_eq!(other.read_command_catalog(A).unwrap(), None);
        let late = load(&mut old, A);
        HistoryDatabase::retire_existing(root.path(), &current, true).unwrap();
        let mut new = AccountHistory::open(root.path(), &current).unwrap();
        assert_eq!(old.read_command_catalog(A), Err(HistoryError::StaleOwner));
        assert_eq!(new.read_command_catalog(A).unwrap(), None);
        assert_eq!(
            new.publish_command_catalog(late, Some(vec![command("old")])),
            Err(HistoryError::StaleOwner)
        );
        let fresh = load(&mut new, A);
        assert_eq!(new.read_command_catalog(A).unwrap(), None);
        assert!(
            new.publish_command_catalog(fresh, Some(vec![command("help")]))
                .unwrap()
        );
        HistoryDatabase::purge_account(root.path(), &current).unwrap();
        let mut reauthenticated = AccountHistory::open(root.path(), &current).unwrap();
        assert_eq!(reauthenticated.read_command_catalog(A).unwrap(), None);
        assert!(
            reauthenticated
                .begin_command_catalog_load(A)
                .unwrap()
                .is_none()
        );
    }

    #[test]
    fn explicit_account_purge_removes_catalog_rows_from_disk() {
        let root = tempfile::tempdir().unwrap();
        let current = account(INSTALLATION);
        let mut view = AccountHistory::open(root.path(), &current).unwrap();
        set_teams(&mut view, &[A, B]);

        let saved = load(&mut view, A);
        assert!(
            view.publish_command_catalog(saved, Some(vec![command("help")]))
                .unwrap()
        );
        let pending = load(&mut view, B);
        let stored_rows = || {
            HistoryDatabase::open(root.path(), INSTALLATION)
                .unwrap()
                .connection
                .query_row("SELECT count(*) FROM team_command_catalog", [], |row| {
                    row.get::<_, u32>(0)
                })
                .unwrap()
        };
        assert_eq!(stored_rows(), 2);

        HistoryDatabase::purge_account(root.path(), &current).unwrap();
        assert_eq!(stored_rows(), 0);
        assert_eq!(
            view.publish_command_catalog(pending, Some(vec![command("late")])),
            Err(HistoryError::StaleOwner)
        );
    }

    #[test]
    fn migration_retains_directory_and_older_reader_refuses_to_change_it() {
        let root = tempfile::tempdir().unwrap();
        let current = account(INSTALLATION);
        let mut previous =
            HistoryDatabase::open_with(root.path(), INSTALLATION, &MIGRATIONS[..39]).unwrap();
        let owner = previous.restore(&current).unwrap();
        previous.write(&owner, |tx| {
            tx.execute("INSERT INTO team_directory(owner,published) VALUES (1,1)", [])?;
            tx.execute("INSERT INTO joined_team(position,team_id,name,display_name,selected) VALUES (0,?1,'release','Release',1)", [A])?;
            Ok(())
        }).unwrap();
        drop(previous);
        let mut view = AccountHistory::open(root.path(), &current).unwrap();
        assert_eq!(view.owner.generation, owner.generation);
        assert_eq!(
            view.read_team_directory()
                .unwrap()
                .unwrap()
                .selected_team
                .as_deref(),
            Some(A)
        );
        let load = load(&mut view, A);
        assert!(
            view.publish_command_catalog(load, Some(vec![command("help")]))
                .unwrap()
        );
        view.read(|tx| {
            let plan = tx.query_row(
                &format!("EXPLAIN QUERY PLAN {SELECT_CATALOG}"),
                params![A, owner.generation],
                |row| row.get::<_, String>(3),
            )?;
            assert!(plan.contains("USING PRIMARY KEY (team_id=?)"), "{plan}");
            Ok(())
        })
        .unwrap();
        assert_eq!(
            HistoryDatabase::open_with(root.path(), INSTALLATION, &MIGRATIONS[..39]).err(),
            Some(HistoryError::UnsupportedSchema)
        );
        assert_eq!(
            view.read_command_catalog(A).unwrap(),
            Some(vec![command("help")])
        );
    }
}
