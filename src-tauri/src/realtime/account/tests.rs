use super::*;
use futures_util::{Sink, Stream, StreamExt};
use std::{
    pin::Pin,
    sync::atomic::{AtomicBool, Ordering},
    task::{Context, Poll},
    time::Duration,
};

#[tokio::test]
async fn requested_notifications_share_the_sequence_with_the_existing_writer() {
    let (wire, mut observed) = mpsc::channel(4);
    let sink = Box::pin(futures_util::sink::unfold(
        wire,
        |wire, message| async move {
            wire.send(message).await.unwrap();
            Ok::<_, EventConnectionError>(wire)
        },
    ));
    let (requests, outgoing) = mpsc::channel(2);
    let slot = TypingSlot::default();
    let writer =
        tokio::spawn(async move { slot.write(EventWriter::new(sink), true, outgoing).await });
    let next = async |observed: &mut mpsc::Receiver<Message>| {
        let Some(Message::Text(raw)) = observed.recv().await else {
            panic!("expected text action")
        };
        serde_json::from_str::<serde_json::Value>(&raw).unwrap()
    };
    assert_eq!(
        next(&mut observed).await,
        serde_json::json!({"seq":1,"action":"ping"})
    );
    for (seq, status, reason, label) in [
        (2, NotificationStatus::Success, None, "success"),
        (
            3,
            NotificationStatus::NotSent,
            Some("too_many_posts".to_owned()),
            "not_sent",
        ),
    ] {
        let (sent, confirmed) = oneshot::channel();
        requests
            .send((
                NotificationReceipt {
                    post_id: "p".repeat(26),
                    status,
                    reason: reason.clone(),
                    user_agent: "Ummka (macOS)",
                },
                sent,
            ))
            .await
            .unwrap();
        confirmed.await.unwrap();
        let mut data = serde_json::json!({"status":label,"post_id":"p".repeat(26),"user_agent":"Ummka (macOS)"});
        if let Some(reason) = reason {
            data["reason"] = reason.into();
        }
        assert_eq!(
            next(&mut observed).await,
            serde_json::json!({"seq":seq,"action":"posted_notify_ack","data":data})
        );
    }
    writer.abort();
    assert!(writer.await.unwrap_err().is_cancelled());
}

struct GatedSocket {
    started: Option<oneshot::Sender<()>>,
    release: oneshot::Receiver<()>,
    sent: Arc<AtomicBool>,
    dropped: Arc<AtomicBool>,
    expected_action: &'static str,
    fail_write: bool,
    read_can_flush: Arc<AtomicBool>,
}

impl Drop for GatedSocket {
    fn drop(&mut self) {
        self.dropped.store(true, Ordering::SeqCst);
    }
}

impl Stream for GatedSocket {
    type Item = ();

    fn poll_next(self: Pin<&mut Self>, _cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        if self.started.is_none() && self.read_can_flush.load(Ordering::SeqCst) {
            // Tungstenite flushes its existing outgoing buffer with the Pong
            // after receiving a control Ping, even when only the reader runs.
            self.sent.store(true, Ordering::SeqCst);
        }
        Poll::Pending
    }
}

impl Sink<Message> for GatedSocket {
    type Error = EventConnectionError;

    fn poll_ready(self: Pin<&mut Self>, _cx: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
        Poll::Ready(Ok(()))
    }

    fn start_send(mut self: Pin<&mut Self>, item: Message) -> Result<(), Self::Error> {
        let Message::Text(json) = item else {
            panic!("expected a typing action")
        };
        let sent: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(sent["action"], self.expected_action);
        if self.expected_action == "user_typing" {
            assert_eq!(sent["data"]["channel_id"], "c".repeat(26));
        }
        self.started.take().unwrap().send(()).unwrap();
        Ok(())
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
        if Pin::new(&mut self.release).poll(cx).is_pending() {
            return Poll::Pending;
        }
        if self.fail_write {
            return Poll::Ready(Err(EventConnectionError::Network));
        }
        self.sent.store(true, Ordering::SeqCst);
        Poll::Ready(Ok(()))
    }

    fn poll_close(self: Pin<&mut Self>, _cx: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
        panic!("the retired socket must not flush its buffered frame on close");
    }
}

#[tokio::test]
async fn revoking_a_blocked_typing_write_retires_both_socket_halves_without_flushing() {
    let typing = TypingSlot::default();
    let permit = CancellationToken::new();
    check_blocked_typing(
        &typing,
        || typing.offer("c".repeat(26), None, permit.clone()).unwrap(),
        || permit.cancel(),
        false,
    )
    .await;
}

