use super::connection::{EventWriter, FIRST_ACTION_SEQUENCE};
use super::{
    Continuity, EventConnectionError, EventCursor, EventSettings, IncomingFrame, ServerEvent,
};
use crate::rest::RestConnection;
use futures_util::Sink;
use reqwest_websocket::Message;
use std::future::{Future, poll_fn};
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};
use tokio::sync::{Mutex as AsyncMutex, mpsc, oneshot};
use tokio_util::sync::CancellationToken;

#[derive(serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum NotificationStatus {
    Success,
    NotSent,
    Error,
}

#[derive(serde::Serialize)]
pub(crate) struct NotificationReceipt {
    pub post_id: String,
    pub status: NotificationStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    pub user_agent: &'static str,
}

pub(crate) type ReceiptWriter = mpsc::Sender<(NotificationReceipt, oneshot::Sender<()>)>;

struct TypingRequest {
    channel_id: String,
    root_id: Option<String>,
    generation: CancellationToken,
    sent: oneshot::Sender<()>,
}

/// Only a writer currently waiting for input offers a slot. A closing socket
/// drops its pending offer and any unfinished acknowledgement.
#[derive(Clone, Default)]
pub(crate) struct TypingSlot(Arc<Mutex<TypingWriter>>);

#[derive(Default)]
struct TypingWriter {
    waiting: Option<oneshot::Sender<TypingRequest>>,
    in_flight: Option<CancellationToken>,
}

impl TypingSlot {
    pub(crate) fn offer(
        &self,
        channel_id: String,
        root_id: Option<String>,
        generation: CancellationToken,
    ) -> Option<oneshot::Receiver<()>> {
        let write = self.0.lock().unwrap().waiting.take()?;
        let (sent, completed) = oneshot::channel();
        write
            .send(TypingRequest {
                channel_id,
                root_id,
                generation,
                sent,
            })
            .ok()?;
        Some(completed)
    }

    fn poll_read<T>(
        &self,
        next: Pin<&mut impl Future<Output = Result<Option<T>, EventConnectionError>>>,
        cx: &mut Context<'_>,
    ) -> Poll<Result<Option<T>, EventConnectionError>> {
        // A control Ping can flush a pending write from the shared socket's
        // read path. Retire before polling it again after projection revokes it.
        if self
            .0
            .lock()
            .unwrap()
            .in_flight
            .as_ref()
            .is_some_and(CancellationToken::is_cancelled)
        {
            return Poll::Ready(Ok(None));
        }
        next.poll(cx)
    }

    async fn write<S: Sink<Message> + Unpin>(
        &self,
        mut writer: EventWriter<S>,
        probe_resume: bool,
        mut receipts: mpsc::Receiver<(NotificationReceipt, oneshot::Sender<()>)>,
    ) -> Result<(), EventConnectionError> {
        if probe_resume {
            writer.send_ping().await?;
        }
        loop {
            let (offer, mut receive) = oneshot::channel();
            self.0.lock().unwrap().waiting = Some(offer);
            let request = loop {
                tokio::select! {
                    request = &mut receive => break request.map_err(|_| EventConnectionError::ConsumerUnavailable)?,
                    Some((receipt, sent)) = receipts.recv() => {
                        writer.send_notification_receipt(&receipt).await?;
                        let _ = sent.send(());
                    }
                }
            };
            if request.generation.is_cancelled() {
                continue;
            }
            self.0.lock().unwrap().in_flight = Some(request.generation.clone());
            let result = tokio::select! {
                biased;
                () = request.generation.cancelled() => None,
                sent = writer.send_typing(&request.channel_id, request.root_id.as_deref()) => Some(sent),
            };
            self.0.lock().unwrap().in_flight = None;
            let Some(result) = result else {
                return Ok(());
            };
            result?;
            let _ = request.sent.send(());
        }
    }
}

