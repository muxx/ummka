use super::{EventConnectionError, ServerEvent, StreamError};
use crate::rest::is_mattermost_id;
use serde::{Deserialize, Serialize};

/// An address in the signed account's draft collection.
#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OwnDraftChange {
    pub change: DraftChangeKind,
    pub channel_id: String,
    pub root_id: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum DraftChangeKind {
    Upserted,
    Deleted,
}

#[derive(Deserialize)]
struct Address {
    user_id: String,
    channel_id: String,
    root_id: String,
}

impl ServerEvent {
    pub fn own_draft_change(
        &self,
        account_user: &str,
    ) -> Result<Option<OwnDraftChange>, EventConnectionError> {
        let change = match self.name.as_str() {
            "draft_created" | "draft_updated" => DraftChangeKind::Upserted,
            "draft_deleted" => DraftChangeKind::Deleted,
            _ => return Ok(None),
        };
        let malformed = EventConnectionError::Protocol(StreamError::InvalidFrame);
        let recipient = self.broadcast_address("user_id")?;
        if !is_mattermost_id(account_user) || !is_mattermost_id(recipient) {
            return Err(malformed);
        }
        if recipient != account_user {
            return Ok(None);
        }
        let channel = self.broadcast_address("channel_id")?;
        let draft: Address = self.decode_object("draft")?;
        if draft.user_id != recipient
            || !is_mattermost_id(channel)
            || channel != draft.channel_id
            || (!draft.root_id.is_empty() && !is_mattermost_id(&draft.root_id))
        {
            return Err(malformed);
        }
        Ok(Some(OwnDraftChange {
            change,
            channel_id: draft.channel_id,
            root_id: (!draft.root_id.is_empty()).then_some(draft.root_id),
        }))
    }
}

#[cfg(test)]
mod tests;
