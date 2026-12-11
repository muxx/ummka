//! WebKitGTK's GStreamer backend supports HTTP media. Each open video owns one listener.
use super::{AccountSessions, Arc, MediaAction, S, Session, Video, fail, header, interval};
use futures_util::stream;
use http_body_util::{BodyExt, Empty, StreamBody, combinators::UnsyncBoxBody};
use hyper::{
    Method, Request, Response,
    body::{Bytes, Frame, Incoming},
    server::conn::http1,
    service::service_fn,
};
use hyper_util::rt::{TokioIo, TokioTimer};
use std::{convert::Infallible, io, net::Ipv4Addr, time::Duration};
use tokio::{net::TcpListener, task::JoinSet};

type Body = UnsyncBoxBody<Bytes, io::Error>;

pub(super) struct Listener {
    socket: TcpListener,
    authority: String,
}

struct Player {
    owner: Arc<Session>,
    action: Arc<MediaAction>,
    accounts: AccountSessions,
    path: String,
    authority: String,
}

impl Listener {
    pub(super) async fn bind() -> io::Result<Self> {
        let socket = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?;
        let authority = socket.local_addr()?.to_string();
        Ok(Self { socket, authority })
    }

    pub(super) fn serve(
        self,
        path: String,
        owner: Arc<Session>,
        action: Arc<MediaAction>,
        accounts: AccountSessions,
    ) -> String {
        let url = format!("http://{}{path}", self.authority);
        let player = Arc::new(Player {
            owner,
            action,
            accounts,
            path,
            authority: self.authority,
        });
        tauri::async_runtime::spawn(async move {
            let mut connections = JoinSet::new();
            loop {
                tokio::select! {
                    biased;
                    _ = player.action.operation.cancel.cancelled() => break,
                    _ = player.video().lifetime.cancelled() => break,
                    Some(_) = connections.join_next(), if !connections.is_empty() => (),
                    accepted = self.socket.accept(), if connections.len() < 8 => {
                        let Ok((socket, _)) = accepted else { break };
                        let player = player.clone();
                        connections.spawn(async move {
                            let service = service_fn(move |request| player.clone().respond(request));
                            let _ = http1::Builder::new()
                                .timer(TokioTimer::new())
                                .header_read_timeout(Duration::from_secs(5))
                                .keep_alive(false)
                                .serve_connection(TokioIo::new(socket), service).await;
                        });
                    }
                }
            }
            connections.shutdown().await;
        });
        url
    }
}

fn empty() -> Body {
    Empty::new().map_err(|never| match never {}).boxed_unsync()
}

// A seek may start inside an upstream block. Send its remaining bytes before asking for the next block.
fn block_end(start: u64, end: u64) -> u64 {
    end.min(start.saturating_add(super::BLOCK - 1 - start % super::BLOCK))
}

fn validate_target<B>(request: &Request<B>, path: &str, authority: &str) -> Result<(), S> {
    let host = request
        .headers()
        .get(header::HOST)
        .and_then(|v| v.to_str().ok());
    if request.uri().authority().is_none()
        && request.uri().path_and_query().map(|pq| pq.as_str()) == Some(path)
        && host == Some(authority)
    {
        Ok(())
    } else {
        Err(S::FORBIDDEN)
    }
}

impl Player {
    fn video(&self) -> &Video {
        self.action
            .video
            .get()
            .expect("listener starts after video is ready")
    }

    fn live(&self) -> bool {
        self.owner.http.hold_image_delivery().is_some()
            && self.owner.open_resources().is_ok()
            && !self.action.operation.cancel.is_cancelled()
            && !self.video().lifetime.is_cancelled()
    }

    async fn read(&self, start: u64, end: u64, head: bool) -> Result<Vec<u8>, S> {
        let bytes = self
            .video()
            .read_bytes(&self.owner, &self.accounts, start, end, head)
            .await;
        if matches!(bytes, Err(S::FORBIDDEN)) {
            self.video().lifetime.cancel();
        }
        bytes
    }

    async fn respond(
        self: Arc<Self>,
        request: Request<Incoming>,
    ) -> Result<Response<Body>, Infallible> {
        let response = self
            .response(request)
            .await
            .unwrap_or_else(|status| fail(status).map(|_| empty()));
        Ok(response)
    }

    async fn response(self: &Arc<Self>, request: Request<Incoming>) -> Result<Response<Body>, S> {
        validate_target(&request, &self.path, &self.authority)?;
        let head = match *request.method() {
            Method::HEAD => true,
            Method::GET => false,
            _ => return Err(S::METHOD_NOT_ALLOWED),
        };
        let mut ranges = request.headers().get_all(header::RANGE).iter();
        let range = ranges.next().map(|v| v.to_str().unwrap_or(""));
        let video = self.video();
        let Some((start, end)) = interval(range, video.size).filter(|_| ranges.next().is_none())
        else {
            return Ok(Response::builder()
                .status(S::RANGE_NOT_SATISFIABLE)
                .header(header::CONTENT_RANGE, format!("bytes */{}", video.size))
                .header(header::CACHE_CONTROL, "no-store")
                .body(empty())
                .unwrap());
        };
        // A regular GET may cover the whole movie. Feed GStreamer one bounded read at a time.
        let first_end = block_end(start, end);
        let first = self.read(start, first_end, head).await?;
        if !self.live() {
            return Err(S::FORBIDDEN);
        }
        let body = if head {
            empty()
        } else {
            let player = self.clone();
            let frames =
                stream::try_unfold((Some(first), first_end + 1), move |(first, cursor)| {
                    let player = player.clone();
                    async move {
                        let (bytes, next) = if let Some(bytes) = first {
                            (bytes, cursor)
                        } else if cursor <= end {
                            let last = block_end(cursor, end);
                            let bytes = player
                                .read(cursor, last, false)
                                .await
                                .map_err(|status| io::Error::other(status.to_string()))?;
                            (bytes, last + 1)
                        } else {
                            return Ok(None);
                        };
                        if !player.live() {
                            return Err(io::Error::from(io::ErrorKind::PermissionDenied));
                        }
                        Ok(Some((Frame::data(Bytes::from(bytes)), (None, next))))
                    }
                });
            StreamBody::new(frames).boxed_unsync()
        };
        Ok(video
            .headers(start, end, range.is_some())
            .body(body)
            .unwrap())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_the_player_route_and_authority_match() {
        let target = |path, host| {
            Request::builder()
                .uri(path)
                .header(header::HOST, host)
                .body(())
                .unwrap()
        };
        let validate = |request| validate_target(&request, "/player", "localhost:8080");
        assert_eq!(
            validate(target("/poster", "localhost:8080")),
            Err(S::FORBIDDEN)
        );
        assert_eq!(
            validate(target("/player", "localhost:8081")),
            Err(S::FORBIDDEN)
        );
        assert_eq!(validate(target("/player", "localhost:8080")), Ok(()));
    }
}
