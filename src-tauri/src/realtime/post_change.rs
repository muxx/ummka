use super::{EventConnectionError, ServerEvent, StreamError};
use crate::rest::is_mattermost_id;
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// An authenticated invalidation of published history. Carries no server-controlled diagnostics.
#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChannelPostChange {
    #[serde(skip)]
    pub(crate) visit: Option<VisitPost>,
    pub kind: PostChangeKind,
    pub channel_id: String,
    pub post_id: String,
    pub root_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub audience: Option<PostAudience>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notification: Option<PostNotificationMetadata>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub author_id: Option<String>,
}

/// Facts needed to decide whether this creation can displace an open-channel visit.
#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct VisitPost {
    pub(crate) own: bool,
    #[serde(rename = "type")]
    pub(crate) post_type: String,
    pub(crate) from_webhook: bool,
    pub(crate) added_self: bool,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct PostAudience {
    pub mentioned: Option<bool>,
    pub following: Option<bool>,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PostNotificationMetadata {
    #[serde(skip_serializing_if = "Option::is_none")]
    should_ack: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    channel_kind: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    channel_display_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    sender_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    image: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    other_file: Option<bool>,
}

fn file_flag(value: Option<&Value>) -> Option<bool> {
    match value {
        None => Some(false),
        Some(value) if value.as_str() == Some("true") => Some(true),
        Some(_) => None,
    }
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
    user_id: Value,
    #[serde(default)]
    root_id: String,
    #[serde(default, rename = "type")]
    post_type: String,
}

// Keep values borrowed and opaque. Duplicate object keys use their last value,
// just as JSON.parse does when the signed history is read.
fn raw_field<'a>(object: &'a str, field: &str) -> Option<&'a str> {
    let fields: std::collections::BTreeMap<String, &serde_json::value::RawValue> =
        serde_json::from_str(object).ok()?;
    fields.get(field).map(|value| value.get())
}

fn malformed() -> EventConnectionError {
    EventConnectionError::Protocol(StreamError::InvalidFrame)
}

impl ServerEvent {
    fn post_notification_metadata(&self) -> PostNotificationMetadata {
        let text = |key| self.data.get(key).and_then(Value::as_str);
        PostNotificationMetadata {
            should_ack: self
                .data
                .get("should_ack")
                .and_then(Value::as_bool)
                .filter(|v| *v),
            channel_kind: text("channel_type")
                .filter(|kind| matches!(*kind, "O" | "P" | "D" | "G"))
                .map(str::to_owned),
            channel_display_name: text("channel_display_name").map(str::to_owned),
            sender_name: text("sender_name").map(str::to_owned),
            image: file_flag(self.data.get("image")),
            other_file: file_flag(self.data.get("otherFile")),
        }
    }

    fn visit_post(&self, post: &Address, account_user: &str) -> Option<VisitPost> {
        let own = post.user_id.as_str() == Some(account_user);
        let system = post.post_type.starts_with("system_");
        if !own && !system {
            return None;
        }
        let matches_prop = |field: &str, expected: &str| {
            self.data
                .get("post")
                .and_then(Value::as_str)
                .and_then(|post| raw_field(post, "props"))
                .and_then(|props| raw_field(props, field))
                .and_then(|value| serde_json::from_str::<String>(value).ok())
                .is_some_and(|value| value == expected)
        };
        Some(VisitPost {
            own,
            post_type: post.post_type.clone(),
            from_webhook: own && !system && matches_prop("from_webhook", "true"),
            added_self: post.post_type == "system_add_to_channel"
                && matches_prop("addedUserId", account_user),
        })
    }

