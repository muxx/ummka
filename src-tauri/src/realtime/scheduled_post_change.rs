use super::{EventConnectionError, OwnChangeKind, ServerEvent, StreamError};
use crate::rest::is_mattermost_id;
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// An address in the signed account's schedule.
#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OwnScheduledPostChange {
    pub change: OwnChangeKind,
    pub scheduled_post_id: String,
    pub channel_id: String,
    pub root_id: Option<String>,
}

#[derive(Deserialize)]
struct Address {
    id: String,
    user_id: String,
    channel_id: String,
    root_id: String,
}

impl ServerEvent {
    pub fn own_scheduled_post_change(
        &self,
        account_user: &str,
    ) -> Result<Option<OwnScheduledPostChange>, EventConnectionError> {
        let change = match self.name.as_str() {
            "scheduled_post_created" | "scheduled_post_updated" => OwnChangeKind::Upserted,
            "scheduled_post_deleted" => OwnChangeKind::Deleted,
            _ => return Ok(None),
        };
        if !self.addressed_to(account_user)? {
            return Ok(None);
        }
        // Mattermost routes these events to the user, with no broadcast channel.
        let scheduled: Address = self.decode_object("scheduledPost")?;
        if self.broadcast.get("channel_id").and_then(Value::as_str) != Some("")
            || scheduled.user_id != account_user
            || !is_mattermost_id(&scheduled.id)
            || !is_mattermost_id(&scheduled.channel_id)
            || (!scheduled.root_id.is_empty() && !is_mattermost_id(&scheduled.root_id))
        {
            return Err(EventConnectionError::Protocol(StreamError::InvalidFrame));
        }
        Ok(Some(OwnScheduledPostChange {
            change,
            scheduled_post_id: scheduled.id,
            channel_id: scheduled.channel_id,
            root_id: (!scheduled.root_id.is_empty()).then_some(scheduled.root_id),
        }))
    }
}

#[cfg(test)]
mod tests;
