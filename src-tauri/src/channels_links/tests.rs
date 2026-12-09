use super::*;
use crate::ipc_test::{LOCAL, invoke, sibling};
use serde_json::{Value, json};
use tauri::{Manager, Url, WebviewWindowBuilder, test::mock_builder};

#[test]
fn batch_delivery_before_and_after_the_main_view_emits_only_a_wakeup() {
    use std::sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    };
    use tauri::Listener;
    let app = crate::build(mock_builder(), crate::context()).unwrap();
    let link = Url::parse("https://chat.example.test/prefix/team/channels/town-square").unwrap();
    let custom_link =
        Url::parse("ummka://chat.example.test/prefix/team/channels/town-square").unwrap();
    let activations = std::cell::Cell::new(0);
    let deliver = |urls| {
        super::deliver(app.handle(), urls, None, || {
            activations.set(activations.get() + 1)
        })
    };
    deliver(vec![custom_link.clone()]);
    let window = WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    let main = window.as_ref();
    let head = || {
        invoke(main, "pending_channels_link", LOCAL, json!({}))
            .unwrap()
            .deserialize::<Value>()
            .unwrap()
    };
    let ack = |id: &str| {
        invoke(
            main,
            "acknowledge_channels_link",
            LOCAL,
            json!({ "id": id }),
        )
        .unwrap()
        .deserialize::<bool>()
        .unwrap()
    };
    let href = link.as_str().to_owned();
    assert_eq!(head(), json!({"id":"1","href":href,"waiting":0}));
    let wakeups = Arc::new(AtomicUsize::new(0));
    main.listen("channels-link-available", {
        let wakeups = Arc::clone(&wakeups);
        move |event| {
            assert_eq!(event.payload(), "null");
            wakeups.fetch_add(1, Ordering::SeqCst);
        }
    });
    sibling(main).listen("channels-link-available", |_| {
        panic!("unexpected sibling event")
    });
    deliver(vec![
        Url::parse("https://chat.example.test/oauth?code=private").unwrap(),
    ]);
    assert_eq!(activations.get(), 1);
    assert_eq!(wakeups.load(Ordering::SeqCst), 0);
    deliver(vec![link, custom_link]);
    assert_eq!(wakeups.load(Ordering::SeqCst), 1);
    assert_eq!(head(), json!({"id":"1","href":href,"waiting":2}));
    // Reading the snapshot again after reconnect must not consume the head.
    assert_eq!(head(), json!({"id":"1","href":href,"waiting":2}));
    assert!(ack("1"));
    assert_eq!(head(), json!({"id":"2","href":href,"waiting":1}));
    assert!(ack("2"));
    assert_eq!(head(), json!({"id":"3","href":href,"waiting":0}));
    assert!(ack("3"));
    assert_eq!(head(), Value::Null);
    assert_eq!(wakeups.load(Ordering::SeqCst), 1);
    let link = Url::parse("https://chat.test/team/channels/test").unwrap();
    // A partially accepted batch wakes the view once. A full inbox leaves the window alone.
    deliver(vec![link.clone(); 33]);
    deliver(vec![link]);
    assert_eq!(head()["waiting"], 31);
    assert_eq!(activations.get(), 3);
    assert_eq!(wakeups.load(Ordering::SeqCst), 2);
}

#[test]
fn receives_only_https_destinations_and_bounds_pending_memory() {
    let inbox = ChannelsLinks::default();
    for href in [
        "http://chat.test/team/channels/town-square",
        "https://chat.test",
        "https://user:pass@chat.test/team",
        "https://chat.test/oauth?code=private",
        "https://chat.test/team#fragment",
        "https://chat.test/team/%00",
        "file:///tmp/link",
        "mattermost://chat.test/team",
        "io.github.muxx.ummka.auth://callback?code=private",
        "ummka:chat.test/team",
        "ummka:/chat.test/team",
        "ummka:///chat.test/team",
        "ummka://chat.test",
        "ummka://chat.test/",
        "ummka://user:pass@chat.test/team",
        "ummka://chat.test/team?",
        "ummka://chat.test/team#",
        "ummka://chat.test/team/%00",
        "ummka://chat.test/team\\channels/town-square",
        "ummka://chat.test%5cother.test/team",
    ] {
        assert_eq!(inbox.offer(&Url::parse(href).unwrap(), None), Ok(false));
    }
    let max = format!(
        "https://chat.test/{}",
        "x".repeat(8192 - "https://chat.test/".len())
    );
    assert_eq!(
        inbox.offer(&Url::parse(&(max.clone() + "x")).unwrap(), None),
        Ok(false)
    );
    let url = Url::parse(&max).unwrap();
    for _ in 0..32 {
        assert_eq!(inbox.offer(&url, None), Ok(true));
    }
    assert_eq!(inbox.offer(&url, None), Err(()));
    let state = inbox.0.lock().unwrap();
    assert_eq!(state.links.len(), 32);
    assert_eq!(state.links.front().unwrap().id, "1");
    assert_eq!(state.links.back().unwrap().id, "32");
}

