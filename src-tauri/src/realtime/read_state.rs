use super::{EventConnectionError, ServerEvent, StreamError};
use crate::rest::is_mattermost_id;
use serde::Serialize;
use serde_json::Value;
use std::collections::BTreeMap;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(
    tag = "scope",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum OwnReadChange {
    ChannelViews {
        channel_times: BTreeMap<String, u64>,
    },
    ChannelUnread {
        channel_id: String,
        post_id: String,
        last_viewed_at: u64,
        msg_count: u64,
        msg_count_root: u64,
        mention_count: u64,
        mention_count_root: u64,
        urgent_mention_count: u64,
    },
    Thread {
        team_id: Option<String>,
        channel_id: String,
        thread_id: String,
        timestamp: u64,
        unread_replies: u64,
        unread_mentions: u64,
        previous_unread_replies: u64,
        previous_unread_mentions: u64,
    },
    ChannelThreads {
        channel_id: String,
        timestamp: u64,
    },
    TeamThreads {
        team_id: String,
        timestamp: Option<u64>,
    },
}

fn invalid() -> EventConnectionError {
    EventConnectionError::Protocol(StreamError::InvalidFrame)
}

fn id(value: &str) -> Result<String, EventConnectionError> {
    is_mattermost_id(value)
        .then(|| value.to_owned())
        .ok_or_else(invalid)
}

fn number(value: &Value) -> Result<u64, EventConnectionError> {
    value
        .as_u64()
        .filter(|n| *n < (1 << 53))
        .ok_or_else(invalid)
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(
    tag = "change",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum FollowedThreadChange {
    Updated {
        #[serde(skip_serializing_if = "Option::is_none")]
        address: Option<ThreadAddress>,
    },
    Following {
        thread_id: String,
        following: bool,
    },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadAddress {
    thread_id: String,
    channel_id: String,
}

fn thread_address(value: Option<&Value>) -> Result<Option<ThreadAddress>, EventConnectionError> {
    let Some(value) = value else { return Ok(None) };
    let encoded = value.as_str().ok_or_else(invalid)?;
    let thread: Value = serde_json::from_str(encoded).map_err(|_| invalid())?;
    let fields = thread.as_object().ok_or_else(invalid)?;
    let thread_id = fields
        .get("id")
        .map(|v| id(v.as_str().ok_or_else(invalid)?))
        .transpose()?;
    let Some(post) = fields.get("post").filter(|p| !p.is_null()) else {
        return Ok(None);
    };
    let post = post.as_object().ok_or_else(invalid)?;
    let post_id = post
        .get("id")
        .map(|v| id(v.as_str().ok_or_else(invalid)?))
        .transpose()?;
    let channel_id = post
        .get("channel_id")
        .map(|v| id(v.as_str().ok_or_else(invalid)?))
        .transpose()?;
    let (Some(thread_id), Some(post_id), Some(channel_id)) = (thread_id, post_id, channel_id)
    else {
        return Ok(None);
    };
    if thread_id != post_id || post.get("root_id").is_some_and(|r| r.as_str() != Some("")) {
        return Err(invalid());
    }
    Ok(Some(ThreadAddress {
        thread_id,
        channel_id,
    }))
}

impl ServerEvent {
    pub(crate) fn followed_thread_change(
        &self,
        user: &str,
    ) -> Result<Option<FollowedThreadChange>, EventConnectionError> {
        if !matches!(
            self.name.as_str(),
            "thread_updated" | "thread_follow_changed"
        ) || self.broadcast_address("user_id")? != user
        {
            return Ok(None);
        }
        Ok(Some(if self.name == "thread_updated" {
            FollowedThreadChange::Updated {
                address: thread_address(self.data.get("thread"))?,
            }
        } else {
            FollowedThreadChange::Following {
                thread_id: id(self
                    .data
                    .get("thread_id")
                    .and_then(Value::as_str)
                    .ok_or_else(invalid)?)?,
                following: self
                    .data
                    .get("state")
                    .and_then(Value::as_bool)
                    .ok_or_else(invalid)?,
            }
        }))
    }

    pub fn own_read_change(
        &self,
        user: &str,
    ) -> Result<Option<OwnReadChange>, EventConnectionError> {
        if !matches!(
            self.name.as_str(),
            "multiple_channels_viewed" | "post_unread" | "thread_read_changed"
        ) || !self.addressed_to(user)?
        {
            return Ok(None);
        }
        let channel = self.broadcast_address("channel_id")?;
        let team = self.broadcast_address("team_id")?;
        let data_number = |key: &str| number(self.data.get(key).ok_or_else(invalid)?);
        let data_id = |key: &str| {
            id(self
                .data
                .get(key)
                .and_then(Value::as_str)
                .ok_or_else(invalid)?)
        };
        let change = match self.name.as_str() {
            "multiple_channels_viewed" if channel.is_empty() && team.is_empty() => {
                let times = self
                    .data
                    .get("channel_times")
                    .and_then(Value::as_object)
                    .ok_or_else(invalid)?;
                let channel_times = times
                    .iter()
                    .map(|(key, value)| Ok((id(key)?, number(value)?)))
                    .collect::<Result<_, EventConnectionError>>()?;
                OwnReadChange::ChannelViews { channel_times }
            }
            "post_unread" => OwnReadChange::ChannelUnread {
                channel_id: id(channel)?,
                post_id: data_id("post_id")?,
                last_viewed_at: data_number("last_viewed_at")?,
                msg_count: data_number("msg_count")?,
                msg_count_root: data_number("msg_count_root")?,
                mention_count: data_number("mention_count")?,
                mention_count_root: data_number("mention_count_root")?,
                urgent_mention_count: data_number("urgent_mention_count")?,
            },
            "thread_read_changed" if self.data.contains_key("thread_id") && channel.is_empty() => {
                OwnReadChange::Thread {
                    team_id: (!team.is_empty()).then(|| id(team)).transpose()?,
                    channel_id: data_id("channel_id")?,
                    thread_id: data_id("thread_id")?,
                    timestamp: data_number("timestamp")?,
                    unread_replies: data_number("unread_replies")?,
                    unread_mentions: data_number("unread_mentions")?,
                    previous_unread_replies: data_number("previous_unread_replies")?,
                    previous_unread_mentions: data_number("previous_unread_mentions")?,
                }
            }
            "thread_read_changed"
                if !self.data.contains_key("thread_id")
                    && ![
                        "channel_id",
                        "unread_mentions",
                        "unread_replies",
                        "previous_unread_mentions",
                        "previous_unread_replies",
                    ]
                    .iter()
                    .any(|key| self.data.contains_key(*key)) =>
            {
                match (team.is_empty(), channel.is_empty()) {
                    (true, false) => OwnReadChange::ChannelThreads {
                        channel_id: id(channel)?,
                        timestamp: data_number("timestamp")?,
                    },
                    (false, true) => OwnReadChange::TeamThreads {
                        team_id: id(team)?,
                        timestamp: self.data.get("timestamp").map(number).transpose()?,
                    },
                    _ => return Err(invalid()),
                }
            }
            _ => return Err(invalid()),
        };
        Ok(Some(change))
    }
}

#[cfg(test)]
mod tests;
