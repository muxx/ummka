//! Complete signed draft observations, separate from the composer and outbox.
use super::{
    AccountHistory, HistoryError, HistoryOwner, drafts::visible_draft_channel,
    posts::reserve_observation,
};
use crate::rest::is_mattermost_id;
use rusqlite::{OptionalExtension, Row, Transaction, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::{HashMap, HashSet};

type VisibleChannels = HashMap<String, (bool, Option<String>)>;

pub(crate) struct ServerDraftLoad {
    owner: HistoryOwner,
    team: String,
    order: i64,
    visible: VisibleChannels,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum DisabledScope {
    Installation,
    User,
}

impl DisabledScope {
    fn as_str(self) -> &'static str {
        match self {
            Self::Installation => "installation",
            Self::User => "user",
        }
    }
}

#[derive(Debug, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ServerDraft {
    user_id: String,
    channel_id: String,
    root_id: Option<String>,
    message: String,
    create_at: i64,
    update_at: i64,
    delete_at: i64,
    file_ids: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    r#type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    props: Option<Map<String, Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    metadata: Option<Map<String, Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    priority: Option<Map<String, Value>>,
}

impl ServerDraft {
    fn valid(&self, user: &str) -> bool {
        const MAX_SAFE_INTEGER: i64 = (1 << 53) - 1;
        self.user_id == user
            && is_mattermost_id(&self.channel_id)
            && self
                .root_id
                .as_ref()
                .is_none_or(|root| is_mattermost_id(root))
            && (1..=MAX_SAFE_INTEGER).contains(&self.create_at)
            && (1..=MAX_SAFE_INTEGER).contains(&self.update_at)
            && self.delete_at == 0
            && self.file_ids.iter().all(|id| is_mattermost_id(id))
    }
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum ServerDraftPublication {
    Available { drafts: Vec<ServerDraft> },
    Forbidden,
    Disabled { scope: DisabledScope },
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum StoredServerDrafts {
    Unloaded,
    Forbidden,
    Disabled { scope: DisabledScope },
    Available { drafts: Vec<ServerDraft> },
}

const TEAM_JOINED: &str = "SELECT EXISTS(SELECT 1 FROM joined_team WHERE team_id=?1)";
const HAS_CHANNEL_CATALOG: &str = "SELECT EXISTS(SELECT 1 FROM joined_team JOIN sidebar_team USING(team_id) WHERE team_id=?1 AND published=1)";
const VISIBLE: &str = concat!(
    "SELECT DISTINCT draft.channel_id, draft.kind IN ('D','G'), membership.empty_revision
     FROM sidebar_channel AS draft LEFT JOIN channel_membership_change AS membership USING(channel_id)
     WHERE ((draft.kind IN ('D','G') AND draft.delete_at=0)
         OR (draft.team_id=?1 AND draft.kind IN ('O','P') AND draft.delete_at=0))
     AND ", visible_draft_channel!()
);

const ORDERED: &str = concat!(
    "WITH visible_drafts AS NOT MATERIALIZED (
        SELECT payload, updated, channel_id, root_id, team_id
        FROM server_draft AS draft WHERE ",
    visible_draft_channel!(),
    ")
     SELECT payload, updated, channel_id, root_id FROM visible_drafts WHERE team_id=?1
     UNION ALL
     SELECT payload, updated, channel_id, root_id FROM visible_drafts WHERE team_id=''
     ORDER BY updated DESC, channel_id, root_id"
);
const ADDRESSED: &str = concat!(
    "SELECT payload FROM server_draft AS draft WHERE channel_id=?2 AND root_id=?3
     AND team_id IN (?1,'') AND ",
    visible_draft_channel!()
);

fn visible(tx: &Transaction<'_>, team: &str) -> rusqlite::Result<VisibleChannels> {
    tx.prepare_cached(VISIBLE)?
        .query_map([team], |row| Ok((row.get(0)?, (row.get(1)?, row.get(2)?))))?
        .collect()
}

fn row_draft(row: &Row<'_>) -> rusqlite::Result<ServerDraft> {
    serde_json::from_str(&row.get::<_, String>(0)?).map_err(|error| {
        rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(error))
    })
}

fn replace_buckets(
    tx: &Transaction<'_>,
    load: &ServerDraftLoad,
    rows: Vec<ServerDraft>,
    include_shared: bool,
) -> rusqlite::Result<()> {
    let current = visible(tx, &load.team)?;
    tx.execute("DELETE FROM server_draft WHERE team_id=?1", [&load.team])?;
    if include_shared {
        tx.execute("DELETE FROM server_draft WHERE team_id=''", [])?;
    }
    let mut insert = tx.prepare_cached(
        "INSERT INTO server_draft (channel_id, root_id, team_id, updated, payload)
         VALUES (?1, ?2, ?3, ?4, ?5)",
    )?;
    for row in rows {
        let Some(scope @ (shared, _)) = current.get(&row.channel_id) else {
            continue;
        };
        if (*shared && !include_shared) || load.visible.get(&row.channel_id) != Some(scope) {
            continue;
        }
        let team = if *shared { "" } else { &load.team };
        let payload = serde_json::to_string(&row)
            .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?;
        insert.execute(params![
            row.channel_id,
            row.root_id.as_deref().unwrap_or(""),
            team,
            row.update_at,
            payload
        ])?;
    }
    Ok(())
}

impl AccountHistory {
    pub(crate) fn begin_server_draft_load(
        &mut self,
        team: &str,
    ) -> Result<Option<ServerDraftLoad>, HistoryError> {
        if !is_mattermost_id(team) {
            return Err(HistoryError::InvalidDirectory);
        }
        let owner = self.owner.clone();
        self.write(|tx| {
            if !tx.query_row(HAS_CHANNEL_CATALOG, [team], |row| row.get::<_, bool>(0))? {
                return Ok(None);
            }
            let order = reserve_observation(tx)?;
            tx.execute(
                "INSERT INTO server_draft_team (team_id, issued) VALUES (?1, ?2)
                 ON CONFLICT(team_id) DO UPDATE SET issued=excluded.issued",
                params![team, order],
            )?;
            Ok(Some(ServerDraftLoad {
                owner,
                team: team.to_owned(),
                order,
                visible: visible(tx, team)?,
            }))
        })
    }

