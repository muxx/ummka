use reqwest::{Client, ClientBuilder, Request, Response, StatusCode};
use std::{fmt, sync::Arc};

#[cfg(target_os = "android")]
mod android;
#[cfg(all(feature = "native-http-check", any(test, target_os = "android")))]
mod checks;

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum TransportError {
    InvalidInstallation,
    InvalidAccount,
    InvalidSession,
    SessionUnavailable,
    OperationInterrupted,
    CredentialStorageUnavailable,
    HistoryStorageUnavailable,
    InvalidStoredCredential,
    InstallationAccountConflict,
    OutsideInstallation,
    OperationDenied,
    RangeUnsupported,
    Redirect,
    CleartextDenied,
    Network,
}

impl fmt::Display for TransportError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::InvalidInstallation => "Invalid canonical Mattermost server URL",
            Self::InvalidAccount => "Invalid Mattermost account ID",
            Self::InvalidSession => "Invalid Mattermost session credential",
            Self::OperationInterrupted => "The native operation was interrupted",
            Self::SessionUnavailable => "The Mattermost account session is unavailable",
            Self::HistoryStorageUnavailable => "Local history storage is unavailable",
            Self::CredentialStorageUnavailable => "The platform credential store is unavailable",
            Self::InstallationAccountConflict => "Sign out of the current Mattermost account first",
            Self::InvalidStoredCredential => "Invalid stored Mattermost credential",
            Self::OutsideInstallation => "REST target is outside the selected installation",
            Self::RangeUnsupported => "Server returned a whole response to a range request",
            Self::OperationDenied => "REST operation is not allowed",
            Self::Redirect => "HTTP redirect refused",
            Self::CleartextDenied => "Cleartext HTTP is disabled",
            Self::Network => "HTTP exchange failed",
        })
    }
}

impl std::error::Error for TransportError {}

/// Read only a complete document within the caller's budget, including chunked bodies.
pub(crate) async fn limited_body(response: &mut Response, limit: usize) -> Option<Vec<u8>> {
    bounded_body(response, limit).await.ok()
}

pub(crate) enum BoundedBodyError {
    TooLarge,
    Network,
}

pub(crate) async fn bounded_body(
    response: &mut Response,
    limit: usize,
) -> Result<Vec<u8>, BoundedBodyError> {
    if response
        .content_length()
        .is_some_and(|len| len > limit as u64)
    {
        return Err(BoundedBodyError::TooLarge);
    }
    let mut document = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| BoundedBodyError::Network)?
    {
        if chunk.len() > limit - document.len() {
            return Err(BoundedBodyError::TooLarge);
        }
        let required = document.len() + chunk.len();
        if required > document.capacity() {
            // Geometric growth must also stay within the caller's byte budget.
            let next = required
                .max(document.capacity().saturating_mul(2))
                .min(limit);
            document.reserve_exact(next - document.len());
        }
        document.extend_from_slice(&chunk);
    }
    Ok(document)
}

/// A connection pool shared by requests for one Mattermost installation.
#[derive(Clone)]
pub struct NativeHttp {
    rest: Client,
    configure: Arc<dyn Fn(ClientBuilder) -> ClientBuilder + Send + Sync>,
}

impl NativeHttp {
    pub fn new() -> Result<Self, TransportError> {
        #[cfg(target_os = "android")]
        if android::ALLOW_APP_CLEARTEXT.get().is_none() {
            return Err(TransportError::Network);
        }
        Self::with_policy(|builder| builder)
    }

    pub(crate) fn with_policy(
        configure: impl Fn(ClientBuilder) -> ClientBuilder + Send + Sync + 'static,
    ) -> Result<Self, TransportError> {
        Ok(Self {
            rest: Self::build(configure(Client::builder()))?,
            configure: Arc::new(configure),
        })
    }

    fn build(builder: ClientBuilder) -> Result<Client, TransportError> {
        builder
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .build()
            .map_err(|_| TransportError::Network)
    }

    pub(crate) fn prepare(&self, request: Request) -> reqwest::RequestBuilder {
        reqwest::RequestBuilder::from_parts(self.rest.clone(), request)
    }

    /// An upgraded HTTP/1.1 connection leaves the pool. Negotiate that protocol
    /// at TLS setup while retaining the installation's normal client policy.
    pub(crate) fn prepare_websocket(
        &self,
        request: Request,
    ) -> Result<reqwest::RequestBuilder, TransportError> {
        let client = Self::build((self.configure)(Client::builder()).http1_only())?;
        Ok(reqwest::RequestBuilder::from_parts(client, request))
    }

    /// The caller owns the response stream. Dropping it cancels a pending body read.
    pub async fn send(&self, request: Request) -> Result<Response, TransportError> {
        #[cfg(target_os = "android")]
        if request.url().scheme() == "http" {
            android::check_cleartext(request.url().host_str().ok_or(TransportError::Network)?)?;
        }
        #[cfg(all(target_os = "ios", target_env = "sim", feature = "ios-session-check"))]
        match std::env::var("UMMKA_IOS_SESSION_CHECK").as_deref() {
            Ok("password-method") => return crate::ios_session_check::profile(&request),
            Ok("files") => return crate::rest_ipc::ios_files::response(&request),
            _ => {}
        }
        let response = self
            .rest
            .execute(request)
            .await
            .map_err(|_| TransportError::Network)?;
        match response.status() {
            StatusCode::MOVED_PERMANENTLY
            | StatusCode::FOUND
            | StatusCode::SEE_OTHER
            | StatusCode::TEMPORARY_REDIRECT
            | StatusCode::PERMANENT_REDIRECT => Err(TransportError::Redirect),
            _ => Ok(response),
        }
    }
}
