use super::*;
use crate::{
    realtime::{EventConsumer, ServerEvent, check_blocked_typing},
    rest::RestConnection,
    sessions::fixture,
};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};

async fn fixture() -> (WindowSink, TypingSlot, Arc<Mutex<Vec<Value>>>) {
    let user = "u".repeat(26);
    let url = "https://example.test";
    let sessions = fixture::using(Arc::new(fixture::TestVault::default()));
    sessions
        .activate(url, &user, "fixture-token")
        .await
        .unwrap();
    let http = RestConnection::new(url)
        .unwrap()
        .for_account(&sessions, &user)
        .await
        .unwrap();
    let account = http.account().unwrap().clone();
    let owner = Arc::new(Session::new(http));
    let (switch, receiver) = EventActivity::new(true);
    let observer = String::from("fixture-observer");
    *owner.events.lock().unwrap() = WindowEvents {
        allowed: true,
        listener: Some(Listener {
            id: observer.clone(),
            foreground: true,
            generation: 1,
            switch,
            receiver: Some(receiver),
            pending: None,
            connection_id: None,
            output: None,
        }),
        ..WindowEvents::default()
    };
    let packets = Arc::new(Mutex::new(Vec::new()));
    let records = packets.clone();
    let events = Channel::new(move |response| {
        records
            .lock()
            .unwrap()
            .push(response.deserialize().unwrap());
        Ok(())
    });
    let sink = WindowSink {
        account,
        sessions,
        owner,
        observer,
        events,
        active_members: Mutex::default(),
    };
    let typing = TypingSlot::default();
    sink.socket(Some(&typing));
    (sink, typing, packets)
}

fn frame(event: &str, data: Value, broadcast: Value) -> ServerEvent {
    ServerEvent {
        name: event.into(),
        data: data.as_object().unwrap().clone(),
        broadcast: broadcast.as_object().unwrap().clone(),
    }
}

#[tokio::test]
async fn projection_revokes_only_the_pending_write_for_its_audience() {
    for (event, affected) in [
        ("user_added", true),
        ("user_added", false),
        ("leave_team", true),
        ("leave_team", false),
    ] {
        let (sink, typing, packets) = fixture().await;
        let team = "t".repeat(26);
        let change = match event {
            "user_added" => frame(
                event,
                json!({"user_id":"p".repeat(26), "team_id":team}),
                json!({"channel_id":if affected { "c" } else { "d" }.repeat(26)}),
            ),
            _ => {
                let departing = if affected {
                    team.clone()
                } else {
                    "x".repeat(26)
                };
                frame(
                    event,
                    json!({"user_id":"p".repeat(26), "team_id":departing}),
                    json!({"team_id":departing}),
                )
            }
        };
        let socket = packets.lock().unwrap()[0]["socket"]
            .as_str()
            .unwrap()
            .to_owned();
        check_blocked_typing(
            &typing,
            || {
                sink.owner
                    .events
                    .lock()
                    .unwrap()
                    .typing_output(&socket)
                    .unwrap()
                    .offer(0, "c".repeat(26), Some(team), None)
                    .unwrap()
            },
            || {
                assert!(
                    sink.project(change, Continuity::FirstConnection)
                        .unwrap()
                        .is_none()
                );
                let packets = packets.lock().unwrap();
                assert_eq!(packets[1]["kind"], "audience");
                assert_eq!(packets[1]["socket"], socket);
                assert_eq!(packets[1]["revision"], 1);
            },
            !affected,
        )
        .await;
    }
}

#[tokio::test]
async fn configuration_invalidates_a_blocked_typing_write_before_history_advances() {
    let (sink, typing, packets) = fixture().await;
    let socket = packets.lock().unwrap()[0]["socket"]
        .as_str()
        .unwrap()
        .to_owned();
    let before_change = sink.owner.events.lock().unwrap().policy_generation();
    for (data, address) in [
        (json!({"config":"false"}), json!({})),
        (
            json!({"config":{"EnableUserTypingMessages":"false"}}),
            json!({"team_id":"t".repeat(26)}),
        ),
    ] {
        assert!(
            sink.project(
                frame("config_changed", data, address),
                Continuity::Continuing
            )
            .unwrap()
            .is_none()
        );
    }
    assert_eq!(
        sink.owner.events.lock().unwrap().policy_generation(),
        before_change
    );
    check_blocked_typing(
        &typing,
        || {
            sink.owner
                .events
                .lock()
                .unwrap()
                .typing_output(&socket)
                .unwrap()
                .offer(0, "c".repeat(26), None, None)
                .unwrap()
        },
        || {
            assert!(
                sink.project(
                    frame(
                        "config_changed",
                        json!({"config":{"EnableUserTypingMessages":"false"}}),
                        json!({"team_id":"","channel_id":"","user_id":""}),
                    ),
                    Continuity::Continuing,
                )
                .unwrap()
                .is_none()
            );
        },
        false,
    )
    .await;
    {
        let observed = packets.lock().unwrap();
        assert_eq!(observed.len(), 2);
        assert_eq!(
            observed[1]["change"],
            json!({"kind":"policyChanged","freshQueue":false})
        );
        assert_eq!(observed[1]["policyGeneration"], before_change + 1);
    }
    sink.socket(None);
    let replacement = TypingSlot::default();
    sink.socket(Some(&replacement));
    let new_socket = {
        let packets = packets.lock().unwrap();
        let latest = packets.last().unwrap();
        assert_eq!(latest["policyGeneration"], before_change + 1);
        latest["socket"].as_str().unwrap().to_owned()
    };
    {
        let mut state = sink.owner.events.lock().unwrap();
        assert!(!state.confirm_policy(before_change, &EventRoute::SameInstallation));
        assert!(state.typing_output(&new_socket).is_none());
        let fresh = state.policy_generation();
        assert!(state.confirm_policy(fresh, &EventRoute::SameInstallation));
        assert!(state.typing_output(&socket).is_none());
    }
    check_blocked_typing(
        &replacement,
        || {
            sink.owner
                .events
                .lock()
                .unwrap()
                .typing_output(&new_socket)
                .unwrap()
                .offer(0, "c".repeat(26), None, Some("r".repeat(26)))
                .unwrap()
        },
        || {},
        true,
    )
    .await;
}

