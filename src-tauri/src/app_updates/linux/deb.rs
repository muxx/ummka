use super::{PendingUpdate, appimage};
use crate::app_updates::{Candidate, Offer};
use semver::Version;
use std::sync::{Arc, Mutex};
use tauri::ipc::Channel;
use tauri_plugin_updater::{Error, Update, UpdaterBuilder};
use ummka_install_deb::apt::{Available, CONFIRM_INSTALL, Check, Client, Stage};

const CHANGED: &str = "deb-changed";

pub fn enabled() -> bool {
    option_env!("UMMKA_DEB_APT_UPDATES") == Some("1") && !appimage::active()
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(tag = "source", rename_all = "lowercase")]
pub enum Action {
    Apt { id: String },
    Github { id: String },
}

#[derive(Default)]
pub struct Session {
    client: Client,
    // A failed refresh retires the UI action even if the client keeps a
    // package digest for a later check.
    current: Option<Ticket>,
}

struct Ticket {
    action: Action,
    native: Available,
}

impl Session {
    fn issue(&mut self, native: Available, github: bool, unchanged: bool) -> Action {
        if unchanged
            && let Some(old) = &self.current
            && old.native == native
            && matches!(old.action, Action::Github { .. }) == github
        {
            return old.action.clone();
        }
        let id = uuid::Uuid::new_v4().to_string();
        let action = if github {
            Action::Github { id }
        } else {
            Action::Apt { id }
        };
        self.current = Some(Ticket {
            action: action.clone(),
            native,
        });
        action
    }

    fn validate(&self, action: &Action, version: &str) -> Result<&Available, &'static str> {
        self.current
            .as_ref()
            .filter(|ticket| &ticket.action == action && ticket.native.version == version)
            .map(|ticket| &ticket.native)
            .ok_or(CHANGED)
    }

    pub(super) fn guard(
        &mut self,
        action: Option<&Action>,
        version: &str,
        running: &Version,
    ) -> Result<(), &'static str> {
        let Some(action @ Action::Github { .. }) = action else {
            return Err(CHANGED);
        };
        let id = self.validate(action, version)?.id.clone();
        let result = self.client.guard_github(&id, running);
        if result == Err("deb-held") {
            self.current = None;
        }
        result
    }

    pub fn install(
        &mut self,
        action: &Action,
        version: &str,
        github: bool,
        progress: Channel<&'static str>,
    ) -> Result<(), &'static str> {
        let available = self.validate(action, version)?;
        let result = self.client.install(
            &Available {
                version: version.into(),
                id: available.id.clone(),
            },
            github,
            |stage| {
                let _ = progress.send(match stage {
                    Stage::Checking => "checking",
                    Stage::Downloading => "downloading",
                    Stage::Installing => "installing",
                    Stage::Verifying => "verifying",
                });
            },
        );
        if github || matches!(result, Ok(()) | Err("deb-held" | CONFIRM_INSTALL)) {
            self.current = None;
        }
        result
    }
}

impl PendingUpdate {
    // All callers hold candidate across the entire operation, including
    // manifest requests and the desktop handoff. Never block the async executor.
    pub async fn with_deb<T: Send + 'static>(
        &self,
        f: impl FnOnce(&mut Session) -> Result<T, &'static str> + Send + 'static,
    ) -> Result<T, String> {
        let session = self.deb.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let mut session = session.lock().map_err(|_| "deb-unknown")?;
            f(&mut session)
        })
        .await
        .map_err(|_| "deb-unknown")?
        .map_err(String::from)
    }

    pub async fn guard_download(
        &self,
        action: Option<Action>,
        version: String,
        running: Version,
    ) -> Result<(), String> {
        self.with_deb(move |s| s.guard(action.as_ref(), &version, &running))
            .await
    }
}

pub type Shared = Arc<Mutex<Session>>;

