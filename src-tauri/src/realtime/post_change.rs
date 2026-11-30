use super::{EventConnectionError, ServerEvent, StreamError};
use crate::rest::is_mattermost_id;
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// An authenticated invalidation of published history. Carries no server-controlled diagnostics.
#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChannelPostChange {
    pub kind: PostChangeKind,
    pub channel_id: String,
    pub post_id: String,
    pub root_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub audience: Option<PostAudience>,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct PostAudience {
    pub mentioned: Option<bool>,
    pub following: Option<bool>,
}

fn includes_account(value: Option<&Value>, account_user: &str) -> Option<bool> {
    let Some(value) = value else {
        return Some(false);
    };
    let ids: Vec<String> = serde_json::from_str(value.as_str()?).ok()?;
    if ids.iter().any(|id| !is_mattermost_id(id)) {
        return None;
    }
    Some(ids.iter().any(|id| id == account_user))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum PostChangeKind {
    Created,
    Edited,
    Deleted,
}

#[derive(Deserialize)]
struct Address {
    id: String,
    #[serde(default)]
    channel_id: String,
    #[serde(default)]
    root_id: String,
    #[serde(default, rename = "type")]
    post_type: String,
}

fn malformed() -> EventConnectionError {
    EventConnectionError::Protocol(StreamError::InvalidFrame)
}

impl ServerEvent {
    pub fn channel_post_change(
        &self,
        account_user: &str,
    ) -> Result<Option<ChannelPostChange>, EventConnectionError> {
        let kind = match self.name.as_str() {
            "posted" => PostChangeKind::Created,
            "post_edited" => PostChangeKind::Edited,
            "post_deleted" => PostChangeKind::Deleted,
            _ => return Ok(None),
        };
        let channel = self.broadcast_address("channel_id")?;
        let recipient = self.broadcast_address("user_id")?;
        if !is_mattermost_id(account_user)
            || (!recipient.is_empty() && !is_mattermost_id(recipient))
        {
            return Err(malformed());
        }
        if !recipient.is_empty() && recipient != account_user {
            return Ok(None);
        }
        let post: Address = self.decode_object("post")?;
        if post.post_type == "system_ephemeral" {
            return Ok(None);
        }
        if (channel.is_empty() && recipient.is_empty())
            || (!channel.is_empty() && channel != post.channel_id)
            || !is_mattermost_id(&post.channel_id)
            || !is_mattermost_id(&post.id)
            || (!post.root_id.is_empty()
                && (!is_mattermost_id(&post.root_id) || post.root_id == post.id))
        {
            return Err(malformed());
        }
        Ok(Some(ChannelPostChange {
            kind,
            channel_id: post.channel_id,
            post_id: post.id,
            root_id: (!post.root_id.is_empty()).then_some(post.root_id),
            audience: (kind == PostChangeKind::Created).then(|| PostAudience {
                mentioned: includes_account(self.data.get("mentions"), account_user),
                following: includes_account(self.data.get("followers"), account_user),
            }),
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const CHANNEL: &str = "cccccccccccccccccccccccccc";
    const USER: &str = "uuuuuuuuuuuuuuuuuuuuuuuuuu";
    const POST: &str = "pppppppppppppppppppppppppp";
    const ROOT: &str = "rrrrrrrrrrrrrrrrrrrrrrrrrr";
    fn frame(name: &str, post: Value, route: Value) -> ServerEvent {
        ServerEvent {
            name: name.into(),
            data: json!({"post":post.to_string()})
                .as_object()
                .unwrap()
                .clone(),
            broadcast: route.as_object().unwrap().clone(),
        }
    }

    #[test]
    fn post_changes_expose_only_the_address_kind_and_created_audience() {
        for (name, kind) in [
            ("posted", "created"),
            ("post_edited", "edited"),
            ("post_deleted", "deleted"),
        ] {
            for root in ["", ROOT] {
                let post = json!({"id":POST,"channel_id":CHANNEL,"root_id":root,"message":"private body","props":{"arbitrary":true}});
                let mut e = frame(name, post, json!({"channel_id":CHANNEL}));
                if name != "posted" {
                    e.data
                        .insert("mentions".into(), json!(json!([USER]).to_string()));
                    e.data.insert("followers".into(), json!("malformed"));
                }
                let value = serde_json::to_value(e.channel_post_change(USER).unwrap()).unwrap();
                let mut expected = json!({"kind":kind,"channelId":CHANNEL,"postId":POST,"rootId":(!root.is_empty()).then_some(root)});
                if name == "posted" {
                    expected["audience"] = json!({"mentioned":false,"following":false});
                }
                assert_eq!(value, expected);
            }
        }
    }

    #[test]
    fn audience_is_independent_for_each_recipient_and_field() {
        let post = json!({"id":POST,"channel_id":CHANNEL,"root_id":ROOT});
        let peer = "bbbbbbbbbbbbbbbbbbbbbbbbbb";
        for (mentions, expected) in [
            (json!(json!([USER]).to_string()), json!(true)),
            (json!(json!([peer]).to_string()), json!(false)),
            (json!("[]"), json!(false)),
            (json!([USER]), Value::Null),
            (Value::Null, Value::Null),
            (json!("not JSON"), Value::Null),
            (json!("{}"), Value::Null),
            (json!("null"), Value::Null),
            (json!(json!([USER, "invalid"]).to_string()), Value::Null),
            (json!(json!([USER, 4]).to_string()), Value::Null),
        ] {
            let mut e = frame("posted", post.clone(), json!({"channel_id":CHANNEL}));
            e.data.insert("mentions".into(), mentions);
            e.data
                .insert("followers".into(), json!(json!([peer]).to_string()));
            let value = serde_json::to_value(e.channel_post_change(USER).unwrap()).unwrap();
            assert_eq!(
                value,
                json!({"kind":"created","channelId":CHANNEL,"postId":POST,"rootId":ROOT,
                    "audience":{"mentioned":expected,"following":false}})
            );
        }
        let mut e = frame("posted", post, json!({"channel_id":CHANNEL}));
        e.data
            .insert("mentions".into(), json!(json!([USER]).to_string()));
        e.data.insert("followers".into(), json!("broken"));
        let value = serde_json::to_value(e.channel_post_change(USER).unwrap()).unwrap();
        assert_eq!(
            value["audience"],
            json!({"mentioned":true,"following":null})
        );
        let other = serde_json::to_value(e.channel_post_change(peer).unwrap()).unwrap();
        assert_eq!(
            other["audience"],
            json!({"mentioned":false,"following":null})
        );
    }

    #[test]
    fn distinguishes_personal_delivery_from_transient_posts() {
        let post = json!({"id":POST,"channel_id":CHANNEL});
        assert!(
            frame("posted", post.clone(), json!({"user_id":USER}))
                .channel_post_change(USER)
                .unwrap()
                .is_some()
        );
        assert!(
            frame("posted", post.clone(), json!({"user_id":ROOT}))
                .channel_post_change(USER)
                .unwrap()
                .is_none()
        );
        assert!(
            frame(
                "post_deleted",
                json!({"id":POST,"user_id":USER,"type":"system_ephemeral"}),
                json!({"user_id":USER})
            )
            .channel_post_change(USER)
            .unwrap()
            .is_none()
        );
        assert!(
            frame("ephemeral_message", Value::Null, json!({}))
                .channel_post_change(USER)
                .unwrap()
                .is_none()
        );
        assert_eq!(
            frame("post_edited", post, json!({"channel_id":ROOT})).channel_post_change(USER),
            Err(malformed())
        );
    }

    #[test]
    fn rejects_malformed_published_addresses_before_application() {
        for (post, route) in [
            (
                json!({"id":"x","channel_id":CHANNEL}),
                json!({"channel_id":CHANNEL}),
            ),
            (
                json!({"id":POST,"channel_id":CHANNEL,"root_id":POST}),
                json!({"channel_id":CHANNEL}),
            ),
            (
                json!({"id":POST,"channel_id":CHANNEL,"root_id":"bad"}),
                json!({"channel_id":CHANNEL}),
            ),
            (json!({"id":POST,"channel_id":""}), json!({"user_id":USER})),
            (json!({"id":POST}), json!({"user_id":USER})),
            (json!({"id":POST,"channel_id":CHANNEL}), json!({})),
            (
                json!({"id":POST,"channel_id":CHANNEL}),
                json!({"channel_id":null}),
            ),
            (json!([POST, CHANNEL]), json!({"channel_id":CHANNEL})),
        ] {
            assert_eq!(
                frame("posted", post, route).channel_post_change(USER),
                Err(malformed())
            );
        }
    }
}