#[tokio::test]
async fn a_lost_queue_revokes_policy_before_the_replacement_socket_can_type() {
    let (sink, _, packets) = fixture().await;
    let generation = sink.owner.events.lock().unwrap().policy_generation();
    sink.socket(None);
    sink.fresh_queue().unwrap();
    let replacement = TypingSlot::default();
    sink.socket(Some(&replacement));
    let socket = {
        let packets = packets.lock().unwrap();
        assert_eq!(packets[packets.len() - 2]["change"]["freshQueue"], true);
        let packet = packets.last().unwrap();
        assert_eq!(packet["policyGeneration"], generation + 1);
        packet["socket"].as_str().unwrap().to_owned()
    };
    {
        let mut state = sink.owner.events.lock().unwrap();
        assert!(state.typing_output(&socket).is_none());
        assert!(!state.confirm_policy(generation, &EventRoute::SameInstallation));
        assert!(state.typing_output(&socket).is_none());
        assert!(state.confirm_policy(generation + 1, &EventRoute::SameInstallation));
    }
    check_blocked_typing(
        &replacement,
        || {
            sink.owner
                .events
                .lock()
                .unwrap()
                .typing_output(&socket)
                .unwrap()
                .offer(0, "c".repeat(26), None, Some("r".repeat(26)))
                .unwrap()
        },
        || {},
        true,
    )
    .await;
}

#[tokio::test]
async fn typing_requires_the_projected_revision_on_the_current_socket() {
    let (sink, typing, packets) = fixture().await;
    let old_socket = packets.lock().unwrap()[0]["socket"]
        .as_str()
        .unwrap()
        .to_owned();
    let change = frame(
        "user_added",
        json!({"user_id":"p".repeat(26),"team_id":"t".repeat(26)}),
        json!({"channel_id":"c".repeat(26)}),
    );
    sink.project(change, Continuity::FirstConnection).unwrap();
    check_blocked_typing(
        &typing,
        || {
            let mut state = sink.owner.events.lock().unwrap();
            let output = state.typing_output(&old_socket).unwrap();
            assert!(output.offer(0, "c".repeat(26), None, None).is_none());
            output.offer(1, "c".repeat(26), None, None).unwrap()
        },
        || {},
        true,
    )
    .await;
    let replacement = TypingSlot::default();
    sink.socket(Some(&replacement));
    let new_socket = packets.lock().unwrap().last().unwrap()["socket"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_ne!(old_socket, new_socket);
    check_blocked_typing(
        &replacement,
        || {
            let mut state = sink.owner.events.lock().unwrap();
            assert!(state.typing_output(&old_socket).is_none());
            let output = state.typing_output(&new_socket).unwrap();
            assert!(output.offer(1, "c".repeat(26), None, None).is_none());
            output.offer(0, "c".repeat(26), None, None).unwrap()
        },
        || {},
        true,
    )
    .await;
}

#[tokio::test]
async fn ordinary_team_departure_invalidates_audience_without_reconnecting() {
    let (sink, _, packets) = fixture().await;
    let team = "t".repeat(26);
    let leave = frame(
        "leave_team",
        json!({"user_id":"p".repeat(26), "team_id":team}),
        json!({"team_id":team}),
    );
    assert!(
        sink.project(leave, Continuity::FirstConnection)
            .unwrap()
            .is_none()
    );
    let packets = packets.lock().unwrap();
    assert_eq!(packets.len(), 2, "no audience packet after leave_team");
    assert_eq!(packets[0]["socket"], packets[1]["socket"]);
    assert_eq!(packets[1]["change"]["teamId"], team);
}

#[tokio::test]
async fn bulk_guest_deactivation_invalidates_and_resets_remembered_activity() {
    let (sink, _, packets) = fixture().await;
    let observed_active = || {
        frame(
            "user_updated",
            json!({"user":{"id":"p".repeat(26),"delete_at":0}}),
            json!({"user_id":"","channel_id":"","team_id":""}),
        )
    };
    for event in [
        observed_active(),
        observed_active(),
        frame(
            "guests_deactivated",
            json!({}),
            json!({"user_id":"","channel_id":"","team_id":"","omit_users":null}),
        ),
        observed_active(),
    ] {
        assert!(
            sink.project(event, Continuity::Continuing)
                .unwrap()
                .is_none()
        );
    }
    let packets = packets.lock().unwrap();
    assert_eq!(
        packets.len(),
        4,
        "activity update, bulk event and reactivation"
    );
    for (revision, packet) in packets[1..].iter().enumerate() {
        assert_eq!(packet["socket"], packets[0]["socket"]);
        assert_eq!(packet["revision"], revision + 1);
        assert_eq!(packet["change"], json!({"kind":"activeMembersChanged"}));
    }
}