#[tokio::test]
async fn an_already_revoked_request_never_enters_the_sink_or_retires_the_socket() {
    let (release, gate) = oneshot::channel();
    let (started, parked) = oneshot::channel();
    let sent = Arc::new(AtomicBool::new(false));
    let dropped = Arc::new(AtomicBool::new(false));
    let (writer, mut reader) = GatedSocket {
        started: Some(started),
        release: gate,
        sent: sent.clone(),
        dropped: dropped.clone(),
        expected_action: "user_typing",
        fail_write: false,
        read_can_flush: Arc::default(),
    }
    .split();
    let typing = TypingSlot::default();
    let consume = consume_with_typing(
        async move {
            reader.next().await;
            Ok(())
        },
        typing.write(EventWriter::new(writer), false, mpsc::channel(1).1),
    );
    let exercise = async {
        let cancelled = CancellationToken::new();
        cancelled.cancel();
        let ignored = typing.offer("c".repeat(26), None, cancelled).unwrap();
        assert!(ignored.await.is_err());
        let completed = typing
            .offer("c".repeat(26), None, CancellationToken::new())
            .unwrap();
        parked.await.unwrap();
        release.send(()).unwrap();
        completed.await.unwrap();
        assert!(!dropped.load(Ordering::SeqCst));
    };
    tokio::time::timeout(Duration::from_secs(2), async {
        tokio::select! {
            biased;
            result = consume => panic!("a usable socket ended: {result:?}"),
            () = exercise => {},
        }
    })
    .await
    .unwrap();
    assert!(sent.load(Ordering::SeqCst));
    assert!(dropped.load(Ordering::SeqCst));
}

pub(crate) async fn check_blocked_typing(
    typing: &TypingSlot,
    offer: impl FnOnce() -> oneshot::Receiver<()>,
    project: impl FnOnce(),
    expected: bool,
) {
    let (release, gate) = oneshot::channel();
    let (started, parked) = oneshot::channel();
    let sent = Arc::new(AtomicBool::new(false));
    let dropped = Arc::new(AtomicBool::new(false));
    let read_can_flush = Arc::new(AtomicBool::new(false));
    let (writer, mut reader) = GatedSocket {
        started: Some(started),
        release: gate,
        sent: sent.clone(),
        dropped: dropped.clone(),
        expected_action: "user_typing",
        fail_write: false,
        read_can_flush: read_can_flush.clone(),
    }
    .split();
    let finish = CancellationToken::new();
    let completed = finish.clone();
    let consume = consume_with_typing(
        async move {
            let mut next = std::pin::pin!(async { Ok(reader.next().await) });
            tokio::select! {
                biased;
                result = poll_fn(|cx| typing.poll_read(next.as_mut(), cx)) => {
                    assert_eq!(result, Ok(None));
                },
                () = completed.cancelled() => (),
            }
            Ok(())
        },
        typing.write(EventWriter::new(writer), false, mpsc::channel(1).1),
    );
    let exercise = async {
        let pending = offer();
        parked.await.unwrap();
        project();
        read_can_flush.store(true, Ordering::SeqCst);
        release.send(()).unwrap();
        let acknowledged = pending.await.is_ok();
        finish.cancel();
        acknowledged
    };
    let (result, acknowledged) = tokio::time::timeout(Duration::from_secs(2), async {
        tokio::join!(biased; consume, exercise)
    })
    .await
    .unwrap();
    assert_eq!(result, Ok(()));
    assert!(dropped.load(Ordering::SeqCst));
    assert!(
        acknowledged == expected && sent.load(Ordering::SeqCst) == expected,
        "projected membership still acknowledged={acknowledged} sent={}",
        sent.load(Ordering::SeqCst),
    );
}

async fn write_failure_ends_idle_attempt(resume: bool) {
    let (release, gate) = oneshot::channel();
    let (started, mut parked) = oneshot::channel();
    let sent = Arc::new(AtomicBool::new(false));
    let dropped = Arc::new(AtomicBool::new(false));
    let (writer, mut reader) = GatedSocket {
        started: Some(started),
        release: gate,
        sent: sent.clone(),
        dropped: dropped.clone(),
        expected_action: if resume { "ping" } else { "user_typing" },
        fail_write: true,
        read_can_flush: Arc::default(),
    }
    .split();
    let typing = TypingSlot::default();
    let mut attempt = std::pin::pin!(consume_with_typing(
        async move {
            reader.next().await;
            Ok(())
        },
        typing.write(EventWriter::new(writer), resume, mpsc::channel(1).1),
    ));
    assert!(futures_util::poll!(&mut attempt).is_pending());
    let ack = (!resume).then(|| {
        typing
            .offer("c".repeat(26), None, CancellationToken::new())
            .unwrap()
    });
    assert!(futures_util::poll!(&mut attempt).is_pending());
    parked
        .try_recv()
        .expect("the write reached the socket sink");
    assert!(release.send(()).is_ok());
    assert_eq!(
        futures_util::poll!(&mut attempt),
        Poll::Ready(Err(EventConnectionError::Network)),
        "no server read should be needed to reconnect a failed writer"
    );
    if let Some(ack) = ack {
        assert!(ack.await.is_err());
    }
    assert!(!sent.load(Ordering::SeqCst));
    assert!(dropped.load(Ordering::SeqCst));
}

