use super::{CheckResult, USER, signed};
use crate::{
    native_http::NativeHttp,
    realtime::{
        ChannelMembershipEvent, Continuity, EventConnectionError, EventSettings, IncomingFrame,
        MembershipChange, StreamError,
    },
    sessions::{Account, AccountSessions},
};
use tokio::sync::oneshot;

const CHANNEL: &str = "cccccccccccccccccccccccccc";
const TEAM: &str = "tttttttttttttttttttttttttt";
const PEER: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbb";

fn event(
    user_id: &'static str,
    change: MembershipChange<'static>,
) -> ChannelMembershipEvent<'static> {
    ChannelMembershipEvent {
        channel_id: CHANNEL,
        user_id,
        own: user_id == USER,
        change,
    }
}

pub(super) async fn check(
    client: &NativeHttp,
    sessions: &AccountSessions,
    base: &str,
) -> CheckResult {
    let url = format!("{base}/Event%20Site//membership");
    let account = Account::new(&url, USER)?;
    let connection = signed(client, sessions, base, "membership").await?;
    let joined = || {
        event(
            USER,
            MembershipChange::Joined {
                team_id: Some(TEAM),
            },
        )
    };
    let checkpoint = connection
        .with_event_stream(EventSettings::default(), None, async |reader| {
            let Some(IncomingFrame::Event {
                event,
                continuity: Continuity::FirstConnection,
                after: hello,
            }) = reader.next_frame(None).await?
            else {
                panic!("expected the membership connection hello");
            };
            assert_eq!(event.name, "hello");
            assert_eq!(event.channel_membership(&account), Ok(None));
            let Some(IncomingFrame::Event { event, after, .. }) =
                reader.next_frame(Some(&hello)).await?
            else {
                panic!("expected an addressed join");
            };
            assert_eq!(event.channel_membership(&account), Ok(Some(joined())));
            assert_eq!(event.channel_membership(&account), Ok(Some(joined())));
            assert_eq!((hello.next_sequence(), after.next_sequence()), (1, 2));
            Ok(hello)
        })
        .await?;

    // Resume at the last applied cursor, so the same join must be decoded again.
    let (ready, decoded) = oneshot::channel();
    let read = connection.with_event_stream(
        EventSettings::default(),
        Some(&checkpoint),
        async |reader| {
            let mut cursor = checkpoint.clone();
            for expected in [
                Ok(Some(joined())),
                Ok(Some(event(
                    PEER,
                    MembershipChange::Joined { team_id: None },
                ))),
                Ok(Some(event(
                    PEER,
                    MembershipChange::Left {
                        remover_id: Some(PEER),
                    },
                ))),
                Ok(Some(event(
                    USER,
                    MembershipChange::Left {
                        remover_id: Some(PEER),
                    },
                ))),
                Ok(None),
                Err(StreamError::InvalidFrame),
                Ok(None),
            ] {
                let Some(IncomingFrame::Event {
                    event,
                    continuity: Continuity::Continuing,
                    after,
                }) = reader.next_frame(Some(&cursor)).await?
                else {
                    panic!("missing a membership fixture frame");
                };
                assert_eq!(event.channel_membership(&account), expected);
                assert_eq!(cursor.next_sequence() + 1, after.next_sequence());
                cursor = after;
            }
            ready.send(()).unwrap();
            reader.next_frame(Some(&cursor)).await?;
            Ok(())
        },
    );
    let retire = async {
        decoded.await?;
        sessions.forget(&url, USER).await?;
        Ok::<(), Box<dyn std::error::Error + Send + Sync>>(())
    };
    let (result, retired) = tokio::join!(read, retire);
    retired?;
    assert_eq!(result, Err(EventConnectionError::SessionUnavailable));
    Ok(())
}
