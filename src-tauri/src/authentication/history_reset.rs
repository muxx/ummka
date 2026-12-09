//! A verified but unpublished login belongs to the webview that presented it.
use super::{AuthError, LoginGrant, NativeAuthentication, Revocation};
use crate::credentials::LoginHistory;
use crate::sessions::AccountSessions;
use std::sync::{Arc, LazyLock, Mutex};
use tauri::{Manager, Resource, Runtime, Webview};
use tokio_util::task::{TaskTracker, task_tracker::TaskTrackerToken};

// A process may exit with its last window. Account for both the open prompt and the
// native operation completing it, including a logout that outlives the document.
static UNPUBLISHED: LazyLock<TaskTracker> = LazyLock::new(TaskTracker::new);

pub(crate) fn finish_before_exit<R: Runtime>(app: &tauri::AppHandle<R>) {
    if let Some(window) = app.get_webview_window("main") {
        let webview: &Webview<R> = window.as_ref();
        let mut table = webview.resources_table();
        let ids: Vec<_> = table.names().map(|(rid, _)| rid).collect();
        for rid in ids {
            clear(&mut table, rid);
        }
    }
    UNPUBLISHED.close();
    if !UNPUBLISHED.is_empty() {
        tauri::async_runtime::block_on(async {
            let _ = tokio::time::timeout(super::AUTH_REQUEST_TIMEOUT, UNPUBLISHED.wait()).await;
        });
    }
}

pub struct PendingReset {
    lifetime: TaskTrackerToken,
    client: NativeAuthentication,
    grant: Mutex<Option<LoginGrant>>,
    generation: [u8; 16],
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
impl Drop for PendingReset {
    fn drop(&mut self) {
        if let Some(grant) = self.grant.get_mut().expect("pending login poisoned").take() {
            let client = self.client.clone();
            let lifetime = self.lifetime.clone();
            tauri::async_runtime::spawn(async move {
                client.revoke(&grant).await;
                drop(lifetime);
            });
        }
    }
}

#[derive(Debug, serde::Serialize)]
pub(crate) struct Prompt {
    pub(crate) rid: tauri::ResourceId,
    pub(crate) username: String,
}

#[derive(Debug, Eq, PartialEq, serde::Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub(crate) enum Resolution {
    SignedIn { user_id: String },
    Superseded { same_user: bool },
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
        let username = pending.username();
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
        Arc::new(Self {
            lifetime: UNPUBLISHED.token(),
            client,
            grant: Mutex::new(Some(grant)),
            generation,
        })
    }
    fn username(&self) -> String {
        let guard = self.grant.lock().expect("pending login poisoned");
        let grant = guard.as_ref().expect("new pending login");
        grant
            .username
            .clone()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| grant.account.user_id().to_owned())
    }
    async fn verify(&self, grant: &LoginGrant) -> Result<(), AuthError> {
        let mut request = self
            .client
            .request_at(reqwest::Method::GET, "/api/v4/users/me");
        grant.token.authorize(&mut request);
        let response = self
            .client
            .send(request, |bytes| grant.token.appears_in(bytes))
            .await?;
        let verified = self
            .client
            .read_grant(response, grant.token.clone())
            .await?;
        if verified.account != grant.account {
            return Err(AuthError::InvalidResponse);
        }
        Ok(())
    }
    pub(crate) async fn resolve(
        &self,
        sessions: &AccountSessions,
        confirm: bool,
    ) -> Result<Resolution, ResetError> {
        use crate::credentials::CredentialError;
        let grant = self
            .grant
            .lock()
            .expect("pending login poisoned")
            .take()
            .ok_or(ResetError::Unknown)?;
        let result = if !confirm {
            Ok(Resolution::Cancelled)
        } else if self.verify(&grant).await.is_err() {
            Err(Failure::Verify)
        } else {
            match sessions
                .activate_verified(
                    grant.account.clone(),
                    grant.token.clone(),
                    LoginHistory::Reset(self.generation),
                )
                .await
            {
                Ok(()) => {
                    return Ok(Resolution::SignedIn {
                        user_id: grant.account.user_id().to_owned(),
                    });
                }
                Err(
                    CredentialError::SessionUnavailable
                    | CredentialError::InstallationAccountConflict,
                ) => sessions
                    .current_account_id(grant.account.installation())
                    .await
                    .map(|current| Resolution::Superseded {
                        same_user: current.as_deref() == Some(grant.account.user_id()),
                    })
                    .map_err(|_| Failure::Storage),
                Err(CredentialError::StorageUnavailable) => Err(Failure::Keyring),
                Err(CredentialError::ResetIncomplete) => Err(Failure::Cleanup),
                Err(_) => Err(Failure::Storage),
            }
        };
        let revocation_confirmed = self.client.revoke(&grant).await == Revocation::Confirmed;
        match result {
            Ok(resolution) if revocation_confirmed => Ok(resolution),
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
            if !matches!(&selection, Ok(s) if s.selected.as_deref() == Some(&pending.client.base)) {
                pending.resolve(&sessions, false).await?;
                return match selection {
                    Ok(_) => Ok(Resolution::Superseded { same_user: false }),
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
