//! A verified but unpublished login belongs to the webview that presented it.
use super::{AuthError, LoginGrant, NativeAuthentication, Revocation};
use crate::credentials::LoginHistory;
use crate::sessions::AccountSessions;
use std::sync::{Arc, LazyLock, Mutex};
use tauri::{Manager, Resource, Runtime, Webview};
use tokio::sync::oneshot;
use tokio_util::{sync::CancellationToken, task::TaskTracker};

static HANDOFFS: LazyLock<TaskTracker> = LazyLock::new(TaskTracker::new);
static EXITING: LazyLock<CancellationToken> = LazyLock::new(CancellationToken::new);

pub(super) fn track<F: Future>(action: F) -> impl Future<Output = F::Output> {
    HANDOFFS.track_future(action)
}

pub(super) async fn exiting() {
    EXITING.cancelled().await;
}

pub(super) async fn until_exit<F: Future>(action: F) -> Option<F::Output> {
    tokio::select! {
        biased;
        _ = EXITING.cancelled() => None,
        result = action => Some(result),
    }
}

pub(super) async fn publish(
    sessions: &AccountSessions,
    grant: &LoginGrant,
    mut history: LoginHistory,
) -> Result<(), crate::credentials::CredentialError> {
    let permit = history.guard();
    let mut save = std::pin::pin!(sessions.activate_verified(
        grant.account.clone(),
        grant.token.clone(),
        history
    ));
    tokio::select! {
        biased;
        _ = EXITING.cancelled() => {
            if permit.claim() {
                Err(crate::credentials::CredentialError::SessionUnavailable)
            } else {
                save.await
            }
        }
        saved = &mut save => saved,
    }
}

pub(crate) fn finish_before_exit() {
    EXITING.cancel();
    HANDOFFS.close();
    if !HANDOFFS.is_empty() {
        tauri::async_runtime::block_on(async {
            // A successful login can deliver its token after Quit. Its logout is
            // a second HTTP request with its own deadline.
            let _ = tokio::time::timeout(2 * super::AUTH_REQUEST_TIMEOUT, HANDOFFS.wait()).await;
        });
    }
}

pub struct PendingReset {
    base: String,
    username: String,
    decision: Mutex<Option<Decision>>,
}

struct Decision {
    send: oneshot::Sender<Option<AccountSessions>>,
    result: tauri::async_runtime::JoinHandle<Result<Resolution, ResetError>>,
}

// Only the identity of this single-use request participates in error comparisons or diagnostics.
impl PartialEq for PendingReset {
    fn eq(&self, other: &Self) -> bool {
        std::ptr::eq(self, other)
    }
}
impl Eq for PendingReset {}
impl std::fmt::Debug for PendingReset {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("PendingReset")
    }
}
impl Resource for PendingReset {}
#[derive(Debug, serde::Serialize)]
pub(crate) struct Prompt {
    pub(crate) rid: tauri::ResourceId,
    pub(crate) username: String,
}

#[derive(Debug, Eq, PartialEq, serde::Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub(crate) enum Resolution {
    SignedIn {
        user_id: String,
    },
    Superseded {
        same_user: bool,
        username: Option<String>,
        revocation_confirmed: bool,
    },
    Cancelled,
}

#[derive(Debug, Eq, PartialEq, serde::Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(crate) enum ResetError {
    Unknown,
    Failed {
        reason: Failure,
        revocation_confirmed: bool,
    },
}

#[derive(Debug, serde::Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Failure {
    Verify,
    Keyring,
    Storage,
    Cleanup,
    Revoke,
}

struct SignInDocument;
impl Resource for SignInDocument {}

pub(crate) struct ResetOwner<R: Runtime> {
    view: Webview<R>,
    marker: tauri::ResourceId,
}

impl<R: Runtime> ResetOwner<R> {
    pub(crate) fn begin(view: &Webview<R>) -> Self {
        Self {
            view: view.clone(),
            marker: view.resources_table().add(SignInDocument),
        }
    }
    pub(crate) fn present(&self, pending: Arc<PendingReset>) -> Option<Prompt> {
        let mut table = self.view.resources_table();
        table.take::<SignInDocument>(self.marker).ok()?;
        let username = pending.username.clone();
        Some(Prompt {
            rid: table.add_arc(pending),
            username,
        })
    }
}
impl<R: Runtime> Drop for ResetOwner<R> {
    fn drop(&mut self) {
        let _ = self
            .view
            .resources_table()
            .take::<SignInDocument>(self.marker);
    }
}
pub(crate) fn clear(table: &mut tauri::ResourceTable, id: tauri::ResourceId) {
    let _ = table.take::<SignInDocument>(id);
    let _ = table.take::<PendingReset>(id);
}

