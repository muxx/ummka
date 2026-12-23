use super::{PendingUpdate, appimage};
use crate::app_updates::{Candidate, Offer};
use semver::Version;
use std::sync::{Arc, Mutex};
use tauri::ipc::Channel;
use tauri_plugin_updater::{Error, Update};
use ummka_install_deb::apt::{Available, Check, Client, Stage};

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
        self.client.guard_github(&id, running)
    }

    pub fn install(
        &mut self,
        action: &Action,
        version: &str,
        progress: Channel<&'static str>,
    ) -> Result<(), &'static str> {
        let available = self.validate(action, version)?;
        let result = self.client.install(
            &Available {
                version: version.into(),
                id: available.id.clone(),
            },
            |stage| {
                let _ = progress.send(match stage {
                    Stage::Checking => "checking",
                    Stage::Downloading => "downloading",
                    Stage::Installing => "installing",
                    Stage::Verifying => "verifying",
                });
            },
        );
        if result.is_ok() {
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
    manifest: impl Future<Output = Result<Option<Update>, Error>>,
) -> Result<Option<Offer>, String> {
    let previous = slot.take();
    let source = pending
        .with_deb(|s| {
            let result = s.client.check();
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
    let result = manifest.await;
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
                Err(Error::Reqwest(e)) if e.is_connect() || e.is_timeout() => {
                    let saved = previous
                        .filter(|p| same_source && p.archive.is_some())
                        .ok_or("deb-network")?;
                    (saved, true, true)
                }
                Err(_) => return Err("deb-manifest"),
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
            session.install(&action, "1.2.3", Channel::new(|_| panic!())),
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
}
