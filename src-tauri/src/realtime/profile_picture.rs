use super::{EventConnectionError, ServerEvent, StreamError};
use crate::rest::is_mattermost_id;
use serde::Serialize;
use serde_json::Value;

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProfilePictureChange {
    user_id: String,
    last_picture_update: i64,
}

impl ServerEvent {
    pub(crate) fn profile_picture_change(
        &self,
        account_user: &str,
    ) -> Result<Option<ProfilePictureChange>, EventConnectionError> {
        if self.name != "user_updated" {
            return Ok(None);
        }
        let recipient = self.broadcast_address("user_id")?;
        if !is_mattermost_id(account_user)
            || (!recipient.is_empty() && !is_mattermost_id(recipient))
        {
            return Err(EventConnectionError::Protocol(StreamError::InvalidFrame));
        }
        if (!recipient.is_empty() && recipient != account_user)
            || self
                .broadcast
                .get("omit_users")
                .and_then(|omitted| omitted.get(account_user))
                .and_then(Value::as_bool)
                == Some(true)
        {
            return Ok(None);
        }

        let malformed = || EventConnectionError::Protocol(StreamError::InvalidFrame);
        let user = self
            .data
            .get("user")
            .and_then(Value::as_object)
            .ok_or_else(malformed)?;
        let id = user
            .get("id")
            .and_then(Value::as_str)
            .filter(|id| is_mattermost_id(id))
            .ok_or_else(malformed)?;
        let Some(value) = user.get("last_picture_update") else {
            return Ok(None);
        };
        let version = value
            .as_i64()
            .filter(|value| value.unsigned_abs() < (1_u64 << 53))
            .ok_or_else(malformed)?;
        Ok((version != 0).then(|| ProfilePictureChange {
            user_id: id.to_owned(),
            last_picture_update: version,
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const ACCOUNT: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaa";
    const PEER: &str = "pppppppppppppppppppppppppp";

    fn event(user: Value, broadcast: Value) -> ServerEvent {
        ServerEvent {
            name: "user_updated".into(),
            data: json!({ "user": user }).as_object().unwrap().clone(),
            broadcast: broadcast.as_object().unwrap().clone(),
        }
    }

    #[test]
    fn signed_user_updated_projects_only_the_picture_for_self_and_visible_peers() {
        for (id, recipient, version) in [(PEER, "", 13), (ACCOUNT, ACCOUNT, -14)] {
            let event = event(
                json!({ "id": id, "last_picture_update": version, "position": "private", "props": {} }),
                json!({ "user_id": recipient, "channel_id": "", "team_id": "", "omit_users": null }),
            );
            let changed = event.profile_picture_change(ACCOUNT).unwrap().unwrap();
            assert_eq!(
                serde_json::to_value(changed).unwrap(),
                json!({"userId":id,"lastPictureUpdate":version})
            );
        }
    }

    #[test]
    fn skips_another_recipient_and_omitted_viewers_before_parsing_the_user() {
        for broadcast in [
            json!({ "user_id": PEER }),
            json!({ "omit_users": { ACCOUNT: true } }),
        ] {
            assert_eq!(
                event(Value::Null, broadcast)
                    .profile_picture_change(ACCOUNT)
                    .unwrap(),
                None
            );
        }
    }

    #[test]
    fn absent_or_zero_picture_is_ignored_while_invalid_data_remains_a_protocol_error() {
        for user in [
            json!({ "id": PEER }),
            json!({ "id": PEER, "last_picture_update": 0 }),
        ] {
            assert_eq!(
                event(user, json!({}))
                    .profile_picture_change(ACCOUNT)
                    .unwrap(),
                None
            );
        }
        for user in [
            json!("user must be an object"),
            json!({ "id": "bad", "last_picture_update": 13 }),
            json!({ "id": PEER, "last_picture_update": "13" }),
            json!({ "id": PEER, "last_picture_update": 1_u64 << 53 }),
        ] {
            assert!(matches!(
                event(user, json!({})).profile_picture_change(ACCOUNT),
                Err(EventConnectionError::Protocol(StreamError::InvalidFrame))
            ));
        }
    }
}
