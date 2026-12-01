use super::ServerEvent;
use crate::{
    post_reminder_target::{valid_target, valid_username},
    rest::is_mattermost_id,
};
use serde::Serialize;
use serde_json::Value;

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OwnPostReminderReceipt {
    pub receipt_id: String,
    pub channel_id: String,
    pub post_id: String,
    pub team_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub username: Option<String>,
    pub target_time: u64,
}

impl ServerEvent {
    pub fn own_post_reminder_receipt(&self, account_user: &str) -> Option<OwnPostReminderReceipt> {
        if self.name != "ephemeral_message" || !self.addressed_to(account_user).ok()? {
            return None;
        }
        // The ephemeral envelope also carries unrelated personal command output.
        let post: Value = self.decode_object("post").ok()?;
        let props = post.get("props")?;
        if post.get("type")?.as_str()? != "system_ephemeral"
            || props.get("type")?.as_str()? != "reminder"
            || post.get("user_id")?.as_str()? != account_user
        {
            return None;
        }
        let receipt_id = post.get("id")?.as_str()?;
        let channel_id = post.get("channel_id")?.as_str()?;
        let post_id = props.get("post_id")?.as_str()?;
        let team_name = props.get("team_name")?.as_str()?;
        let target_time = props.get("target_time")?.as_u64()?;
        if !is_mattermost_id(receipt_id)
            || !is_mattermost_id(channel_id)
            || self.broadcast_address("channel_id").ok()? != channel_id
            || !valid_target(post_id, team_name, receipt_id)
            || !(1..=(1 << 53) - 1).contains(&target_time)
        {
            return None;
        }
        let username = props
            .get("username")
            .and_then(Value::as_str)
            .filter(|name| valid_username(name))
            .map(str::to_owned);
        Some(OwnPostReminderReceipt {
            receipt_id: receipt_id.to_owned(),
            channel_id: channel_id.to_owned(),
            post_id: post_id.to_owned(),
            team_name: team_name.to_owned(),
            username,
            target_time,
        })
    }
}

#[cfg(test)]
mod tests;
