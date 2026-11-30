use super::{
    Continuity, EventConnectionError, EventCursor, EventSettings, IncomingFrame, ServerEvent,
};
use crate::rest::RestConnection;
use futures_util::FutureExt;

pub(crate) trait EventConsumer {
    type Item;
    const LIMIT: usize;
    const PROBE_RESUME: bool = false;
    fn connection_id(&self, _id: Option<&str>) {}
    fn socket(&self, _connected: bool) {}
    fn project(
        &self,
        event: ServerEvent,
        continuity: Continuity,
    ) -> Result<Option<Self::Item>, EventConnectionError>;
    async fn apply(&mut self, items: Vec<Self::Item>) -> Result<(), EventConnectionError>;
}

pub(super) struct Each<A>(pub(super) A);

impl<A: AsyncFnMut(ServerEvent, Continuity) -> Result<(), EventConnectionError>> EventConsumer
    for Each<A>
{
    type Item = (ServerEvent, Continuity);
    const LIMIT: usize = 1;
    fn project(
        &self,
        event: ServerEvent,
        continuity: Continuity,
    ) -> Result<Option<Self::Item>, EventConnectionError> {
        Ok(Some((event, continuity)))
    }
    async fn apply(&mut self, items: Vec<Self::Item>) -> Result<(), EventConnectionError> {
        for (event, continuity) in items {
            (self.0)(event, continuity).await?;
        }
        Ok(())
    }
}

struct ActiveConsumer<'a, C: EventConsumer> {
    consumer: &'a mut C,
    has_identity: bool,
    has_socket: bool,
}

impl<C: EventConsumer> Drop for ActiveConsumer<'_, C> {
    fn drop(&mut self) {
        if self.has_identity {
            self.consumer.connection_id(None);
        }
        if self.has_socket {
            self.consumer.socket(false);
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
            &mut Each(apply),
        )
        .await
    }
}

pub(super) async fn consume_groups<C: EventConsumer>(
    account: &RestConnection,
    applied: &mut Option<EventCursor>,
    settings: EventSettings<'_>,
    attempt: &mut Attempt,
    consumer: &mut C,
) -> Result<(), EventConnectionError> {
    let start = applied.clone();
    account
        .with_event_reader(settings, start.as_ref(), |mut reader| async move {
            attempt.opened = true;
            // The quiet end of the retained queue has no new hello. An HTTP 101
            // is also accepted before the installation has validated the login.
            let probe = if C::PROBE_RESUME && start.is_some() {
                Some(reader.send_ping().await?)
            } else {
                None
            };
            let mut active = ActiveConsumer {
                consumer,
                has_identity: false,
                has_socket: false,
            };
            while let Some(mut frame) = reader.next_frame(applied.as_ref()).await? {
                let mut projected = Vec::new();
                let mut through = None;
                let mut read_error = None;
                for index in 1..=C::LIMIT {
                    if !active.has_socket
                        && (matches!(frame, IncomingFrame::Event { .. })
                            || probe.is_some_and(|seq| frame.confirms_ping(seq)))
                    {
                        active.has_socket = true;
                        active.consumer.socket(true);
                    }
                    if let IncomingFrame::Event {
                        event,
                        continuity,
                        after,
                    } = frame
                    {
                        let hello = event.name == "hello";
                        if hello || !active.has_identity {
                            active.consumer.connection_id(Some(after.connection_id()));
                            active.has_identity = true;
                        }
                        match active.consumer.project(event, continuity) {
                            Ok(Some(item)) => projected.push(item),
                            Ok(None) => {}
                            Err(error) => {
                                read_error = Some(error);
                                break;
                            }
                        }
                        through = Some(after);
                        if hello {
                            break;
                        }
                    }
                    if index == C::LIMIT {
                        break;
                    }
                    // Never wait for a second frame. Decode against the tentative position,
                    // but advertise it to the server only after the consumer has committed.
                    let tentative = through.as_ref().or(applied.as_ref());
                    match reader.next_frame(tentative).now_or_never() {
                        Some(Ok(Some(next))) => frame = next,
                        Some(Err(error)) => {
                            read_error = Some(error);
                            break;
                        }
                        _ => break,
                    }
                }
                if let Some(through) = through {
                    if !projected.is_empty()
                        && let Err(error) = active.consumer.apply(projected).await
                    {
                        attempt.consumer_failed = true;
                        return Err(error);
                    }
                    *applied = Some(through);
                }
                if let Some(error) = read_error {
                    return Err(error);
                }
            }
            Ok(())
        })
        .await
}
