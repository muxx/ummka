use super::*;
use serde_json::{Value, json};

const OWNER: &str = "uuuuuuuuuuuuuuuuuuuuuuuuuu";
const PEER: &str = "pppppppppppppppppppppppppp";
const CHANNEL: &str = "cccccccccccccccccccccccccc";
const ROOT: &str = "rrrrrrrrrrrrrrrrrrrrrrrrrr";

fn event(name: &str, wire: Value, broadcast: Value) -> ServerEvent {
    ServerEvent {
        name: name.into(),
        data: json!({ "draft": wire.as_str().unwrap_or(&wire.to_string()) })
            .as_object()
            .unwrap()
            .clone(),
        broadcast: broadcast.as_object().unwrap().clone(),
    }
}

#[test]
fn projects_only_the_operation_and_address_of_an_own_draft() {
    for (name, change) in [
        ("draft_created", "upserted"),
        ("draft_updated", "upserted"),
        ("draft_deleted", "deleted"),
    ] {
        for root_id in ["", ROOT] {
            let frame = event(
                name,
                json!({
                    "channel_id": CHANNEL, "root_id": root_id, "user_id": OWNER,
                    "message": "previous private text", "update_at": 123,
                    "delete_at": 0, "file_ids": [ROOT],
                }),
                json!({ "channel_id": CHANNEL, "user_id": OWNER }),
            );
            let change_address = frame.own_draft_change(OWNER).unwrap().unwrap();
            let address = json!({
                "channelId": CHANNEL,
                "rootId": (!root_id.is_empty()).then_some(root_id),
                "change": change,
            });
            assert_eq!(serde_json::to_value(change_address).unwrap(), address);
            assert_eq!(frame.own_draft_change(PEER), Ok(None));
        }
    }
}

#[test]
fn damaged_own_addresses_stop_the_stream_and_foreign_payloads_stay_private() {
    let correct_address = json!({ "user_id": OWNER, "channel_id": CHANNEL });
    let correct_draft = json!({ "user_id": OWNER, "channel_id": CHANNEL, "root_id": ROOT });
    let malformed = Err(EventConnectionError::Protocol(StreamError::InvalidFrame));
    for (draft, broadcast) in [
        (json!([OWNER, CHANNEL, ROOT]), correct_address.clone()),
        (json!("not JSON"), correct_address.clone()),
        (
            json!({ "user_id": PEER, "channel_id": CHANNEL, "root_id": ROOT }),
            correct_address.clone(),
        ),
        (
            json!({ "user_id": OWNER, "channel_id": PEER, "root_id": ROOT }),
            correct_address.clone(),
        ),
        (
            json!({ "user_id": OWNER, "channel_id": CHANNEL, "root_id": "bad" }),
            correct_address.clone(),
        ),
        (
            json!({ "user_id": OWNER, "channel_id": CHANNEL }),
            correct_address.clone(),
        ),
        (correct_draft.clone(), json!({ "channel_id": CHANNEL })),
        (
            correct_draft.clone(),
            json!({ "user_id": OWNER, "channel_id": "" }),
        ),
    ] {
        assert_eq!(
            event("draft_deleted", draft, broadcast).own_draft_change(OWNER),
            malformed,
        );
    }
    let other = event("draft_created", json!(false), json!({ "user_id": PEER }));
    assert_eq!(other.own_draft_change(OWNER), Ok(None));
    assert_eq!(other.own_draft_change(PEER), malformed);
    let unrelated = event("posted", json!(false), json!({}));
    assert_eq!(unrelated.own_draft_change(OWNER), Ok(None));
}