fn offer(action: Action, version: String, downloaded: bool, cached: bool) -> Offer {
    Offer {
        version,
        downloaded,
        cached,
        deb: Some(action),
        app_image: false,
        read_only_volume: false,
    }
}

pub(in crate::app_updates) async fn check(
    pending: &PendingUpdate,
    slot: &mut Option<Candidate>,
    running: Version,
    builder: UpdaterBuilder,
    github: bool,
) -> Result<Option<Offer>, String> {
    let previous = slot.take();
    let source = pending
        .with_deb(move |s| {
            let result = s.client.check(github);
            if result.is_err() {
                s.current = None;
            }
            result
        })
        .await?;
    let id = match source {
        Check::Apt(package) => {
            return pending
                .with_deb(move |s| {
                    let Some(package) = package else {
                        s.current = None;
                        return Ok(None);
                    };
                    let version = package.version.clone();
                    Ok(Some(offer(
                        s.issue(package, false, true),
                        version,
                        false,
                        false,
                    )))
                })
                .await;
        }
        Check::GitHub(id) => id,
    };
    let result = manifest(builder).await;
    let (candidate, response) = pending
        .with_deb(move |s| {
            let old = s.current.take();
            s.client.guard_github(&id, &running)?;
            let same_source = old.as_ref().is_some_and(|ticket| {
                matches!(ticket.action, Action::Github { .. }) && ticket.native.id == id
            });
            let (candidate, unchanged, cached) = match result {
                Ok(None) => return Ok((None, None)),
                Ok(Some(update)) => {
                    let unchanged = same_source
                        && previous.as_ref().is_some_and(|p| {
                            p.update.signature == update.signature
                                && p.update.version == update.version
                        });
                    let archive = previous.filter(|_| unchanged).and_then(|p| p.archive);
                    (Candidate { update, archive }, unchanged, false)
                }
                Err(error) => (
                    cached_after_error(error, previous, same_source)?,
                    true,
                    true,
                ),
            };
            s.current = old;
            let version = candidate.update.version.clone();
            let action = s.issue(
                Available {
                    version: version.clone(),
                    id,
                },
                true,
                unchanged,
            );
            let response = offer(action, version, candidate.archive.is_some(), cached);
            Ok((Some(candidate), Some(response)))
        })
        .await?;
    *slot = candidate;
    Ok(response)
}

enum ManifestError {
    Temporary,
    Invalid,
}

async fn manifest(builder: UpdaterBuilder) -> Result<Option<Update>, ManifestError> {
    use std::sync::atomic::{AtomicBool, Ordering};
    // Tauri maps both 404 and 503 to ReleaseNotFound. Observe the response
    // on the same request without replaying it. The download uses a new
    // client after this per-check observer has expired.
    let temporary = Arc::new(AtomicBool::new(false));
    let observer = Arc::downgrade(&temporary);
    let updater = builder
        .configure_client(move |client| {
            let client = crate::app_updates::update_client(client);
            let Some(flag) = observer.upgrade() else {
                return client;
            };
            client.retry(reqwest::retry::never().classify_fn(move |reply| {
                let status = reply.status().map(|code| code.as_u16());
                flag.store(
                    matches!(status, Some(408 | 429 | 500 | 502 | 503 | 504)),
                    Ordering::Relaxed,
                );
                reply.success()
            }))
        })
        .build()
        .map_err(|_| ManifestError::Invalid)?;
    updater
        .check()
        .await
        .map_err(|error| manifest_failure(error, temporary.load(Ordering::Relaxed)))
}

fn manifest_failure(error: Error, temporary: bool) -> ManifestError {
    match error {
        Error::ReleaseNotFound if temporary => ManifestError::Temporary,
        Error::Reqwest(e) if interrupted(&e) => ManifestError::Temporary,
        _ => ManifestError::Invalid,
    }
}

