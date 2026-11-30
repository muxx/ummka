use super::Address;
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

pub(super) fn project_membership(
    event: &ServerEvent,
    account: &Account,
) -> Result<Option<Address>, EventConnectionError> {
    let Some(membership) = event
        .channel_membership(account)
        .map_err(EventConnectionError::Protocol)?
    else {
        return Ok(None);
    };
    let channel_id = membership.channel_id.to_owned();
    if !membership.own {
        return Ok(Some(Address::ChannelAudience(channel_id)));
    }
    Ok(Some(Address::Membership(match membership.change {
        MembershipChange::Joined { team_id } => OwnChannelMembership::Joined {
            channel_id,
            team_id: team_id.map(str::to_owned),
        },
        MembershipChange::Left { .. } => OwnChannelMembership::Left { channel_id },
    })))
}

#[cfg(test)]
mod tests {
    use super::super::Notice;
    use super::*;
    use serde_json::{Value, json};

    #[test]
    fn membership_keeps_own_changes_and_only_the_address_of_other_changes() {
        let user = "u".repeat(26);
        let peer = "p".repeat(26);
        let channel = "c".repeat(26);
        let team = "t".repeat(26);
        let account = Account::new("https://example.test", &user).unwrap();
        for (name, data, broadcast, expected) in [
            (
                "user_added",
                json!({"user_id":peer,"team_id":team}),
                json!({"channel_id":channel}),
                Some(json!({"kind":"channelAudienceChanged","channelId":channel})),
            ),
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
                Some(json!({"kind":"channelAudienceChanged","channelId":channel})),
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
            let projected = project_membership(&frame, &account)
                .unwrap()
                .map(|value| match value {
                    Address::Membership(change) => Notice::OwnChannelMembership(change),
                    Address::ChannelAudience(channel_id) => {
                        Notice::ChannelAudienceChanged { channel_id }
                    }
                    _ => panic!("expected membership or audience"),
                })
                .map(|notice| serde_json::to_value(notice).unwrap());
            assert_eq!(projected, expected);
        }
    }
}