    pub(crate) fn publish_server_drafts(
        &mut self,
        load: ServerDraftLoad,
        publication: ServerDraftPublication,
        mut cancelled: impl FnMut() -> bool,
    ) -> Result<bool, HistoryError> {
        if load.owner != self.owner {
            return Err(HistoryError::StaleOwner);
        }
        if let ServerDraftPublication::Available { drafts } = &publication {
            let mut addresses = HashSet::with_capacity(drafts.len());
            let user = self.owner.account.user_id();
            if drafts
                .iter()
                .any(|row| !row.valid(user) || !addresses.insert((&row.channel_id, &row.root_id)))
            {
                return Err(HistoryError::InvalidDraft);
            }
        }
        let applied = self.database.access(&self.owner, TransactionBehavior::Immediate, |tx| {
            if cancelled() || !tx.query_row(
                "SELECT EXISTS(
                    SELECT 1 FROM server_draft_team JOIN joined_team USING(team_id)
                    WHERE team_id=?1 AND issued=?2
                )", params![load.team, load.order], |row| row.get::<_, bool>(0),
            )? {
                return Ok(false);
            }
            let (latest, shared) = tx.query_row(
                "SELECT latest, shared FROM server_draft_state WHERE owner=1", [],
                |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?)),
            ).optional()?.unwrap_or_default();
            match publication {
                ServerDraftPublication::Disabled { scope } => {
                    if load.order < latest {
                        return Ok(false);
                    }
                    tx.execute("DELETE FROM server_draft", [])?;
                    // Removing each issued serial invalidates every older ticket, including
                    // a later dispatch that was still answering when access was withdrawn.
                    tx.execute("DELETE FROM server_draft_team", [])?;
                    tx.execute(
                        "INSERT INTO server_draft_state (owner, latest, disabled) VALUES (1, ?1, ?2)
                         ON CONFLICT(owner) DO UPDATE SET latest=excluded.latest, disabled=excluded.disabled, shared=0",
                        params![load.order, scope.as_str()],
                    )?;
                }
                ServerDraftPublication::Forbidden => {
                    // A team refusal supplies no account-wide availability observation.
                    tx.execute("UPDATE server_draft_team SET available=0 WHERE team_id=?1", [&load.team])?;
                }
                ServerDraftPublication::Available { drafts } => {
                    // The server returns all D/G for this account, regardless of the requested team.
                    replace_buckets(tx, &load, drafts, load.order > shared)?;
                    tx.execute(
                        "INSERT INTO server_draft_state (owner, latest, shared) VALUES (1, ?1, ?2)
                         ON CONFLICT(owner) DO UPDATE SET latest=excluded.latest, shared=excluded.shared, disabled=NULL",
                        params![latest.max(load.order), shared.max(load.order)],
                    )?;
                    tx.execute("UPDATE server_draft_team SET available=1 WHERE team_id=?1", [&load.team])?;
                }
            }
            if cancelled() {
                return Err(HistoryError::Cancelled);
            }
            Ok(true)
        });
        match applied {
            Err(HistoryError::Cancelled) => Ok(false),
            result => result,
        }
    }

    pub(crate) fn read_server_drafts(
        &mut self,
        team: &str,
        address: Option<(&str, Option<&str>)>,
    ) -> Result<StoredServerDrafts, HistoryError> {
        if !is_mattermost_id(team) {
            return Err(HistoryError::InvalidDirectory);
        }
        let address = address
            .map(|(channel, root)| {
                super::drafts::root_key(channel, root).map(|root| (channel, root))
            })
            .transpose()?;
        self.read(|tx| {
            if !tx.query_row(TEAM_JOINED, [team], |row| row.get::<_, bool>(0))? {
                return Ok(StoredServerDrafts::Forbidden);
            }
            let disabled: Option<String> = tx
                .query_row(
                    "SELECT disabled FROM server_draft_state WHERE owner=1",
                    [],
                    |row| row.get(0),
                )
                .optional()?
                .flatten();
            if let Some(disabled) = disabled {
                let scope = match disabled.as_str() {
                    "installation" => DisabledScope::Installation,
                    "user" => DisabledScope::User,
                    _ => return Err(rusqlite::Error::InvalidQuery),
                };
                return Ok(StoredServerDrafts::Disabled { scope });
            }
            let available: Option<bool> = tx
                .query_row(
                    "SELECT available FROM server_draft_team WHERE team_id=?1",
                    [team],
                    |row| row.get(0),
                )
                .optional()?
                .flatten();
            match available {
                None => Ok(StoredServerDrafts::Unloaded),
                Some(false) => Ok(StoredServerDrafts::Forbidden),
                Some(true) => {
                    let drafts = if let Some((channel, root)) = address {
                        tx.prepare_cached(ADDRESSED)?
                            .query_row(params![team, channel, root], row_draft)
                            .optional()?
                            .into_iter()
                            .collect()
                    } else {
                        tx.prepare_cached(ORDERED)?
                            .query_map([team], row_draft)?
                            .collect::<rusqlite::Result<_>>()?
                    };
                    Ok(StoredServerDrafts::Available { drafts })
                }
            }
        })
    }
}

#[cfg(test)]
mod tests;
