use super::{ServerEvent, StreamError};
use crate::rest::is_mattermost_id;
use serde::Serialize;
use serde_json::Value;

#[derive(Debug, Eq, PartialEq)]
pub struct TypingEvent<'a> {
    pub channel_id: &'a str,
    pub user_id: &'a str,
    pub root_id: Option<&'a str>,
}

/// Address of a typing event visible to the signed account.
#[derive(Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ChannelTyping {
    channel_id: String,
    user_id: String,
    root_id: Option<String>,
}

impl ServerEvent {
    pub(crate) fn channel_typing(&self, account_user: &str) -> Option<ChannelTyping> {
        if self.name != "typing" || !is_mattermost_id(account_user) {
            return None;
        }
        let recipient = self.broadcast_address("user_id").ok()?;
        if (!recipient.is_empty() && recipient != account_user)
            || self
                .broadcast
                .get("omit_users")
                .and_then(|users| users.get(account_user))
                .and_then(Value::as_bool)
                == Some(true)
        {
            return None;
        }
        // The server forwards the sender's parent string verbatim. Ignore a
        // malformed ephemeral address while preserving the shared stream.
        let address = self.typing().ok()??;
        (address.user_id != account_user).then(|| ChannelTyping {
            channel_id: address.channel_id.to_owned(),
            user_id: address.user_id.to_owned(),
            root_id: address.root_id.map(str::to_owned),
        })
    }

    pub fn typing(&self) -> Result<Option<TypingEvent<'_>>, StreamError> {
        if self.name != "typing" {
            return Ok(None);
        }
        fn id(value: Option<&Value>) -> Result<&str, StreamError> {
            value
                .and_then(Value::as_str)
                .filter(|s| is_mattermost_id(s))
                .ok_or(StreamError::InvalidFrame)
        }
        let parent = self
            .data
            .get("parent_id")
            .and_then(Value::as_str)
            .ok_or(StreamError::InvalidFrame)?;
        if !parent.is_empty() && !is_mattermost_id(parent) {
            return Err(StreamError::InvalidFrame);
        }
        Ok(Some(TypingEvent {
            channel_id: id(self.broadcast.get("channel_id"))?,
            user_id: id(self.data.get("user_id"))?,
            root_id: (!parent.is_empty()).then_some(parent),
        }))
    }
}
