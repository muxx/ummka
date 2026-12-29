use super::{
    AccountHistory, HistoryError, StoredPost,
    posts::{READ, post_permitted},
};
use crate::rest::is_mattermost_id;
use rusqlite::{OptionalExtension, Transaction, TransactionBehavior, params};
use serde::{Deserialize, Serialize};

const MAX_TIME: i64 = (1 << 53) - 1;

#[derive(Debug, Deserialize, Serialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Cursor {
    at: i64,
    id: String,
}

#[derive(Debug, Serialize)]
pub(crate) struct Item {
    pub(super) at: i64,
    pub(super) post: StoredPost,
}

#[derive(Debug, Serialize)]
pub(crate) struct Page {
    pub(super) membership: String,
    pub(super) items: Vec<Item>,
    pub(super) next: Option<Cursor>,
}

// A channel can still be in the old sidebar after a team move. Hidden DMs and
// GMs remain in the catalog even when they are absent from the rendered list.
const CHANNELS: &str = "
    SELECT s.channel_id,t.name
    FROM sidebar_channel s JOIN joined_team t USING(team_id)
    WHERE s.team_id=?1 AND s.delete_at=0
    AND NOT EXISTS (
        SELECT 1 FROM channel_team_observation c WHERE c.channel_id=s.channel_id AND c.team_id<>?1
    ) AND NOT EXISTS (
        SELECT 1 FROM permalink_restriction r WHERE r.channel_id=s.channel_id AND r.post_id=''
    ) AND NOT EXISTS (
        SELECT 1 FROM channel_membership_change m WHERE m.channel_id=s.channel_id AND m.departed=1
    )";
pub(super) const CANDIDATES: &str = "
    SELECT p.id,p.last_peer_reaction_at,p.root_id
    FROM history_post p INDEXED BY history_received_order
    WHERE p.channel_id=?1 AND p.last_peer_reaction_at IS NOT NULL AND p.reaction_hidden=0
      AND (p.last_peer_reaction_at,p.id)<(?2,?3)
    ORDER BY p.last_peer_reaction_at DESC,p.id DESC";

fn candidates(
    tx: &Transaction<'_>,
    team: &str,
    before: Option<Cursor>,
    limit: usize,
) -> rusqlite::Result<Vec<Cursor>> {
    let before = before.unwrap_or(Cursor {
        at: MAX_TIME + 1,
        id: String::new(),
    });
    let mut channels = tx.prepare_cached(CHANNELS)?;
    let mut statement = tx.prepare_cached(CANDIDATES)?;
    let mut items: Vec<Cursor> = Vec::with_capacity(limit + 1);
    let mut eligible = channels.query([team])?;
    while let Some(entry) = eligible.next()? {
        let channel: String = entry.get(0)?;
        let name: String = entry.get(1)?;
        let mut rows = statement.query(params![channel, before.at, before.id])?;
        while let Some(row) = rows.next()? {
            let key = Cursor {
                id: row.get(0)?,
                at: row.get(1)?,
            };
            let position = items.partition_point(|current| current > &key);
            if position == limit {
                break;
            }
            if !permitted(tx, row, &key.id, &channel, &name)? {
                continue;
            }
            items.insert(position, key);
            items.truncate(limit);
        }
    }
    Ok(items)
}

fn permitted(
    tx: &Transaction<'_>,
    row: &rusqlite::Row<'_>,
    id: &str,
    channel: &str,
    name: &str,
) -> rusqlite::Result<bool> {
    if !post_permitted(tx, id, Some(channel), Some(name))? {
        return Ok(false);
    }
    // A signed reply need not include its root. A known restriction
    // still applies even when the reply itself is visible.
    match row.get::<_, Option<String>>(2)? {
        Some(root) => super::posts::reaction_root_permitted(tx, &root, channel, name),
        None => Ok(true),
    }
}

impl AccountHistory {
    pub(crate) fn read_received_reactions(
        &mut self,
        team: &str,
        before: Option<Cursor>,
        limit: usize,
    ) -> Result<Page, HistoryError> {
        if !is_mattermost_id(team)
            || !(1..=30).contains(&limit)
            || before
                .as_ref()
                .is_some_and(|c| !(1..=MAX_TIME).contains(&c.at) || !is_mattermost_id(&c.id))
        {
            return Err(HistoryError::InvalidPost);
        }
        self.read(|tx| {
            let keys = candidates(tx, team, before, limit + 1)?;
            page(tx, team, keys, limit)
        })
    }

