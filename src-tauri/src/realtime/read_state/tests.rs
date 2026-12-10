use super::*;
use serde_json::{Value, json};
const USER: &str = "uuuuuuuuuuuuuuuuuuuuuuuuuu";
const OTHER: &str = "oooooooooooooooooooooooooo";
const CHANNEL: &str = "cccccccccccccccccccccccccc";
const TEAM: &str = "tttttttttttttttttttttttttt";
const POST: &str = "pppppppppppppppppppppppppp";

fn frame(name: &str, data: Value, team: &str, channel: &str) -> ServerEvent {
    ServerEvent {
        name: name.into(),
        data: data.as_object().unwrap().clone(),
        broadcast: json!({"user_id":USER,"team_id":team,"channel_id":channel})
            .as_object()
            .unwrap()
            .clone(),
    }
}
fn project(event: &ServerEvent) -> Value {
    serde_json::to_value(event.own_read_change(USER).unwrap().unwrap()).unwrap()
}
#[test]
fn projects_the_account_channel_and_thread_scopes_from_both_servers() {
    let event = frame(
        "multiple_channels_viewed",
        json!({"channel_times":{(CHANNEL):100,(OTHER):99}}),
        "",
        "",
    );
    assert_eq!(
        project(&event),
        json!({"scope":"channelViews","channelTimes":{(CHANNEL):100,(OTHER):99}})
    );
    let event = frame(
        "post_unread",
        json!({"post_id":POST,"last_viewed_at":100,"msg_count":17,"msg_count_root":14,"mention_count":2,"mention_count_root":1,"urgent_mention_count":0}),
        "",
        CHANNEL,
    );
    assert_eq!(
        project(&event),
        json!({"scope":"channelUnread","postId":POST,"channelId":CHANNEL,"lastViewedAt":100,"msgCount":17,"msgCountRoot":14,"mentionCount":2,"mentionCountRoot":1,"urgentMentionCount":0})
    );
    let event = frame(
        "thread_read_changed",
        json!({"thread_id":POST,"channel_id":CHANNEL,"timestamp":60,"previous_unread_replies":7,"unread_replies":2,"previous_unread_mentions":3,"unread_mentions":1}),
        TEAM,
        "",
    );
    assert_eq!(
        project(&event),
        json!({"scope":"thread","teamId":TEAM,"channelId":CHANNEL,"threadId":POST,"timestamp":60,"previousUnreadReplies":7,"unreadReplies":2,"previousUnreadMentions":3,"unreadMentions":1})
    );
    let channel = frame("thread_read_changed", json!({"timestamp":61}), "", CHANNEL);
    assert_eq!(
        project(&channel),
        json!({"scope":"channelThreads","channelId":CHANNEL,"timestamp":61})
    );
    for (data, stamp) in [
        (json!({}), Value::Null),
        (json!({"timestamp":62}), json!(62)),
    ] {
        assert_eq!(
            project(&frame("thread_read_changed", data, TEAM, "")),
            json!({"scope":"teamThreads","teamId":TEAM,"timestamp":stamp})
        );
    }
}
#[test]
fn rejects_partial_personal_receipts_without_broadening_the_scope() {
    for event in [
        frame(
            "multiple_channels_viewed",
            json!({"channel_times":{(CHANNEL):1,"x":1}}),
            "",
            "",
        ),
        frame(
            "multiple_channels_viewed",
            json!({"channel_times":{(CHANNEL):-1}}),
            "",
            "",
        ),
        frame(
            "thread_read_changed",
            json!({"timestamp":1_i64<<53}),
            "",
            CHANNEL,
        ),
        frame("thread_read_changed", json!({"timestamp":null}), TEAM, ""),
        frame(
            "thread_read_changed",
            json!({"timestamp":9,"thread_id":POST}),
            TEAM,
            "",
        ),
        frame(
            "thread_read_changed",
            json!({"timestamp":9,"channel_id":CHANNEL}),
            TEAM,
            "",
        ),
        frame(
            "thread_read_changed",
            json!({"timestamp":9,"unread_replies":1}),
            TEAM,
            "",
        ),
        frame("thread_read_changed", json!({"timestamp":9}), TEAM, CHANNEL),
        frame("post_unread", json!({"post_id":POST}), "", CHANNEL),
    ] {
        assert_eq!(event.own_read_change(USER), Err(invalid()));
        assert_eq!(event.own_read_change(OTHER), Ok(None));
    }
    let mut event = frame("thread_read_changed", json!({}), TEAM, "");
    event.broadcast.remove("user_id");
    assert_eq!(event.own_read_change(USER), Err(invalid()));
    event.name = "ignored".into();
    assert_eq!(event.own_read_change(USER), Ok(None));
}

#[test]
fn only_the_recipient_refreshes_followed_threads_after_replies_and_follow_changes() {
    for (name, expected) in [
        (
            "thread_updated",
            FollowedThreadChange::Updated { address: None },
        ),
        (
            "thread_follow_changed",
            FollowedThreadChange::Following {
                thread_id: POST.into(),
                following: false,
            },
        ),
    ] {
        let mut event = frame(name, json!({"thread_id":POST,"state":false}), TEAM, "");
        assert_eq!(event.followed_thread_change(USER), Ok(Some(expected)));
        assert_eq!(event.followed_thread_change(OTHER), Ok(None));
        event.broadcast.remove("user_id");
        assert_eq!(event.followed_thread_change(USER), Ok(None));
    }
}

#[test]
fn signed_thread_update_carries_only_the_matching_root_address() {
    let parse = |value: Value| {
        frame(
            "thread_updated",
            json!({"thread":value.to_string()}),
            TEAM,
            "",
        )
        .followed_thread_change(USER)
    };
    assert_eq!(
        parse(json!({"id":POST,"post":{"id":POST,"channel_id":CHANNEL,"root_id":""}})),
        Ok(Some(FollowedThreadChange::Updated {
            address: Some(ThreadAddress {
                thread_id: POST.into(),
                channel_id: CHANNEL.into()
            })
        }))
    );
    for post in [
        json!({"id":OTHER,"channel_id":CHANNEL}),
        json!({"id":POST,"channel_id":"bad"}),
        json!({"id":POST,"channel_id":CHANNEL,"root_id":OTHER}),
    ] {
        assert_eq!(parse(json!({"id":POST,"post":post})), Err(invalid()));
    }
    assert_eq!(
        parse(json!({"id":POST,"post":null})),
        Ok(Some(FollowedThreadChange::Updated { address: None }))
    );
}