pub(crate) trait EventConsumer {
    type Item;
    const LIMIT: usize;
    const PROBE_RESUME: bool = false;
    fn receipt_writer(&self, _sender: Option<ReceiptWriter>) {}
    fn connection_id(&self, _id: Option<&str>) {}
    fn socket(&self, _writer: Option<&TypingSlot>) {}
    fn fresh_queue(&self) -> Result<(), EventConnectionError> {
        Ok(())
    }
    fn suspend_typing(&self) -> Result<(), EventConnectionError> {
        Ok(())
    }
    // Projection runs as frames are decoded. Only apply acknowledges their order.
    fn project(
        &self,
        event: ServerEvent,
        continuity: Continuity,
        cursor: &EventCursor,
    ) -> Result<Option<Self::Item>, EventConnectionError>;
    async fn apply(&self, items: Vec<Self::Item>) -> Result<(), EventConnectionError>;
}

pub(super) struct Each<A>(AsyncMutex<A>);

impl<A> Each<A> {
    pub(super) fn new(apply: A) -> Self {
        Self(AsyncMutex::new(apply))
    }
}

impl<A: AsyncFnMut(ServerEvent, Continuity) -> Result<(), EventConnectionError>> EventConsumer
    for Each<A>
{
    type Item = (ServerEvent, Continuity);
    const LIMIT: usize = 1;
    fn project(
        &self,
        event: ServerEvent,
        continuity: Continuity,
        _: &EventCursor,
    ) -> Result<Option<Self::Item>, EventConnectionError> {
        Ok(Some((event, continuity)))
    }
    async fn apply(&self, items: Vec<Self::Item>) -> Result<(), EventConnectionError> {
        let mut apply = self.0.lock().await;
        for (event, continuity) in items {
            apply(event, continuity).await?;
        }
        Ok(())
    }
}

struct ActiveConsumer<'a, C: EventConsumer> {
    consumer: &'a C,
    has_identity: bool,
    has_socket: bool,
}

impl<C: EventConsumer> ActiveConsumer<'_, C> {
    fn observe_frame(
        &mut self,
        frame: &IncomingFrame,
        probe_resume: bool,
        writer: &TypingSlot,
    ) -> Result<(), EventConnectionError> {
        if matches!(
            frame,
            IncomingFrame::Event {
                continuity: Continuity::FirstConnection | Continuity::ReplacedConnection,
                ..
            }
        ) {
            self.consumer.fresh_queue()?;
        }
        // The signed pong for a resumed queue follows its replay. An event
        // earlier in that replay cannot authorize typing while a policy or
        // audience change can still be queued. A new hello refreshes policy.
        let writer_ready = match frame {
            IncomingFrame::Event { continuity, .. } => {
                !probe_resume || *continuity != Continuity::Continuing
            }
            reply => probe_resume && reply.confirms_ping(FIRST_ACTION_SEQUENCE),
        };
        if !self.has_socket && writer_ready {
            self.has_socket = true;
            self.consumer.socket(Some(writer));
        }
        Ok(())
    }
}

impl<C: EventConsumer> Drop for ActiveConsumer<'_, C> {
    fn drop(&mut self) {
        self.consumer.receipt_writer(None);
        if self.has_identity {
            self.consumer.connection_id(None);
        }
        if self.has_socket {
            self.consumer.socket(None);
        }
    }
}

#[derive(Default)]
pub(super) struct Attempt {
    pub(super) opened: bool,
    pub(super) consumer_failed: bool,
}

/// One in-memory sequence for a signed login. Reuse this value to resume after losing the socket.
pub struct AccountEvents<'a> {
    pub(super) account: &'a RestConnection,
    pub(super) applied: Option<EventCursor>,
}

impl<'a> AccountEvents<'a> {
    pub(crate) fn new(account: &'a RestConnection) -> Self {
        Self {
            account,
            applied: None,
        }
    }

    /// Consume one connection, advancing the position after each successful application.
    /// On a replaced queue the handler must also complete its REST reconciliation.
    pub async fn consume(
        &mut self,
        settings: EventSettings<'_>,
        apply: impl AsyncFnMut(ServerEvent, Continuity) -> Result<(), EventConnectionError>,
    ) -> Result<(), EventConnectionError> {
        consume_groups(
            self.account,
            &mut self.applied,
            settings,
            &mut Attempt::default(),
            &Each::new(apply),
        )
        .await
    }
}