    // Only recheck the opening rows displaced beyond the current cursor.
    pub(crate) fn retained_reactions(
        &mut self,
        team: &str,
        ids: &[String],
    ) -> Result<Page, HistoryError> {
        if !is_mattermost_id(team) || ids.len() > 30 || !ids.iter().all(|id| is_mattermost_id(id)) {
            return Err(HistoryError::InvalidPost);
        }
        self.read(|tx| {
            let mut query = tx.prepare_cached(&retained_query())?;
            let mut keys = Vec::new();
            for id in ids {
                let mut rows = query.query(params![team, id])?;
                if let Some(row) = rows.next()?
                    && permitted(
                        tx,
                        row,
                        id,
                        &row.get::<_, String>(3)?,
                        &row.get::<_, String>(4)?,
                    )?
                {
                    keys.push(Cursor {
                        id: id.clone(),
                        at: row.get(1)?,
                    });
                }
            }
            page(tx, team, keys, ids.len())
        })
    }
}

pub(super) fn retained_query() -> String {
    format!(
        "SELECT p.id,p.last_peer_reaction_at,p.root_id,p.channel_id,c.name
      FROM history_post p JOIN ({CHANNELS}) c ON c.channel_id=p.channel_id
      WHERE p.id=?2 AND p.last_peer_reaction_at IS NOT NULL AND p.reaction_hidden=0"
    )
}

fn page(
    tx: &Transaction<'_>,
    team: &str,
    keys: Vec<Cursor>,
    limit: usize,
) -> rusqlite::Result<Page> {
    let mut query = tx.prepare_cached(READ)?;
    let mut items = Vec::with_capacity(limit);
    let mut next = None;
    let more = keys.len() > limit;
    for key in keys.into_iter().take(limit) {
        let mut post = query.query_row([&key.id], StoredPost::from_row)?;
        if let Some(rows) = &mut post.reactions {
            super::reactions::retain_peer_badges(rows, &post.user_id);
        }
        items.push(Item { at: key.at, post });
        if more && items.len() == limit {
            next = Some(key);
        }
    }
    Ok(Page {
        items,
        next,
        membership: membership(tx, team)?,
    })
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Tab {
    #[default]
    Mentions,
    Reactions,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Operation {
    Read,
    Select { tab: Tab, membership: String },
}

#[derive(Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Activity {
    pub(super) membership: String,
    pub(super) compact_tab: Tab,
}

impl AccountHistory {
    pub(crate) fn reaction_activity(
        &mut self,
        team: &str,
        operation: Operation,
    ) -> Result<Activity, HistoryError> {
        if !is_mattermost_id(team) {
            return Err(HistoryError::InvalidDirectory);
        }
        let behavior = if matches!(operation, Operation::Read) {
            TransactionBehavior::Deferred
        } else {
            TransactionBehavior::Immediate
        };
        self.database
            .access(&self.owner, behavior, |tx| Ok(operation.apply(tx, team)?))
    }
}

// The departure revision invalidates stale tab writes after rejoining.
fn membership(tx: &Transaction<'_>, team: &str) -> rusqlite::Result<String> {
    tx.prepare_cached(
        "SELECT CAST(coalesce(d.observation,0) AS TEXT)
        FROM joined_team t LEFT JOIN permalink_team_departure d USING(team_id)
        WHERE t.team_id=?1",
    )?
    .query_row([team], |row| row.get(0))
    .optional()
    .map(Option::unwrap_or_default)
}

impl Operation {
    fn apply(self, tx: &Transaction<'_>, team: &str) -> rusqlite::Result<Activity> {
        let current = membership(tx, team)?;
        if current.is_empty() {
            return Ok(Activity::default());
        }
        let compact_tab = match self {
            Self::Select { tab, membership } if membership == current => {
                let name = match tab {
                    Tab::Mentions => "mentions",
                    Tab::Reactions => "reactions",
                };
                tx.execute(
                    "INSERT INTO history_reaction_view(team_id,compact_tab) VALUES(?1,?2)
                     ON CONFLICT(owner,team_id) DO UPDATE SET compact_tab=excluded.compact_tab",
                    params![team, name],
                )?;
                tab
            }
            _ => tx
                .prepare_cached(
                    "SELECT compact_tab='reactions' FROM history_reaction_view
                     WHERE owner=1 AND team_id=?1",
                )?
                .query_row([team], |row| {
                    Ok(if row.get(0)? {
                        Tab::Reactions
                    } else {
                        Tab::Mentions
                    })
                })
                .optional()?
                .unwrap_or_default(),
        };
        Ok(Activity {
            membership: current,
            compact_tab,
        })
    }
}