#[test]
fn custom_links_canonicalize_to_https_and_preserve_installation_paths() {
    let inbox = ChannelsLinks::default();
    for (input, expected) in [
        (
            "ummka://Chat.Example.Test:8443/work%20chat/team/pl/c18xpcpusjd88en1g4j7us31ur",
            "https://chat.example.test:8443/work%20chat/team/pl/c18xpcpusjd88en1g4j7us31ur",
        ),
        (
            "ummka://[::1]:443/work/team/channels/town-square",
            "https://[::1]/work/team/channels/town-square",
        ),
        (
            "ummka://chat.example.test/work/./team/channels/town-square",
            "https://chat.example.test/work/team/channels/town-square",
        ),
    ] {
        assert_eq!(inbox.offer(&Url::parse(input).unwrap(), None), Ok(true));
        let state = inbox.0.lock().unwrap();
        assert_eq!(state.links.back().unwrap().href, expected);
    }

    let prefix = "ummka://[::1]:443/team/";
    let max = format!("{prefix}{}", "x".repeat(8192 - prefix.len()));
    assert_eq!(inbox.offer(&Url::parse(&max).unwrap(), None), Ok(true));
    assert_eq!(
        inbox.offer(&Url::parse(&(max + "x")).unwrap(), None),
        Ok(false),
    );
}

#[test]
fn only_local_main_can_inspect_or_acknowledge_the_first_delivery() {
    let app = crate::build(mock_builder(), crate::context()).unwrap();
    let inbox = app.state::<ChannelsLinks>();
    let url = Url::parse("https://[::1]:8443/Login%20Site/team/channels/town-square").unwrap();
    assert_eq!(inbox.offer(&url, None), Ok(true));
    assert_eq!(inbox.offer(&url, None), Ok(true));
    let window = WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    let main = window.as_ref();
    let other = sibling(main);
    for (view, origin) in [(main, "https://other.example.test/"), (&other, LOCAL)] {
        for command in ["pending_channels_link", "acknowledge_channels_link"] {
            assert!(
                invoke(view, command, origin, json!({"id":"1"}))
                    .unwrap_err()
                    .to_string()
                    .contains("not allowed")
            );
        }
    }
    let head = || {
        invoke(main, "pending_channels_link", LOCAL, json!({}))
            .unwrap()
            .deserialize::<Value>()
            .unwrap()
    };
    let ack = |id: &str| {
        invoke(
            main,
            "acknowledge_channels_link",
            LOCAL,
            json!({ "id": id }),
        )
        .unwrap()
        .deserialize::<bool>()
        .unwrap()
    };
    let first = head();
    assert_eq!(first, json!({"id":"1","href":url.as_str(),"waiting":1}));
    assert_eq!(head(), first);
    assert!(!ack("2"));
    assert!(ack(first["id"].as_str().unwrap()));
    assert!(!ack(first["id"].as_str().unwrap()));
    assert_eq!(head(), json!({"id":"2","href":url.as_str(),"waiting":0}));
    assert!(ack("2"));
    assert_eq!(head(), Value::Null);
    assert!(!ack("2"));
}

#[test]
fn notification_clicks_before_the_window_exists_keep_each_recipient_of_the_same_post() {
    let app = crate::build(mock_builder(), crate::context()).unwrap();
    let inbox = app.state::<ChannelsLinks>();
    let north = "https://chat.example.test";
    let south = "https://chat.example.test/south";
    let anna = "a".repeat(26);
    let boris = "b".repeat(26);
    let href = format!("{south}/garden/pl/{}", "p".repeat(26));
    // The team path of one server may also be another installation. Only the recorded
    // recipient can disambiguate a notification when parsing its link.
    let north_href = format!("{north}/south/pl/{}", "p".repeat(26));
    super::open_notification(app.handle(), north, "invalid", &north_href, || {});
    super::open_notification(app.handle(), north, &anna, &north_href, || {});
    super::open_notification(app.handle(), south, &boris, &href, || {});

    let state = inbox.0.lock().unwrap();
    let deliveries = serde_json::to_value(&state.links).unwrap();
    assert_eq!(
        deliveries,
        json!([
            {"id":"1","href":north_href,"recipient":{"serverUrl":north,"userId":anna}},
            {"id":"2","href":href,"recipient":{"serverUrl":south,"userId":boris}}
        ])
    );
}
