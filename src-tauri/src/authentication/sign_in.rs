use super::{AuthError, LoginGrant, NativeAuthentication};
use crate::models::LoginRequest;
use crate::rest::TransportError;
use crate::sessions::{Account, AccountSessions};
use std::fmt;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Revocation {
    Confirmed,
    Unconfirmed,
}

#[derive(Debug, Eq, PartialEq)]
pub enum SignInError {
    Authentication(AuthError),
    NotSaved {
        cause: TransportError,
        revocation: Revocation,
    },
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    ResetRequired(std::sync::Arc<super::history_reset::PendingReset>),
    Interrupted,
}

impl fmt::Display for SignInError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Authentication(error) => error.fmt(f),
            Self::NotSaved { cause, revocation } => {
                write!(f, "{cause}. ")?;
                f.write_str(match revocation {
                    Revocation::Confirmed => "The server confirmed revocation of the new session",
                    Revocation::Unconfirmed => {
                        "Revocation of the new session could not be confirmed"
                    }
                })
            }
            #[cfg(any(target_os = "linux", target_os = "macos"))]
            Self::ResetRequired(_) => f.write_str("Local history reset requires confirmation"),
            Self::Interrupted => f.write_str("Native sign-in was interrupted"),
        }
    }
}

impl std::error::Error for SignInError {}

// Own the server exchange even if its native form vanishes during credential publication.
pub(super) async fn finish_handoff(
    action: impl Future<Output = Result<Account, SignInError>> + Send + 'static,
) -> Result<Account, SignInError> {
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    let action = super::history_reset::track(action);
    tauri::async_runtime::spawn(action)
        .await
        .map_err(|_| SignInError::Interrupted)?
}

impl NativeAuthentication {
    /// The native form receives the account only after durable storage and local activation.
    pub async fn sign_in(
        &self,
        sessions: &AccountSessions,
        input: LoginRequest,
    ) -> Result<Account, SignInError> {
        let client = self.clone();
        let sessions = sessions.clone();
        // Closing the form must not strand a grant between issuance, saving and revocation.
        finish_handoff(async move {
            #[cfg(target_os = "ios")]
            if let Some(id) = client.password_owner {
                let _guard = crate::registry_ipc::SELECTION.lock().await;
                if !crate::password_page::current(id) {
                    return Err(SignInError::Interrupted);
                }
            }
            let grant = client
                .login(&input)
                .await
                .map_err(SignInError::Authentication)?;
            drop(input);
            client.activate_grant(&sessions, grant).await
        })
        .await
    }

    pub(super) async fn activate_grant(
        &self,
        sessions: &AccountSessions,
        grant: LoginGrant,
    ) -> Result<Account, SignInError> {
        #[cfg(any(target_os = "linux", target_os = "macos"))]
        let saved =
            super::history_reset::publish(sessions, &grant, crate::credentials::LoginHistory::KEEP)
                .await;
        #[cfg(not(any(target_os = "linux", target_os = "macos")))]
        let saved = {
            #[cfg(target_os = "ios")]
            let _selection = if let Some(id) = self.password_owner {
                let guard = crate::registry_ipc::SELECTION.lock().await;
                if !crate::password_page::current(id) {
                    drop(guard);
                    return Err(SignInError::NotSaved {
                        cause: TransportError::OperationInterrupted,
                        revocation: self.revoke(&grant).await,
                    });
                }
                Some(guard)
            } else {
                None
            };
            sessions
                .activate_verified(
                    grant.account.clone(),
                    grant.token.clone(),
                    crate::credentials::LoginHistory::KEEP,
                )
                .await
        };
        #[cfg(any(target_os = "linux", target_os = "macos"))]
        if let Err(crate::credentials::CredentialError::MissingHistoryCredential { generation }) =
            saved
        {
            return Err(SignInError::ResetRequired(
                super::history_reset::PendingReset::new(self.clone(), grant, generation),
            ));
        }
        let result = saved.map_err(Into::into);
        if let Err(cause) = result {
            return Err(SignInError::NotSaved {
                cause,
                revocation: self.revoke(&grant).await,
            });
        }
        Ok(grant.account)
    }

    pub(super) async fn revoke(&self, grant: &LoginGrant) -> Revocation {
        match self.logout(grant).await {
            Ok(()) => Revocation::Confirmed,
            Err(_) => Revocation::Unconfirmed,
        }
    }
}
