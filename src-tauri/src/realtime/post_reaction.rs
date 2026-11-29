use super::{EventConnectionError, ServerEvent, StreamError};
use crate::rest::is_mattermost_id;
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Deserialize, Eq, Hash, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PostReactionAddress {
    pub channel_id: String,
    pub post_id: String,
}

#[derive(Deserialize)]
struct WireReaction {
    user_id: String,
    post_id: String,
    channel_id: String,
    emoji_name: String,
}

impl ServerEvent {
    pub(crate) fn post_reaction_address(
        &self,
        account_user: &str,
    ) -> Result<Option<PostReactionAddress>, EventConnectionError> {
        if !matches!(self.name.as_str(), "reaction_added" | "reaction_removed") {
            return Ok(None);
        }
        let invalid = || EventConnectionError::Protocol(StreamError::InvalidFrame);
        let channel = self.broadcast_address("channel_id")?;
        let recipient = self.broadcast_address("user_id")?;
        if !recipient.is_empty() {
            if !is_mattermost_id(recipient) {
                return Err(invalid());
            }
            if recipient != account_user {
                return Ok(None);
            }
        }
        let reaction: WireReaction = self.decode_object("reaction")?;
        if !is_mattermost_id(channel)
            || (!reaction.channel_id.is_empty() && reaction.channel_id != channel)
            || !is_mattermost_id(&reaction.post_id)
            || !is_mattermost_id(&reaction.user_id)
            || !(1..=64).contains(&reaction.emoji_name.len())
            || !reaction
                .emoji_name
                .bytes()
                .all(|ch| ch.is_ascii_alphanumeric() || b"_+-".contains(&ch))
        {
            return Err(invalid());
        }
        // Remove receipts have no reaction channel or create timestamp. The
        // signed broadcast supplies the channel; no timestamp orders two streams.
        Ok(Some(PostReactionAddress {
            channel_id: channel.to_owned(),
            post_id: reaction.post_id,
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const CHANNEL: &str = "cccccccccccccccccccccccccc";
    const OTHER: &str = "oooooooooooooooooooooooooo";
    const USER: &str = "uuuuuuuuuuuuuuuuuuuuuuuuuu";
    const POST: &str = "pppppppppppppppppppppppppp";

    fn frame(kind: &str, row_channel: &str, user: &str) -> ServerEvent {
        ServerEvent {
            name: kind.to_owned(),
            data: json!({"reaction": json!({
                "post_id":POST, "channel_id":row_channel, "user_id":OTHER, "emoji_name":"+1",
                "create_at":0, "update_at":7, "delete_at":0
            }).to_string()})
            .as_object()
            .unwrap()
            .clone(),
            broadcast: json!({"channel_id":CHANNEL, "user_id":user})
                .as_object()
                .unwrap()
                .clone(),
        }
    }

    #[test]
    fn reacts_only_to_the_signed_channel_address() {
        for (kind, row_channel) in [("reaction_added", CHANNEL), ("reaction_removed", "")] {
            assert_eq!(
                frame(kind, row_channel, "").post_reaction_address(USER),
                Ok(Some(PostReactionAddress {
                    channel_id: CHANNEL.into(),
                    post_id: POST.into()
                }))
            );
            assert_eq!(
                frame(kind, row_channel, OTHER).post_reaction_address(USER),
                Ok(None)
            );
        }
        assert!(
            frame("reaction_added", OTHER, "")
                .post_reaction_address(USER)
                .is_err()
        );
        assert_eq!(
            frame("post_edited", "", "").post_reaction_address(USER),
            Ok(None)
        );
    }
}