    pub fn channel_post_change(
        &self,
        account_user: &str,
    ) -> Result<Option<ChannelPostChange>, EventConnectionError> {
        let kind = match self.name.as_str() {
            "posted" | "persistent_notification_triggered" => PostChangeKind::Created,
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
        if self.name == "persistent_notification_triggered" && recipient != account_user {
            return Ok(None);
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
        let created = kind == PostChangeKind::Created;
        let visit = if created {
            self.visit_post(&post, account_user)
        } else {
            None
        };
        Ok(Some(ChannelPostChange {
            visit,
            kind,
            channel_id: post.channel_id,
            post_id: post.id,
            root_id: (!post.root_id.is_empty()).then_some(post.root_id),
            author_id: if created {
                post.user_id
                    .as_str()
                    .filter(|id| is_mattermost_id(id))
                    .map(str::to_owned)
            } else {
                None
            },
            audience: (created).then(|| PostAudience {
                mentioned: includes_account(self.data.get("mentions"), account_user),
                following: includes_account(self.data.get("followers"), account_user),
            }),
            notification: created.then(|| self.post_notification_metadata()),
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
    fn only_created_changes_expose_audience_and_notification_metadata() {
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
                    e.data.insert("image".into(), json!("true"));
                    e.data.insert("sender_name".into(), json!("@ignored"));
                }
                let value = serde_json::to_value(e.channel_post_change(USER).unwrap()).unwrap();
                let mut expected = json!({"kind":kind,"channelId":CHANNEL,"postId":POST,"rootId":(!root.is_empty()).then_some(root)});
                if name == "posted" {
                    expected["audience"] = json!({"mentioned":false,"following":false});
                    expected["notification"] = json!({"image":false,"otherFile":false});
                }
                assert_eq!(value, expected);
            }
        }
    }

    #[test]
    fn only_a_signed_post_with_an_explicit_true_requests_a_receipt() {
        for (request, wanted) in [
            (json!(true), true),
            (json!(false), false),
            (json!("true"), false),
        ] {
            let post = json!({"id":POST, "channel_id":CHANNEL});
            let mut e = frame("posted", post, json!({"channel_id":CHANNEL}));
            e.data.insert("should_ack".into(), request);
            assert_eq!(
                e.channel_post_change(USER)
                    .unwrap()
                    .unwrap()
                    .notification
                    .unwrap()
                    .should_ack,
                wanted.then_some(true)
            );
        }
    }

    #[test]
    fn only_a_valid_author_on_a_created_post_is_forwarded_without_changing_the_address() {
        for (author, expected) in [
            (json!(USER), Some(USER)),
            (json!("bad"), None),
            (json!(42), None),
            (Value::Null, None),
        ] {
            for name in ["posted", "post_edited", "post_deleted"] {
                let post = json!({"id":POST,"channel_id":CHANNEL,"root_id":ROOT,"user_id":author});
                let event = frame(name, post, json!({"channel_id":CHANNEL}));
                let forwarded =
                    serde_json::to_value(event.channel_post_change(USER).unwrap().unwrap())
                        .unwrap();
                assert_eq!(forwarded["postId"], POST);
                assert_eq!(forwarded["channelId"], CHANNEL);
                assert_eq!(forwarded["rootId"], ROOT);
                assert_eq!(
                    forwarded.get("authorId").and_then(Value::as_str),
                    if name == "posted" { expected } else { None }
                );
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
                    "audience":{"mentioned":expected,"following":false},
                    "notification":{"image":false,"otherFile":false}})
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
    fn projects_only_confirmed_notification_fields_on_the_signed_created_post() {
        for (kind, display_name) in [
            ("O", "Releases"),
            ("P", "Private room"),
            ("D", "@author"),
            ("G", "author, guest, reader"),
        ] {
            let post = json!({"id":POST,"channel_id":CHANNEL,"root_id":ROOT,
                "message":"fixture body","file_ids":["fixture-id"],
                "props":{"from_webhook":"true","override_username":"Build Bot",
                "unrelated":{"href":"https://invalid.example/private"}}});
            let mut e = frame("posted", post, json!({"channel_id":CHANNEL,"user_id":USER}));
            for (key, value) in [
                ("channel_type", kind),
                ("channel_display_name", display_name),
                ("sender_name", "@author"),
                ("image", "true"),
                ("otherFile", "true"),
            ] {
                e.data.insert(key.into(), json!(value));
            }
            let value = serde_json::to_value(e.channel_post_change(USER).unwrap()).unwrap();
            assert_eq!(
                value,
                json!({"kind":"created","channelId":CHANNEL,"postId":POST,"rootId":ROOT,
                "audience":{"mentioned":false,"following":false},
                "notification":{"channelKind":kind,"channelDisplayName":display_name,
                "senderName":"@author","image":true,"otherFile":true}})
            );
            assert!(e.channel_post_change(ROOT).unwrap().is_none());
        }
    }

    #[test]
    fn invalid_notification_fields_do_not_invalidate_the_address_or_other_fields() {
        for props in [
            json!("unexpected"),
            json!(["true", "Impostor"]),
            json!({"from_webhook": true, "override_username":"Impostor"}),
            json!({"from_webhook":"false","override_username":"Impostor"}),
            json!({"from_webhook":"true","override_username":14}),
            json!({"override_username":"Impostor"}),
        ] {
            let post = json!({"id":POST,"channel_id":CHANNEL,"props":props});
            let mut e = frame("posted", post, json!({"channel_id":CHANNEL}));
            for (key, value) in [
                ("channel_type", json!("unknown")),
                ("channel_display_name", json!(" Valid name ")),
                ("sender_name", json!(17)),
                ("image", json!("true")),
                ("otherFile", json!(false)),
                ("mentions", json!(json!([USER]).to_string())),
            ] {
                e.data.insert(key.into(), value);
            }
            let value = serde_json::to_value(e.channel_post_change(USER).unwrap()).unwrap();
            assert_eq!(
                value,
                json!({"kind":"created","channelId":CHANNEL,"postId":POST,"rootId":null,
                "audience":{"mentioned":true,"following":false},
                "notification":{"channelDisplayName":" Valid name ","image":true}})
            );
        }
    }

    fn assert_display_independent_of_props(props: &str) {
        let post = format!(r#"{{"id":"{POST}","channel_id":"{CHANNEL}",{props}}}"#);
        let mut event = frame("posted", Value::Null, json!({"channel_id":CHANNEL}));
        event.data.insert("post".into(), json!(post));
        event.data.insert("sender_name".into(), json!("Build Bot"));
        event.data.insert("image".into(), json!("true"));
        event
            .data
            .insert("mentions".into(), json!(json!([USER]).to_string()));
        let value = serde_json::to_value(event.channel_post_change(USER).unwrap()).unwrap();
        assert_eq!(value["postId"], POST);
        assert_eq!(
            value["audience"],
            json!({"mentioned":true,"following":false})
        );
        assert_eq!(
            value["notification"],
            json!({"senderName":"Build Bot","image":true,"otherFile":false})
        );
    }

    #[test]
    fn signed_display_fields_do_not_establish_webhook_authority() {
        assert_display_independent_of_props(
            r#""props":{"from_webhook":"true","override_username":"Build Bot"}"#,
        );
    }

    #[test]
    fn duplicate_props_do_not_invalidate_a_signed_post_address() {
        assert_display_independent_of_props(
            r#""props":{"from_webhook":"true","override_username":"Build Bot"},"props":false"#,
        );
    }

    #[test]
    fn ignores_nested_props_outside_the_notification_contract() {
        let nested = format!("{}null{}", "[".repeat(150), "]".repeat(150));
        let serialized = format!(
            r#"{{"id":"{POST}","channel_id":"{CHANNEL}","props":{{"from_webhook":"true","override_username":"Build Bot","ignored":{nested}}}}}"#
        );
        let mut event = frame("posted", Value::Null, json!({"channel_id": CHANNEL}));
        event.data.insert("post".into(), json!(serialized));
        let value = serde_json::to_value(event.channel_post_change(USER).unwrap()).unwrap();
        assert_eq!(value["postId"], POST);
        assert_eq!(
            value["notification"],
            json!({"image":false,"otherFile":false})
        );
    }

    #[test]
    fn an_own_post_without_a_webhook_marker_keeps_its_address_and_own_origin() {
        let post = json!({"id":POST,"channel_id":CHANNEL,"user_id":USER,"props":"unknown"});
        let event = frame("posted", post, json!({"channel_id":CHANNEL}));
        let change = event.channel_post_change(USER).unwrap().unwrap();
        assert_eq!(change.post_id, POST);
        let visit = change.visit.unwrap();
        assert!(visit.own && !visit.from_webhook);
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
