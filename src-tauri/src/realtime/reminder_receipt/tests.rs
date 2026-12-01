use super::*;
use crate::realtime::{IncomingFrame, read_frame};
use serde_json::json;

const OWN: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaa";
const PEER: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbb";
const CHANNEL: &str = "cccccccccccccccccccccccccc";
const RECEIPT: &str = "dddddddddddddddddddddddddd";
const ROOT: &str = "rrrrrrrrrrrrrrrrrrrrrrrrrr";
const REPLY: &str = "yyyyyyyyyyyyyyyyyyyyyyyyyy";
const TARGET_TIME: u64 = 1_817_000_123;

fn post(target: &str, root: &str, team: &str) -> Value {
    json!({
        "id": RECEIPT,
        "user_id": OWN,
        "channel_id": CHANNEL,
        "root_id": root,
        "type": "system_ephemeral",
        "message": "Raw server text is not an address",
        "props": {
            "type": "reminder",
            "post_id": target,
            "team_name": team,
            "username": "author.one",
            "target_time": TARGET_TIME,
        }
    })
}

fn decode(kind: &str, post: &Value, broadcast: &Value) -> ServerEvent {
    let IncomingFrame::Event { after, .. } = read_frame(
        &serde_json::to_vec(&json!({
            "event": "hello", "seq": 0,
            "data": {"connection_id": "eeeeeeeeeeeeeeeeeeeeeeeeee"},
            "broadcast": {}
        }))
        .unwrap(),
        None,
    )
    .unwrap() else {
        panic!("expected hello");
    };
    let IncomingFrame::Event { event, .. } = read_frame(
        &serde_json::to_vec(&json!({
            "event": kind,
            "seq": 1,
            "data": {"post": post.to_string()},
            "broadcast": broadcast
        }))
        .unwrap(),
        Some(&after),
    )
    .unwrap() else {
        panic!("expected event");
    };
    event
}

fn own(post: &Value) -> Option<OwnPostReminderReceipt> {
    decode(
        "ephemeral_message",
        post,
        &json!({"user_id": OWN, "channel_id": CHANNEL}),
    )
    .own_post_reminder_receipt(OWN)
}

#[test]
fn projects_the_exact_target_on_both_reply_shapes_and_for_the_root() {
    for (target, root, team) in [
        (ROOT, ROOT, "north-team"),
        (REPLY, REPLY, ""),
        (REPLY, ROOT, ""),
    ] {
        assert_eq!(
            own(&post(target, root, team)),
            Some(OwnPostReminderReceipt {
                receipt_id: RECEIPT.to_owned(),
                channel_id: CHANNEL.to_owned(),
                post_id: target.to_owned(),
                team_name: team.to_owned(),
                username: Some("author.one".to_owned()),
                target_time: TARGET_TIME,
            })
        );
    }
    let mut optional_author = post(ROOT, "", "abc__def");
    optional_author["props"]["username"] = json!("untrusted / display");
    assert_eq!(own(&optional_author).unwrap().username, None);
    optional_author["props"]
        .as_object_mut()
        .unwrap()
        .remove("username");
    assert_eq!(own(&optional_author).unwrap().username, None);
}

#[test]
fn ignores_regular_posts_unrelated_ephemeral_output_and_contradictory_addresses() {
    let signed = json!({"user_id": OWN, "channel_id": CHANNEL});
    let fixture = post(REPLY, ROOT, "");
    assert_eq!(
        decode("posted", &fixture, &signed).own_post_reminder_receipt(OWN),
        None
    );
    assert_eq!(
        decode("ephemeral_message", &fixture, &signed).own_post_reminder_receipt(PEER),
        None
    );
    for broadcast in [
        json!({"user_id": PEER, "channel_id": CHANNEL}),
        json!({"user_id": OWN, "channel_id": ROOT}),
        json!({"user_id": OWN}),
        json!({"channel_id": CHANNEL}),
    ] {
        assert_eq!(
            decode("ephemeral_message", &fixture, &broadcast).own_post_reminder_receipt(OWN),
            None
        );
    }
    let mut wrong = fixture;
    wrong["user_id"] = json!(PEER);
    assert_eq!(own(&wrong), None);
    wrong["user_id"] = json!(OWN);
    wrong["type"] = json!("system_join_channel");
    assert_eq!(own(&wrong), None);
    wrong["type"] = json!("system_ephemeral");
    wrong["props"]["type"] = json!("slash_command");
    assert_eq!(own(&wrong), None);
}

#[test]
fn requires_a_distinct_destination_a_valid_team_and_exact_safe_unix_seconds() {
    for bad in [
        post(RECEIPT, ROOT, ""),
        post("bad", ROOT, ""),
        post(REPLY, ROOT, "admin-team"),
        post(REPLY, ROOT, "a---__b"),
    ] {
        assert_eq!(own(&bad), None);
    }
    let mut invalid = post(REPLY, ROOT, "");
    for timestamp in [
        json!(0),
        json!(-1),
        json!(1.25),
        json!("1817000123"),
        json!(9_007_199_254_740_992_u64),
    ] {
        invalid["props"]["target_time"] = timestamp;
        assert_eq!(own(&invalid), None);
    }
    invalid["props"]["target_time"] = json!(9_007_199_254_740_991_u64);
    assert!(own(&invalid).is_some());
    invalid["props"]
        .as_object_mut()
        .unwrap()
        .remove("team_name");
    assert_eq!(own(&invalid), None);
}
