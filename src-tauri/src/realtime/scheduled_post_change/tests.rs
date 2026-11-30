use super::*;
use serde_json::json;

const OWNER: &str = "uuuuuuuuuuuuuuuuuuuuuuuuuu";
const PEER: &str = "pppppppppppppppppppppppppp";
const CHANNEL: &str = "cccccccccccccccccccccccccc";
const ROOT: &str = "rrrrrrrrrrrrrrrrrrrrrrrrrr";
const POST: &str = "ssssssssssssssssssssssssss";

fn frame(name: &str, wire: Value, broadcast: Value) -> ServerEvent {
    ServerEvent {
        name: name.into(),
        data: json!({ "scheduledPost": wire })
            .as_object()
            .unwrap()
            .clone(),
        broadcast: broadcast.as_object().unwrap().clone(),
    }
}

fn schedule(root_id: &str) -> Value {
    json!({
        "id": POST, "user_id": OWNER, "channel_id": CHANNEL, "root_id": root_id,
        "message": "private scheduled text", "file_ids": [ROOT], "props": { "secret": 1 },
        "scheduled_at": 1934936300000_i64, "error_code": "", "repeat_type": "weekly"
    })
}

#[test]
fn only_delivers_kind_and_address_from_the_three_private_events() {
    for (name, change) in [
        ("scheduled_post_created", "upserted"),
        ("scheduled_post_updated", "upserted"),
        ("scheduled_post_deleted", "deleted"),
    ] {
        for root in ["", ROOT] {
            let event = frame(
                name,
                json!(schedule(root).to_string()),
                json!({ "user_id": OWNER, "channel_id": "", "team_id": "", "omit_connection_id": PEER }),
            );
            let notice = event.own_scheduled_post_change(OWNER).unwrap().unwrap();
            assert_eq!(
                serde_json::to_value(notice).unwrap(),
                json!({
                    "change": change, "scheduledPostId": POST, "channelId": CHANNEL,
                    "rootId": (!root.is_empty()).then_some(root)
                })
            );
            assert_eq!(event.own_scheduled_post_change(PEER), Ok(None));
        }
    }
}

#[test]
fn validates_own_addresses_and_skips_foreign_bodies_before_decoding() {
    let malformed = Err(EventConnectionError::Protocol(StreamError::InvalidFrame));
    let broadcast = json!({ "user_id": OWNER, "channel_id": "" });
    let valid = schedule(ROOT);
    for (field, value) in [
        ("user_id", json!(PEER)),
        ("id", json!("")),
        ("channel_id", json!("invalid")),
        ("root_id", json!(null)),
        ("root_id", json!("invalid")),
    ] {
        let mut body = valid.clone();
        body[field] = value;
        let event = frame(
            "scheduled_post_updated",
            json!(body.to_string()),
            broadcast.clone(),
        );
        assert_eq!(event.own_scheduled_post_change(OWNER), malformed);
    }
    for wire in [valid.clone(), json!("[]"), json!("not JSON")] {
        let event = frame("scheduled_post_deleted", wire, broadcast.clone());
        assert_eq!(event.own_scheduled_post_change(OWNER), malformed);
        assert_eq!(event.own_scheduled_post_change(PEER), Ok(None));
    }
    for address in [
        json!({ "user_id": "", "channel_id": "" }),
        json!({ "user_id": OWNER }),
        json!({ "user_id": OWNER, "channel_id": CHANNEL }),
    ] {
        let event = frame("scheduled_post_created", json!(valid.to_string()), address);
        assert_eq!(event.own_scheduled_post_change(OWNER), malformed);
    }
    let unrelated = frame("draft_updated", json!(false), broadcast);
    assert_eq!(unrelated.own_scheduled_post_change(OWNER), Ok(None));
}