impl PendingReset {
    pub(super) fn new(
        client: NativeAuthentication,
        grant: LoginGrant,
        generation: [u8; 16],
    ) -> Arc<Self> {
        let base = client.base.clone();
        let username = grant
            .username
            .clone()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| grant.account.user_id().to_owned());
        let (send, receive) = oneshot::channel();
        // The native task owns the grant. Closing the document drops the sender.
        // Process exit can cancel even before GTK or the WebView receives the prompt.
        let result = tauri::async_runtime::spawn(track(async move {
            let decision = tokio::select! {
                biased;
                received = receive => received.ok().flatten(),
                _ = EXITING.cancelled() => None,
            };
            client.finish_reset(grant, generation, decision).await
        }));
        Arc::new(Self {
            base,
            username,
            decision: Mutex::new(Some(Decision { send, result })),
        })
    }

    pub(crate) async fn resolve(
        &self,
        sessions: &AccountSessions,
        confirm: bool,
    ) -> Result<Resolution, ResetError> {
        let decision = self
            .decision
            .lock()
            .expect("pending login poisoned")
            .take()
            .ok_or(ResetError::Unknown)?;
        let _ = decision.send.send(confirm.then(|| sessions.clone()));
        decision.result.await.map_err(|_| ResetError::Unknown)?
    }
}

impl NativeAuthentication {
    async fn verify_reset(&self, grant: &LoginGrant) -> Result<Option<String>, AuthError> {
        let mut request = self.request_at(reqwest::Method::GET, "/api/v4/users/me");
        grant.token.authorize(&mut request);
        let response = self
            .send(request, |bytes| grant.token.appears_in(bytes))
            .await?;
        let verified = self.read_grant(response, grant.token.clone()).await?;
        if verified.account != grant.account {
            return Err(AuthError::InvalidResponse);
        }
        Ok(verified.username.filter(|name| !name.trim().is_empty()))
    }
    async fn finish_reset(
        &self,
        grant: LoginGrant,
        generation: [u8; 16],
        decision: Option<AccountSessions>,
    ) -> Result<Resolution, ResetError> {
        use crate::credentials::CredentialError;
        let grant = Arc::new(grant);
        let mut username = None;
        let result = if let Some(sessions) = decision {
            let client = self.clone();
            let issued = grant.clone();
            let history = LoginHistory::reset(generation, move || {
                // Storage invokes this on its blocking writer immediately before removal.
                tauri::async_runtime::block_on(until_exit(client.verify_reset(&issued)))
                    .and_then(Result::ok)
                    .map(|_| ())
                    .ok_or(CredentialError::ResetVerificationFailed)
            });
            match publish(&sessions, &grant, history).await {
                Ok(()) => {
                    return Ok(Resolution::SignedIn {
                        user_id: grant.account.user_id().to_owned(),
                    });
                }
                Err(
                    CredentialError::SessionUnavailable
                    | CredentialError::InstallationAccountConflict,
                ) => match until_exit(self.verify_reset(&grant)).await {
                    None => Ok(None),
                    Some(Err(_)) => Err(Failure::Verify),
                    Some(Ok(name)) => {
                        username = name;
                        match until_exit(sessions.current_account_id(grant.account.installation()))
                            .await
                        {
                            None => Ok(None),
                            Some(current) => current
                                .map(|id| Some(id.as_deref() == Some(grant.account.user_id())))
                                .map_err(|_| Failure::Storage),
                        }
                    }
                },
                Err(CredentialError::ResetVerificationFailed) => Err(Failure::Verify),
                Err(CredentialError::StorageUnavailable) => Err(Failure::Keyring),
                Err(CredentialError::ResetIncomplete) => Err(Failure::Cleanup),
                Err(_) => Err(Failure::Storage),
            }
        } else {
            Ok(None)
        };
        let revocation_confirmed = self.revoke(&grant).await == Revocation::Confirmed;
        match result {
            Ok(Some(same_user)) => Ok(Resolution::Superseded {
                same_user,
                username: username.filter(|_| same_user),
                revocation_confirmed,
            }),
            Ok(None) if revocation_confirmed => Ok(Resolution::Cancelled),
            other => Err(ResetError::Failed {
                reason: other.err().unwrap_or(Failure::Revoke),
                revocation_confirmed,
            }),
        }
    }
}

#[tauri::command]
pub(crate) async fn resolve_history_reset<R: Runtime>(
    webview: Webview<R>,
    rid: tauri::ResourceId,
    confirm: bool,
) -> Result<Resolution, ResetError> {
    let pending = webview
        .resources_table()
        .take::<PendingReset>(rid)
        .map_err(|_| ResetError::Unknown)?;
    let app = webview.app_handle().clone();
    let sessions = webview.state::<AccountSessions>().inner().clone();
    // Complete consent or revocation even when the calling document closes.
    tauri::async_runtime::spawn(async move {
        if confirm {
            let selection = crate::registry_ipc::read_installation_selection(app).await;
            if !matches!(&selection, Ok(s) if s.selected.as_deref() == Some(&pending.base)) {
                pending.resolve(&sessions, false).await?;
                return match selection {
                    Ok(_) => Ok(Resolution::Superseded {
                        same_user: false,
                        username: None,
                        revocation_confirmed: true,
                    }),
                    Err(_) => Err(ResetError::Failed {
                        reason: Failure::Storage,
                        revocation_confirmed: true,
                    }),
                };
            }
        }
        pending.resolve(&sessions, confirm).await
    })
    .await
    .map_err(|_| ResetError::Unknown)?
}
