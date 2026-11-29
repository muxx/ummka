use crate::realtime::{EventConnectionError, MembershipChange, ServerEvent};
use crate::sessions::Account;
use serde::Serialize;

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(
    tag = "change",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum OwnChannelMembership {
    Joined {
        channel_id: String,
        team_id: Option<String>,
    },
    Left {
        channel_id: String,
    },
}

impl OwnChannelMembership {
    pub(super) fn project(
        event: &ServerEvent,
        account: &Account,
    ) -> Result<Option<Self>, EventConnectionError> {
        let Some(membership) = event
            .channel_membership(account)
            .map_err(EventConnectionError::Protocol)?
        else {
            return Ok(None);
        };
        if !membership.own {
            return Ok(None);
        }
        let channel_id = membership.channel_id.to_owned();
        Ok(Some(match membership.change {
            MembershipChange::Joined { team_id } => Self::Joined {
                channel_id,
                team_id: team_id.map(str::to_owned),
            },
            MembershipChange::Left { .. } => Self::Left { channel_id },
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::super::Notice;
    use super::*;
    use serde_json::{Value, json};

    #[test]
    fn personal_membership_exposes_only_the_account_change_and_its_known_address() {
        let user = "u".repeat(26);
        let peer = "p".repeat(26);
        let channel = "c".repeat(26);
        let team = "t".repeat(26);
        let account = Account::new("https://example.test", &user).unwrap();
        for (name, data, broadcast, expected) in [
            (
                "user_removed",
                json!({"channel_id": channel,"remover_id": peer}),
                json!({"user_id":user}),
                Some(json!({"kind":"ownChannelMembership","change":"left","channelId":channel})),
            ),
            (
                "user_removed",
                json!({"channel_id": channel,"remover_id": user}),
                json!({"user_id":user}),
                Some(json!({"kind":"ownChannelMembership","change":"left","channelId":channel})),
            ),
            (
                "user_removed",
                json!({"user_id": peer,"remover_id": peer}),
                json!({"channel_id":channel}),
                None,
            ),
            (
                "user_removed",
                json!({"channel_id":channel,"remover_id":user}),
                json!({"user_id":peer}),
                None,
            ),
            (
                "user_added",
                json!({"user_id": user,"team_id": team}),
                json!({"channel_id":channel}),
                Some(
                    json!({"kind":"ownChannelMembership","change":"joined","channelId":channel,"teamId":team}),
                ),
            ),
            (
                "user_added",
                json!({"user_id": user,"team_id": ""}),
                json!({"channel_id":channel}),
                Some(
                    json!({"kind":"ownChannelMembership","change":"joined","channelId":channel,"teamId":Value::Null}),
                ),
            ),
        ] {
            let frame = ServerEvent {
                name: name.into(),
                data: data.as_object().unwrap().clone(),
                broadcast: broadcast.as_object().unwrap().clone(),
            };
            let projected = OwnChannelMembership::project(&frame, &account)
                .unwrap()
                .map(|value| serde_json::to_value(Notice::OwnChannelMembership(value)).unwrap());
            assert_eq!(projected, expected);
        }
    }
}
