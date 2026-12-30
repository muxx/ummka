//! Browser callbacks belong to a native presentation, including its cancellation and lifetime.
use super::{SignInError, browser::BrowserSignIn};
use crate::sessions::{Account, AccountSessions};
pub use crate::system_presentation::PresentationError;
use crate::system_presentation::Presentations;
use tauri::{AppHandle, Runtime, WebviewWindow};
use tokio::sync::oneshot;
use uuid::Uuid;

#[cfg(target_os = "android")]
mod android;
#[cfg(all(feature = "webview-check", target_os = "android"))]
pub(crate) mod android_check;
#[cfg(any(target_os = "macos", target_os = "ios"))]
mod apple;
#[cfg(all(feature = "webview-check", target_os = "macos"))]
pub(crate) mod checks;
#[cfg(target_os = "linux")]
mod linux;

#[derive(Debug, Eq, PartialEq)]
pub enum SystemSignInError {
    Browser(PresentationError),
    SignIn(SignInError),
}

type Returned = Result<String, PresentationError>;

static PRESENTATION: Presentations<String> = Presentations::new();

struct Owner<R: Runtime> {
    app: AppHandle<R>,
    id: Uuid,
}

impl<R: Runtime> Drop for Owner<R> {
    fn drop(&mut self) {
        if PRESENTATION.release(self.id) {
            dismiss(&self.app, self.id);
        }
    }
}

fn dismiss<R: Runtime>(_app: &AppHandle<R>, _id: Uuid) {
    #[cfg(target_os = "linux")]
    linux::dismiss(_app, _id);
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    apple::dismiss(_app, _id);
    #[cfg(target_os = "android")]
    android::dismiss(_app, _id);
}

pub(crate) fn cancel<R: Runtime>(app: &AppHandle<R>, id: Uuid) -> bool {
    let cancelled = PRESENTATION.deliver(id, Err(PresentationError::Cancelled));
    if cancelled {
        dismiss(app, id);
    }
    cancelled
}

pub(crate) fn owner_closed<R: Runtime>(app: &AppHandle<R>) {
    if let Some(id) = PRESENTATION.waiting() {
        cancel(app, id);
    }
}

impl BrowserSignIn {
    /// The caller supplies a native window and a verified installation-bound attempt.
    pub(crate) async fn sign_in_using_system_browser<R: Runtime>(
        self,
        window: &WebviewWindow<R>,
        sessions: &AccountSessions,
        language: crate::entry_language::Language,
        on_reserved: impl FnOnce(Uuid) -> Result<(), PresentationError>,
        on_returned: impl FnOnce() + Send + 'static,
    ) -> Result<Account, SystemSignInError> {
        let url = self.browser_url();
        let (owner, receive) = reserve(window, on_reserved).map_err(SystemSignInError::Browser)?;
        #[cfg(target_os = "linux")]
        let receive = linux::while_checking(receive, self.check_linux_gitlab()).await?;
        #[cfg(not(target_os = "linux"))]
        let _ = language;
        let handoff = tauri::async_runtime::spawn(self.receive_callback(
            sessions.clone(),
            receive,
            on_returned,
        ));
        if let Err(error) = open(
            window,
            owner.id,
            url,
            #[cfg(target_os = "linux")]
            language,
        )
        .await
        {
            PRESENTATION.deliver(owner.id, Err(error));
        }
        handoff
            .await
            .map_err(|_| SystemSignInError::SignIn(SignInError::Interrupted))?
    }

    // Register the consumer before the platform is allowed to deliver a grant.
    pub(crate) fn receive_callback(
        self,
        sessions: AccountSessions,
        receive: oneshot::Receiver<Returned>,
        on_returned: impl FnOnce() + Send + 'static,
    ) -> impl Future<Output = Result<Account, SystemSignInError>> + Send + 'static {
        let action = async move {
            #[cfg(any(target_os = "linux", target_os = "macos"))]
            let received = tokio::select! {
                biased;
                received = receive => received,
                _ = super::history_reset::exiting() => return Err(SystemSignInError::Browser(PresentationError::Cancelled)),
            };
            #[cfg(not(any(target_os = "linux", target_os = "macos")))]
            let received = receive.await;
            let callback = received
                .unwrap_or(Err(PresentationError::Unavailable))
                .map_err(SystemSignInError::Browser)?;
            on_returned();
            self.complete(&sessions, callback)
                .await
                .map_err(SystemSignInError::SignIn)
        };
        #[cfg(any(target_os = "linux", target_os = "macos"))]
        let action = super::history_reset::track(action);
        action
    }
}

fn reserve<R: Runtime>(
    window: &WebviewWindow<R>,
    on_reserved: impl FnOnce(Uuid) -> Result<(), PresentationError>,
) -> Result<(Owner<R>, oneshot::Receiver<Returned>), PresentationError> {
    use tauri::Manager;
    let (id, receive) = PRESENTATION.reserve()?;
    let owner = Owner {
        app: window.app_handle().clone(),
        id,
    };
    on_reserved(id)?;
    Ok((owner, receive))
}

#[cfg(any(
    all(
        feature = "webview-check",
        any(target_os = "android", target_os = "macos")
    ),
    all(target_os = "ios", target_env = "sim", feature = "ios-session-check")
))]
async fn begin<R: Runtime>(
    window: &WebviewWindow<R>,
    url: reqwest::Url,
    on_reserved: impl FnOnce(Uuid) -> Result<(), PresentationError>,
) -> Result<(Owner<R>, oneshot::Receiver<Returned>), PresentationError> {
    let (owner, receive) = reserve(window, on_reserved)?;
    open(window, owner.id, url).await?;
    Ok((owner, receive))
}