#[tokio::test]
async fn sends_typing_write_io_failure_to_the_reconnect_loop() {
    write_failure_ends_idle_attempt(false).await;
}

#[tokio::test]
async fn sends_resume_ping_io_failure_to_the_reconnect_loop() {
    write_failure_ends_idle_attempt(true).await;
}

#[test]
fn a_fresh_queue_is_reported_before_its_first_writer_and_resume_does_not_repeat_it() {
    use crate::realtime::read_frame;
    use serde_json::json;
    use std::cell::RefCell;

    #[derive(Default)]
    struct Observed(RefCell<Vec<&'static str>>);
    impl EventConsumer for Observed {
        type Item = ();
        const LIMIT: usize = 1;
        fn socket(&self, writer: Option<&TypingSlot>) {
            if writer.is_some() {
                self.0.borrow_mut().push("writer");
            }
        }
        fn fresh_queue(&self) -> Result<(), EventConnectionError> {
            self.0.borrow_mut().push("queue");
            Ok(())
        }
        fn project(
            &self,
            _: ServerEvent,
            _: Continuity,
            _: &EventCursor,
        ) -> Result<Option<Self::Item>, EventConnectionError> {
            Ok(None)
        }
        async fn apply(&self, _: Vec<Self::Item>) -> Result<(), EventConnectionError> {
            Ok(())
        }
    }

    let hello = |letter: &str| {
        serde_json::to_vec(&json!({
            "event": "hello", "seq": 0, "broadcast": {},
            "data": { "connection_id": letter.repeat(26) },
        }))
        .unwrap()
    };
    let first = read_frame(&hello("a"), None).unwrap();
    let IncomingFrame::Event { after, .. } = &first else {
        panic!("the first hello did not establish a cursor");
    };
    let replacement = read_frame(&hello("b"), Some(after)).unwrap();
    let replay = read_frame(
        &serde_json::to_vec(&json!({
            "event": "posted", "seq": 1, "broadcast": {}, "data": {},
        }))
        .unwrap(),
        Some(after),
    )
    .unwrap();
    let IncomingFrame::Event { after, .. } = &replay else {
        panic!("the first replay frame did not advance the cursor");
    };
    let replay_policy = read_frame(
        &serde_json::to_vec(&json!({
            "event": "config_changed", "seq": 2, "broadcast": {}, "data": {},
        }))
        .unwrap(),
        Some(after),
    )
    .unwrap();
    let wrong_pong = read_frame(
        &serde_json::to_vec(&json!({
            "status": "OK", "seq_reply": FIRST_ACTION_SEQUENCE + 1,
            "data": { "text": "pong" },
        }))
        .unwrap(),
        Some(after),
    )
    .unwrap();
    let pong = read_frame(
        &serde_json::to_vec(&json!({
            "status": "OK", "seq_reply": FIRST_ACTION_SEQUENCE,
            "data": { "text": "pong" },
        }))
        .unwrap(),
        Some(after),
    )
    .unwrap();
    for (frames, resume, expected) in [
        (
            vec![(&first, &["queue", "writer"][..])],
            false,
            "first queue",
        ),
        (
            vec![(&replacement, &["queue", "writer"][..])],
            true,
            "new queue",
        ),
        (vec![(&pong, &["writer"][..])], true, "quiet resume"),
        (vec![(&pong, &[][..])], false, "reply with no resume"),
        (
            vec![
                (&replay, &[][..]),
                (&wrong_pong, &[][..]),
                (&replay_policy, &[][..]),
                (&pong, &["writer"][..]),
            ],
            true,
            "resume with replay",
        ),
    ] {
        let observed = Observed::default();
        let mut active = ActiveConsumer {
            consumer: &observed,
            has_identity: false,
            has_socket: false,
        };
        let writer = TypingSlot::default();
        for (frame, transitions) in frames {
            active.observe_frame(frame, resume, &writer).unwrap();
            assert_eq!(&*observed.0.borrow(), transitions, "{expected}");
        }
    }
}