fn cached_after_error(
    error: ManifestError,
    previous: Option<Candidate>,
    same_source: bool,
) -> Result<Candidate, &'static str> {
    if matches!(error, ManifestError::Invalid) {
        return Err("deb-manifest");
    }
    previous
        .filter(|p| same_source && p.archive.is_some())
        .ok_or("deb-manifest")
}

fn interrupted(error: &reqwest::Error) -> bool {
    use std::{error::Error as _, io::ErrorKind};
    if error.is_connect() || error.is_timeout() {
        return true;
    }
    // reqwest reports both a broken transfer and malformed JSON as Decode.
    // Only transport errors can preserve an already verified download.
    // A disconnect before the complete headers is a request error.
    if !error.is_request() && !error.is_body() && !error.is_decode() {
        return false;
    }
    let mut cause = error.source();
    while let Some(err) = cause {
        if let Some(io) = err.downcast_ref::<std::io::Error>() {
            return matches!(
                io.kind(),
                ErrorKind::UnexpectedEof
                    | ErrorKind::ConnectionReset
                    | ErrorKind::ConnectionAborted
                    | ErrorKind::BrokenPipe
                    | ErrorKind::TimedOut
            );
        }
        if let Some(h2) = err.downcast_ref::<h2::Error>() {
            use h2::Reason;
            return h2.is_remote()
                && (h2.is_reset() || h2.is_go_away())
                && matches!(
                    h2.reason(),
                    Some(
                        Reason::CANCEL
                            | Reason::INTERNAL_ERROR
                            | Reason::REFUSED_STREAM
                            | Reason::NO_ERROR
                    )
                );
        }
        if err
            .downcast_ref::<hyper::Error>()
            .is_some_and(|e| e.is_incomplete_message() || e.is_closed())
        {
            return true;
        }
        cause = err.source();
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    fn package(id: &str) -> Available {
        Available {
            id: id.into(),
            version: "1.2.3".into(),
        }
    }

    #[test]
    fn only_a_matching_live_action_can_authorize_installation() {
        let mut session = Session::default();
        let action = session.issue(package("1"), false, true);
        assert_eq!(action, session.issue(package("1"), false, true));
        assert_eq!(session.validate(&action, "1.2.4"), Err(CHANGED));
        assert_eq!(
            session.guard(Some(&action), "1.2.3", &Version::new(1, 2, 2)),
            Err(CHANGED)
        );
        let next = session.issue(package("2"), false, true);
        assert_ne!(action, next);
        assert_eq!(
            session.install(&action, "1.2.3", false, Channel::new(|_| panic!())),
            Err(CHANGED)
        );
        let github = session.issue(package("2"), true, true);
        assert_ne!(github, next);
        assert_eq!(session.validate(&next, "1.2.3"), Err(CHANGED));
        assert_eq!(session.validate(&github, "1.2.3"), Ok(&package("2")));
        assert_ne!(github, session.issue(package("2"), true, false));
    }

    #[test]
    fn ipc_keeps_the_native_package_private() {
        let mut session = Session::default();
        let action = session.issue(package("internal"), false, true);
        let encoded =
            serde_json::to_value(offer(action.clone(), "1.2.3".into(), false, false)).unwrap();
        assert_eq!(encoded["deb"]["source"], "apt");
        assert_ne!(encoded["deb"]["id"], "internal");
        assert!(encoded.get("cached").is_none());
        assert_eq!(
            serde_json::from_value::<Action>(encoded["deb"].clone()).unwrap(),
            action
        );
        assert!(serde_json::from_str::<Action>(r#"{"source":"github"}"#).is_err());
    }

    const TRUNCATED_BODY: &str = "200 OK\r\nContent-Length: 100\r\n\r\n{";
    const TRUNCATED_HEADERS: &str = "200 OK\r\nContent-Len";
    const UNAVAILABLE: &str = "503 Service Unavailable\r\nContent-Length: 0\r\n\r\n";

    async fn manifest_error(response: &'static str) -> ManifestError {
        use std::{
            io::{BufRead, BufReader, Write},
            net::TcpListener,
        };
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = server.local_addr().unwrap();
        let worker = std::thread::spawn(move || {
            let (mut socket, _) = server.accept().unwrap();
            for line in BufReader::new(&socket).lines() {
                if line.unwrap().is_empty() {
                    break;
                }
            }
            write!(socket, "HTTP/1.1 {response}").unwrap();
        });
        let dir = tempfile::tempdir().unwrap();
        let builder = crate::app_updates::tests::test_updater(
            dir.path(),
            "linux-x86_64",
            include_str!("../fixture/public.key"),
            format!("http://{addr}/latest.json"),
        );
        let result = manifest(builder).await;
        worker.join().unwrap();
        result.err().expect("expected failed manifest request")
    }

    async fn reset_stream(reason: h2::Reason) -> ManifestError {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let (socket, _) = listener.accept().await.unwrap();
            let mut connection = h2::server::handshake(socket).await.unwrap();
            let (_, mut stream) = connection.accept().await.unwrap().unwrap();
            stream.send_reset(reason);
            // Drive the connection until the client receives the reset.
            let _ = connection.accept().await;
        });
        let result = reqwest::Client::builder()
            .no_proxy()
            .http2_prior_knowledge()
            .timeout(std::time::Duration::from_secs(5))
            .build()
            .unwrap()
            .get(format!("http://{addr}/latest.json"))
            .send()
            .await;
        server.abort();
        let error = result.unwrap_err();
        assert!(!error.is_timeout());
        manifest_failure(error.into(), false)
    }

    #[tokio::test]
    async fn interrupted_manifest_keeps_only_the_same_verified_download() {
        let dir = tempfile::tempdir().unwrap();
        let updater = crate::app_updates::tests::serve_update(
            dir.path(),
            "9.0.0".into(),
            include_bytes!("../fixture/update.tar.gz").to_vec(),
            include_str!("../fixture/update.tar.gz.sig").into(),
            include_str!("../fixture/public.key"),
        );
        let update = updater.check().await.unwrap().unwrap();
        let archive = Arc::new(update.download(|_, _| {}, || {}).await.unwrap());
        let candidate = || {
            Some(Candidate {
                update: update.clone(),
                archive: Some(archive.clone()),
            })
        };
        for response in [UNAVAILABLE, TRUNCATED_HEADERS, TRUNCATED_BODY] {
            let saved =
                cached_after_error(manifest_error(response).await, candidate(), true).unwrap();
            assert!(Arc::ptr_eq(&archive, &saved.archive.unwrap()));
            assert!(
                cached_after_error(manifest_error(response).await, candidate(), false).is_err()
            );
            assert!(matches!(
                cached_after_error(
                    manifest_error(response).await,
                    Some(Candidate {
                        update: update.clone(),
                        archive: None
                    }),
                    true
                ),
                Err("deb-manifest")
            ));
        }
        for reason in [h2::Reason::CANCEL, h2::Reason::INTERNAL_ERROR] {
            let saved = cached_after_error(reset_stream(reason).await, candidate(), true).unwrap();
            assert!(Arc::ptr_eq(&archive, &saved.archive.unwrap()));
            assert!(cached_after_error(reset_stream(reason).await, candidate(), false).is_err());
        }
        assert!(matches!(
            reset_stream(h2::Reason::PROTOCOL_ERROR).await,
            ManifestError::Invalid
        ));
        // A missing release and a complete but malformed body retire the offer.
        for response in [
            "404 Not Found\r\nContent-Length: 0\r\n\r\n",
            "200 OK\r\nContent-Length: 1\r\n\r\n{",
        ] {
            assert!(matches!(
                cached_after_error(manifest_error(response).await, candidate(), true),
                Err("deb-manifest")
            ));
        }
    }
}
