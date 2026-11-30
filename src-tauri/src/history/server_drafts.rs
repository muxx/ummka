//! Complete signed draft observations, separate from the composer and outbox.
use super::{
    AccountHistory, HistoryError, HistoryOwner, PendingPostFile,
    drafts::{AdoptedDraftContent, visible_draft_channel},
    pending::{MAX_FILES, PublicationFields},
    posts::reserve_observation,
};
use crate::rest::is_mattermost_id;
use rusqlite::{OptionalExtension, Row, Transaction, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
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
    pub(super) channel_id: String,
    pub(super) root_id: Option<String>,
    pub(super) message: String,
    create_at: i64,
    pub(super) update_at: i64,
    delete_at: i64,
    pub(super) file_ids: Vec<String>,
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
    pub(super) fn fingerprint(&self) -> [u8; 32] {
        let mut content = serde_json::json!([
            self.user_id,
            self.channel_id,
            self.root_id,
            self.create_at,
            self.message,
            self.r#type.as_deref().unwrap_or_default(),
            nonempty_fields(self.props.as_ref()),
            nonempty_fields(self.priority.as_ref()),
            self.file_ids,
        ]);
        content.sort_all_objects();
        Sha256::digest(serde_json::to_vec(&content).expect("JSON value serializes")).into()
    }

    pub(super) fn matches_local<'a>(
        &self,
        message: &str,
        file_ids: impl IntoIterator<Item = &'a str>,
        fields: Option<&PublicationFields>,
    ) -> bool {
        self.message == message
            && file_ids
                .into_iter()
                .eq(self.file_ids.iter().map(String::as_str))
            && self.r#type.as_deref().unwrap_or_default().is_empty()
            && nonempty_fields(self.props.as_ref())
                == nonempty_fields(fields.and_then(|fields| fields.props.as_ref()))
            && nonempty_fields(self.priority.as_ref())
                == nonempty_fields(fields.and_then(|fields| fields.priority.as_ref()))
    }

    pub(super) fn adoptable_content(&self) -> Option<AdoptedDraftContent> {
        if self.r#type.as_ref().is_some_and(|kind| !kind.is_empty())
            || (self.root_id.is_some() && nonempty_fields(self.priority.as_ref()).is_some())
            || self.file_ids.len() > MAX_FILES
            || self.file_ids.iter().collect::<HashSet<_>>().len() != self.file_ids.len()
        {
            return None;
        }
        let descriptions = self
            .metadata
            .as_ref()
            .and_then(|metadata| metadata.get("files"))
            .and_then(Value::as_array);
        let files = self
            .file_ids
            .iter()
            .map(|id| {
                let details = descriptions.and_then(|rows| {
                    rows.iter()
                        .find(|row| row.get("id").and_then(Value::as_str) == Some(id.as_str()))
                });
                PendingPostFile {
                    id: id.clone(),
                    name: details
                        .and_then(|file| file.get("name"))
                        .and_then(Value::as_str)
                        .map(str::to_owned),
                    size: details
                        .and_then(|file| file.get("size"))
                        .and_then(Value::as_i64)
                        .filter(|size| (0..=(1_i64 << 53) - 1).contains(size)),
                }
            })
            .collect();
        Some(AdoptedDraftContent {
            files,
            fields: PublicationFields {
                props: self.props.clone(),
                priority: self.priority.clone(),
            },
        })
    }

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

fn nonempty_fields(fields: Option<&Map<String, Value>>) -> Option<&Map<String, Value>> {
    fields.filter(|fields| !fields.is_empty())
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

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum ServerDraftState {
    Unloaded,
    Forbidden,
    Disabled { scope: DisabledScope },
    Available,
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
pub(super) const ADDRESSED: &str = concat!(
    "SELECT payload FROM server_draft AS draft WHERE channel_id=?2 AND root_id=?3
     AND team_id IN (?1,'') AND ",
    visible_draft_channel!()
);

fn visible(tx: &Transaction<'_>, team: &str) -> rusqlite::Result<VisibleChannels> {
    tx.prepare_cached(VISIBLE)?
        .query_map([team], |row| Ok((row.get(0)?, (row.get(1)?, row.get(2)?))))?
        .collect()
}

pub(super) fn row_draft(row: &Row<'_>) -> rusqlite::Result<ServerDraft> {
    serde_json::from_str(&row.get::<_, String>(0)?).map_err(|error| {
        rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(error))
    })
}

pub(super) fn addressed(
    tx: &Transaction<'_>,
    team: &str,
    channel: &str,
    root: &str,
) -> rusqlite::Result<Option<ServerDraft>> {
    tx.prepare_cached(ADDRESSED)?
        .query_row(params![team, channel, root], row_draft)
        .optional()
}

pub(super) fn matching_fingerprint<'a>(
    tx: &Transaction<'_>,
    channel: &str,
    root: &str,
    message: &str,
    file_ids: impl IntoIterator<Item = &'a str>,
    fields: Option<&PublicationFields>,
) -> rusqlite::Result<Option<[u8; 32]>> {
    let row = tx
        .prepare_cached(
            "SELECT json_remove(payload, '$.metadata')
         FROM server_draft WHERE channel_id=?1 AND root_id=?2",
        )?
        .query_row([channel, root], row_draft)
        .optional()?;
    // A local write is authority for its actual send content only.
    Ok(row
        .filter(|draft| draft.matches_local(message, file_ids, fields))
        .map(|draft| draft.fingerprint()))
}

pub(super) fn state(tx: &Transaction<'_>, team: &str) -> rusqlite::Result<ServerDraftState> {
    if !tx.query_row(TEAM_JOINED, [team], |row| row.get::<_, bool>(0))? {
        return Ok(ServerDraftState::Forbidden);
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
        return Ok(ServerDraftState::Disabled { scope });
    }
    let available: Option<bool> = tx
        .query_row(
            "SELECT available FROM server_draft_team WHERE team_id=?1",
            [team],
            |row| row.get(0),
        )
        .optional()?
        .flatten();
    Ok(match available {
        None => ServerDraftState::Unloaded,
        Some(false) => ServerDraftState::Forbidden,
        Some(true) => ServerDraftState::Available,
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
        self.read(|tx| match state(tx, team)? {
            ServerDraftState::Unloaded => Ok(StoredServerDrafts::Unloaded),
            ServerDraftState::Forbidden => Ok(StoredServerDrafts::Forbidden),
            ServerDraftState::Disabled { scope } => Ok(StoredServerDrafts::Disabled { scope }),
            ServerDraftState::Available => {
                let drafts = if let Some((channel, root)) = address {
                    addressed(tx, team, channel, root)?.into_iter().collect()
                } else {
                    tx.prepare_cached(ORDERED)?
                        .query_map([team], row_draft)?
                        .collect::<rusqlite::Result<_>>()?
                };
                Ok(StoredServerDrafts::Available { drafts })
            }
        })
    }
}

#[cfg(test)]
mod tests;
