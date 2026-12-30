//! Mattermost's credential-bearing exchanges are available only to the native host.
use crate::app_error;
pub use crate::app_error::PublicError;
use crate::models::LoginRequest;
use crate::native_http::NativeHttp;
use crate::rest::TransportError;
use crate::sessions::{Account, SessionToken, contains_secret, validate_installation};
use reqwest::{Method, Request, Response, StatusCode, header};
use serde::{Deserialize, de::DeserializeOwned};
use std::{fmt, sync::LazyLock, time::Duration};

const AUTH_REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_AUTH_RESPONSE_BYTES: usize = 1024 * 1024;

pub mod browser;
#[cfg(all(feature = "native-http-check", any(test, target_os = "android")))]
pub(crate) mod checks;
pub mod form;
#[cfg(any(target_os = "linux", target_os = "macos"))]
pub mod history_reset;
mod sign_in;
mod sign_out;
pub mod system_browser;
pub use sign_in::{Revocation, SignInError};
pub use sign_out::SignOut;

#[derive(Debug, Eq, PartialEq)]
pub enum AuthError {
    Transport(TransportError),
    Server(PublicError),
    InvalidResponse,
}

impl fmt::Display for AuthError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Transport(error) => error.fmt(f),
            Self::Server(error) => write!(
                f,
                "Mattermost authentication returned HTTP {}",
                error.status_code
            ),
            Self::InvalidResponse => f.write_str("Invalid Mattermost authentication response"),
        }
    }
}

impl std::error::Error for AuthError {}

impl From<TransportError> for AuthError {
    fn from(error: TransportError) -> Self {
        Self::Transport(error)
    }
}

pub struct LoginGrant {
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    username: Option<String>,
    account: Account,
    token: SessionToken,
}

impl LoginGrant {
    pub fn account(&self) -> &Account {
        &self.account
    }
}

#[derive(Deserialize, Eq, PartialEq)]
enum Operation {
    Login,
    Logout,
}

#[derive(Deserialize)]
struct Route<'a> {
    id: Operation,
    path: &'a str,
    method: &'a str,
}

static ROUTES: LazyLock<[Route<'static>; 2]> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../contracts/mattermost/native-auth.json"))
        .expect("the verified native authentication catalog must be valid")
});

#[derive(Clone)]
pub struct NativeAuthentication {
    base: String,
    http: NativeHttp,
    #[cfg(target_os = "ios")]
    password_owner: Option<uuid::Uuid>,
    #[cfg(all(target_os = "ios", target_env = "sim", feature = "ios-session-check"))]
    pub(crate) fixture: Option<crate::ios_session_check::AuthFixture>,
}

impl NativeAuthentication {
    #[cfg(target_os = "ios")]
    pub(crate) fn for_password_page(mut self, id: uuid::Uuid) -> Self {
        self.password_owner = Some(id);
        self
    }

    pub fn new(base: &str) -> Result<Self, TransportError> {
        Self::with_client(base, NativeHttp::new)
    }

    pub(crate) fn with_client(
        base: &str,
        client: impl FnOnce() -> Result<NativeHttp, TransportError>,
    ) -> Result<Self, TransportError> {
        validate_installation(base)?;
        Ok(Self {
            base: base.into(),
            http: client()?,
            #[cfg(target_os = "ios")]
            password_owner: None,
            #[cfg(all(target_os = "ios", target_env = "sim", feature = "ios-session-check"))]
            fixture: None,
        })
    }

    fn request(&self, operation: Operation) -> Request {
        let route = ROUTES
            .iter()
            .find(|route| route.id == operation)
            .expect("missing native authentication operation");
        let method = Method::from_bytes(route.method.as_bytes()).expect("verified HTTP method");
        self.request_at(method, route.path)
    }

    fn request_at(&self, method: Method, path: &str) -> Request {
        let url = format!("{}{path}", self.base)
            .parse()
            .expect("canonical installation and verified route");
        let mut request = Request::new(method, url);
        *request.timeout_mut() = Some(AUTH_REQUEST_TIMEOUT);
        request
    }

    pub async fn login(&self, input: &LoginRequest) -> Result<LoginGrant, AuthError> {
        let mut request = self.request(Operation::Login);
        request.headers_mut().insert(
            header::CONTENT_TYPE,
            header::HeaderValue::from_static("application/json"),
        );
        *request.body_mut() = Some(
            serde_json::to_vec(input)
                .expect("login input contains only optional strings")
                .into(),
        );
        let response = self
            .send(request, |bytes| {
                [&input.password, &input.token]
                    .into_iter()
                    .flatten()
                    .any(|field| field.appears_in(bytes))
            })
            .await?;
        let mut values = response.headers().get_all("token").iter();
        let token = values
            .next()
            .and_then(|v| v.to_str().ok())
            .and_then(|v| SessionToken::new(v).ok())
            .ok_or(AuthError::InvalidResponse)?;
        if values.next().is_some() {
            return Err(AuthError::InvalidResponse);
        }
        let identity = self.read_grant(response, token.clone());
        self.identify_issued_session(&token, identity).await
    }

