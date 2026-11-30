use crate::realtime::{ChannelMembershipEvent, MembershipChange};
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

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ChannelAudienceChange {
    channel_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    own: Option<&'static str>,
}

impl From<&ChannelMembershipEvent<'_>> for ChannelAudienceChange {
    fn from(membership: &ChannelMembershipEvent<'_>) -> Self {
        let own = membership.own.then_some(match membership.change {
            MembershipChange::Joined { .. } => "joined",
            MembershipChange::Left { .. } => "left",
        });
        Self {
            channel_id: membership.channel_id.to_owned(),
            own,
        }
    }
}

pub(super) fn own_membership(
    membership: ChannelMembershipEvent<'_>,
) -> Option<OwnChannelMembership> {
    membership.own.then(|| {
        let channel_id = membership.channel_id.to_owned();
        match membership.change {
            MembershipChange::Joined { team_id } => OwnChannelMembership::Joined {
                channel_id,
                team_id: team_id.map(str::to_owned),
            },
            MembershipChange::Left { .. } => OwnChannelMembership::Left { channel_id },
        }
    })
}

#[cfg(test)]
mod tests {
    use super::super::Notice;
    use super::*;
    use crate::{realtime::ServerEvent, sessions::Account};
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
            let projected = frame
                .channel_membership(&account)
                .unwrap()
                .map(|membership| {
                    let change =
                        serde_json::to_value(ChannelAudienceChange::from(&membership)).unwrap();
                    assert_eq!(change["channelId"], channel);
                    assert!(change.get("userId").is_none());
                    if let Some(own) = own_membership(membership) {
                        let notice =
                            serde_json::to_value(Notice::OwnChannelMembership(own)).unwrap();
                        assert_eq!(change["own"], notice["change"]);
                        notice
                    } else {
                        assert!(change.get("own").is_none());
                        json!({"kind":"channelAudienceChanged","channelId":change["channelId"]})
                    }
                });
            assert_eq!(projected, expected);
        }
    }
}