pub(super) async fn consume_groups<C: EventConsumer>(
    account: &RestConnection,
    applied: &mut Option<EventCursor>,
    settings: EventSettings<'_>,
    attempt: &mut Attempt,
    consumer: &C,
) -> Result<(), EventConnectionError> {
    let start = applied.clone();
    let probe_resume = C::PROBE_RESUME && start.is_some();
    let mut position = start.clone();
    account
        .with_event_reader(settings, start.as_ref(), |mut reader| async move {
            attempt.opened = true;
            let writer = reader.take_writer();
            let typing = TypingSlot::default();
            let (decoded, mut waiting) = mpsc::channel(C::LIMIT);
            let (receipts, outgoing) = mpsc::channel(C::LIMIT);
            let writer_slot = &typing;
            let read = async move {
                let mut active = ActiveConsumer {
                    consumer,
                    has_identity: false,
                    has_socket: false,
                };
                if settings.posted_ack {
                    consumer.receipt_writer(Some(receipts));
                }
                let mut suspended = false;
                loop {
                    let slot = match decoded.try_reserve() {
                        Ok(slot) => slot,
                        Err(mpsc::error::TrySendError::Closed(())) => break,
                        Err(mpsc::error::TrySendError::Full(())) => {
                            if active.has_socket && !suspended {
                                consumer.suspend_typing()?;
                                suspended = true;
                            }
                            let Ok(slot) = decoded.reserve().await else {
                                break;
                            };
                            slot
                        }
                    };
                    let frame = {
                        let mut next = std::pin::pin!(reader.next_frame(position.as_ref()));
                        poll_fn(|cx| {
                            let frame = writer_slot.poll_read(next.as_mut(), cx);
                            if suspended
                                && frame.is_pending()
                                && tokio::task::coop::has_budget_remaining()
                            {
                                // All available frames have been projected. A new
                                // typing permit requires a fresh signed count.
                                consumer.socket(Some(writer_slot));
                                suspended = false;
                            }
                            frame
                        })
                        .await?
                    };
                    let Some(frame) = frame else {
                        break;
                    };
                    active.observe_frame(&frame, probe_resume, writer_slot)?;
                    if let IncomingFrame::Event {
                        event,
                        continuity,
                        after,
                    } = frame
                    {
                        let hello = event.name == "hello";
                        if hello || !active.has_identity {
                            consumer.connection_id(Some(after.connection_id()));
                            active.has_identity = true;
                        }
                        let item = consumer.project(event, continuity, &after)?;
                        position = Some(after.clone());
                        slot.send((item, after, hello));
                    }
                }
                Ok::<_, EventConnectionError>(())
            };
            let acknowledge = async {
                while let Some((item, mut through, mut hello)) = waiting.recv().await {
                    let mut batch: Vec<_> = item.into_iter().collect();
                    for _ in 1..C::LIMIT {
                        if hello {
                            break;
                        }
                        let Ok((item, after, is_hello)) = waiting.try_recv() else {
                            break;
                        };
                        batch.extend(item);
                        through = after;
                        hello = is_hello;
                    }
                    if !batch.is_empty()
                        && let Err(error) = consumer.apply(batch).await
                    {
                        attempt.consumer_failed = true;
                        return Err(error);
                    }
                    *applied = Some(through);
                }
                Ok(())
            };
            let events = async {
                // Decoding may announce invalidations while the previous receipt is held.
                // Only acknowledgement advances the cursor advertised on reconnect.
                let (read, ()) = tokio::try_join!(async { Ok(read.await) }, acknowledge)?;
                read
            };
            consume_with_typing(events, typing.write(writer, probe_resume, outgoing)).await
        })
        .await
}

async fn consume_with_typing(
    events: impl Future<Output = Result<(), EventConnectionError>>,
    write: impl Future<Output = Result<(), EventConnectionError>>,
) -> Result<(), EventConnectionError> {
    tokio::select! {
        biased;
        result = events => result,
        // The socket may have buffered the frame before failing or losing its
        // permit. Drop both halves and resume from the last applied event.
        result = write => result,
    }
}

#[cfg(test)]
pub(crate) mod tests;