    // The verified login response or the active system browser attempt selects the installation.
    // Once we have its token, quitting can revoke it even if the identity body never arrives.
    async fn identify_issued_session(
        &self,
        _token: &SessionToken,
        identity: impl Future<Output = Result<LoginGrant, AuthError>>,
    ) -> Result<LoginGrant, AuthError> {
        #[cfg(any(target_os = "linux", target_os = "macos"))]
        {
            if let Some(result) = history_reset::until_exit(identity).await {
                return result;
            }
            self.logout_token(_token).await?;
            Err(TransportError::SessionUnavailable.into())
        }
        #[cfg(not(any(target_os = "linux", target_os = "macos")))]
        identity.await
    }

    async fn read_grant(
        &self,
        response: Response,
        token: SessionToken,
    ) -> Result<LoginGrant, AuthError> {
        #[derive(Deserialize)]
        struct Identity {
            id: String,
            #[cfg(any(target_os = "linux", target_os = "macos"))]
            username: Option<String>,
        }

        let identity: Identity = body(response).await?;
        let account =
            Account::new(&self.base, &identity.id).map_err(|_| AuthError::InvalidResponse)?;
        Ok(LoginGrant {
            account,
            token,
            #[cfg(any(target_os = "linux", target_os = "macos"))]
            username: identity.username,
        })
    }

    pub async fn logout(&self, grant: &LoginGrant) -> Result<(), AuthError> {
        self.logout_session(&grant.account, &grant.token).await
    }

    async fn logout_session(
        &self,
        account: &Account,
        token: &SessionToken,
    ) -> Result<(), AuthError> {
        if account.installation() != self.base {
            return Err(TransportError::OutsideInstallation.into());
        }
        self.logout_token(token).await
    }

    async fn logout_token(&self, token: &SessionToken) -> Result<(), AuthError> {
        #[derive(Deserialize)]
        struct Acknowledgment {
            status: String,
        }

        let mut request = self.request(Operation::Logout);
        token.authorize(&mut request);
        let response = self.send(request, |bytes| token.appears_in(bytes)).await?;
        let result: Acknowledgment = body(response).await?;
        if result.status != "OK" {
            return Err(AuthError::InvalidResponse);
        }
        Ok(())
    }

    async fn send(
        &self,
        request: Request,
        sensitive: impl Fn(&[u8]) -> bool,
    ) -> Result<Response, AuthError> {
        #[cfg(all(target_os = "ios", target_env = "sim", feature = "ios-session-check"))]
        let mut response = if let Some(send) = self.fixture.clone() {
            tauri::async_runtime::spawn_blocking(move || send(request))
                .await
                .unwrap()?
        } else {
            if std::env::var("UMMKA_IOS_SESSION_CHECK").as_deref() == Ok("password-switch") {
                crate::ios_session_check::UNEXPECTED_AUTH
                    .store(true, std::sync::atomic::Ordering::SeqCst);
                return Err(TransportError::Network.into());
            }
            self.http.send(request).await?
        };
        #[cfg(not(all(target_os = "ios", target_env = "sim", feature = "ios-session-check")))]
        let mut response = self.http.send(request).await?;
        let status = response.status();
        if status.is_client_error() || status.is_server_error() {
            let returned: Vec<_> = response
                .headers()
                .get_all("token")
                .iter()
                .cloned()
                .collect();
            let error = app_error::read(&mut response, |bytes| {
                sensitive(bytes)
                    || returned
                        .iter()
                        .any(|v| contains_secret(bytes, v.as_bytes()))
            })
            .await;
            return Err(AuthError::Server(error));
        }
        if status != StatusCode::OK {
            return Err(AuthError::InvalidResponse);
        }
        Ok(response)
    }
}

async fn body<T: DeserializeOwned>(mut response: Response) -> Result<T, AuthError> {
    let bytes = crate::native_http::limited_body(&mut response, MAX_AUTH_RESPONSE_BYTES)
        .await
        .ok_or(AuthError::InvalidResponse)?;
    serde_json::from_slice(&bytes).map_err(|_| AuthError::InvalidResponse)
}