#[cfg(any(target_os = "macos", target_os = "ios"))]
use apple::open;

#[cfg(target_os = "android")]
use android::open;

#[cfg(target_os = "linux")]
use linux::open;

#[cfg(not(any(
    target_os = "macos",
    target_os = "ios",
    target_os = "android",
    target_os = "linux"
)))]
async fn open<R: Runtime>(
    _window: &WebviewWindow<R>,
    _id: Uuid,
    _url: reqwest::Url,
) -> Result<(), PresentationError> {
    Err(PresentationError::Unsupported)
}

#[cfg(all(target_os = "ios", target_env = "sim", feature = "ios-session-check"))]
pub(crate) async fn check_ios<R: Runtime>(
    window: WebviewWindow<R>,
) -> Result<(), PresentationError> {
    use crate::authentication::{NativeAuthentication, browser::BrowserProvider};
    use tauri::Manager;
    // Only the isolated simulator build listens for these two XCTest signals.
    // Wait for observed UI transitions instead of guessing animation durations.
    use crate::ios_session_check::BrowserSignal;
    let visible = BrowserSignal::new(c"app.ummka.check.visible")?;
    let gone = BrowserSignal::new(c"app.ummka.check.gone")?;
    let attempt = BrowserSignIn::new(
        NativeAuthentication::new("https://127.0.0.1").unwrap(),
        BrowserProvider::GitLab,
    );
    let url = attempt.browser_url();
    let (owner, result) = begin(&window, url.clone(), |_| Ok(())).await?;
    if !matches!(
        begin(&window, url, |_| Ok(())).await,
        Err(PresentationError::Busy)
    ) {
        return Err(PresentationError::Unavailable);
    }
    visible.wait().await?;
    owner_closed(window.app_handle());
    if !matches!(result.await, Ok(Err(PresentationError::Cancelled))) {
        return Err(PresentationError::Unavailable);
    }
    drop(owner);
    gone.wait().await?;
    let (next, result) = begin(&window, attempt.browser_url(), |_| Ok(())).await?;
    apple::replay_first(&window, next.id).await?;
    // Only cancellation by the system consent button may finish this attempt.
    match result.await {
        Ok(Err(PresentationError::Cancelled)) => Ok(()),
        _ => Err(PresentationError::Unavailable),
    }
}

#[cfg(all(target_os = "ios", target_env = "sim", feature = "ios-session-check"))]
pub(crate) async fn check_saved_return(sessions: &AccountSessions) {
    use super::{
        NativeAuthentication,
        browser::{BrowserProvider, CALLBACK},
    };
    // Stub only the HTTP response. Use the same handoff, identity parsing,
    // activation and Keychain as a system session. No live GitLab is needed.
    let mut client = NativeAuthentication::new("https://ios.example.test/chat").unwrap();
    client.fixture = Some(std::sync::Arc::new(|request| {
        assert_eq!(request.method(), reqwest::Method::GET);
        assert_eq!(
            request.url().as_str(),
            "https://ios.example.test/chat/api/v4/users/me"
        );
        assert!(request.headers()[reqwest::header::AUTHORIZATION] == "Bearer fixture-one");
        Ok(tauri::http::Response::new(format!(r#"{{"id":"{}"}}"#, "u".repeat(26))).into())
    }));
    let attempt = BrowserSignIn::new(client, BrowserProvider::GitLab);
    let (send, receive) = oneshot::channel();
    let (signal, returned) = oneshot::channel();
    let handoff =
        attempt.receive_callback(sessions.clone(), receive, move || signal.send(()).unwrap());
    let callback = format!(
        "{CALLBACK}?MMAUTHTOKEN=fixture-one&MMCSRF=fixture-csrf&srv=https://ios.example.test/chat"
    );
    assert!(send.send(Ok(callback)).is_ok());
    let account = handoff.await.unwrap();
    returned.await.unwrap();
    assert_eq!(account.user_id(), "u".repeat(26));
    assert_eq!(account.installation(), "https://ios.example.test/chat");
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::authentication::{AuthError, NativeAuthentication, browser::BrowserProvider};

    #[tokio::test]
    async fn only_a_return_moves_the_page_to_verification_and_it_does_not_imply_success() {
        for cancelled in [true, false] {
            let attempt = BrowserSignIn::new(
                NativeAuthentication::new("https://chat.example.test/team").unwrap(),
                BrowserProvider::GitLab,
            );
            let sessions = AccountSessions::with_store(|| panic!("must not reach storage"));
            let (send, receive) = oneshot::channel();
            let (notify, mut progress) = oneshot::channel();
            let pending =
                attempt.receive_callback(sessions, receive, move || notify.send(()).unwrap());
            if cancelled {
                send.send(Err(PresentationError::Cancelled)).unwrap();
                assert!(matches!(
                    pending.await,
                    Err(SystemSignInError::Browser(PresentationError::Cancelled))
                ));
                assert_eq!(
                    progress.try_recv(),
                    Err(oneshot::error::TryRecvError::Closed)
                );
            } else {
                send.send(Ok("invalid".to_owned())).unwrap();
                assert!(matches!(
                    pending.await,
                    Err(SystemSignInError::SignIn(SignInError::Authentication(
                        AuthError::InvalidResponse
                    )))
                ));
                assert_eq!(progress.try_recv(), Ok(()));
            }
        }
    }
}
