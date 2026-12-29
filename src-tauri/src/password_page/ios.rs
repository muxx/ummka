//! UIKit owns the controls. Passwords only cross the in-process boundary to PasswordForm.
use super::{
    Appearance, Language, LoginIdentifier, OpenError, Outcome, PAGES, PasswordForm, Presentation,
    PresentationResult, Reservation,
};
use crate::authentication::{
    AuthError, Revocation, SignInError,
    form::{PasswordFormError, PasswordResult},
};
use block2::RcBlock;
use objc2_foundation::{MainThreadMarker, NSString};
use std::{ffi::c_void, sync::Arc};
use tauri::{Runtime, WebviewWindow};
use tokio::sync::{mpsc, oneshot};
use uuid::Uuid;

// PasswordView.m. Called on the main queue only. UIKit copies the block
// and strings before returning, and releases them on dismissal.
unsafe extern "C" {
    fn UmmkaOpenPassword(
        view: *mut c_void,
        id: &NSString,
        server: &NSString,
        site: &NSString,
        label: &NSString,
        russian: bool,
        appearance: i32,
        submit: *const c_void,
    ) -> bool;
    fn UmmkaPasswordError(id: &NSString, message: &NSString, select: bool);
    fn UmmkaClosePassword(id: &NSString);
}

struct Page<R: Runtime> {
    window: WebviewWindow<R>,
    owner: Reservation,
}

impl<R: Runtime> Drop for Page<R> {
    fn drop(&mut self) {
        let id = self.owner.0;
        let _ = self.window.run_on_main_thread(move || unsafe {
            UmmkaClosePassword(&NSString::from_str(&id.to_string()));
        });
    }
}

enum Action {
    Back,
    Submit(String, String),
}

fn open<R: Runtime>(
    window: &WebviewWindow<R>,
    id: Uuid,
    options: Presentation,
    sender: mpsc::Sender<Action>,
) -> Result<(), OpenError> {
    window
        .with_webview(move |webview| {
            if MainThreadMarker::new().is_none() || PAGES.waiting() != Some(id) {
                return;
            }
            let action = RcBlock::new(move |login: *mut NSString, password: *mut NSString| {
                // UIKit lends these strings only during the call. A nil pair means Back.
                let value = match unsafe { (login.as_ref(), password.as_ref()) } {
                    (Some(login), Some(password)) => {
                        Action::Submit(login.to_string(), password.to_string())
                    }
                    _ => Action::Back,
                };
                let _ = sender.try_send(value);
            });
            let style = match options.appearance {
                Appearance::System => 0,
                Appearance::Light => 1,
                Appearance::Dark => 2,
            };
            // The WKWebView is borrowed for this call. Failure drops the only
            // sender so the pending IPC receives Unavailable.
            unsafe {
                UmmkaOpenPassword(
                    webview.inner().cast(),
                    &NSString::from_str(&id.to_string()),
                    &NSString::from_str(&options.server_url),
                    &NSString::from_str(&options.site_name),
                    &NSString::from_str(&options.login_label),
                    matches!(options.language, Language::Ru),
                    style,
                    RcBlock::as_ptr(&action).cast(),
                );
            }
        })
        .map_err(|_| OpenError::Unavailable)
}

pub(super) async fn run<R: Runtime>(
    window: WebviewWindow<R>,
    owner: Reservation,
    options: Presentation,
    form: Arc<PasswordForm>,
    mut dismissed: oneshot::Receiver<Result<(), crate::system_presentation::PresentationError>>,
) -> Result<PresentationResult, OpenError> {
    let language = options.language;
    let ldap_only = matches!(
        options.password_identifiers.as_slice(),
        [LoginIdentifier::Ldap]
    );
    let keyboard_navigation = options.keyboard_navigation;
    let (sender, mut actions) = mpsc::channel(1);
    let id = owner.0;
    let page = Page { window, owner };
    open(&page.window, id, options, sender)?;
    let outcome = loop {
        let action = tokio::select! {
            biased;
            _ = &mut dismissed => Action::Back,
            item = actions.recv() => item.ok_or(OpenError::Unavailable)?,
        };
        let Action::Submit(login, password) = action else {
            form.cancel();
            break Outcome::Back;
        };
        // Do not drop a pending exchange on a page reload. The native
        // account must finish saving or revoke the issued session.
        let result = form.submit_password(&login, password, ldap_only).await;
        let (en, ru, select) = match result {
            Ok(PasswordResult::SignedIn(account)) => {
                break Outcome::SignedIn {
                    user_id: account.user_id().to_owned(),
                };
            }
            Ok(PasswordResult::SecondFactorRequired) => {
                form.back();
                (
                    "This account needs a code. Code entry is not available yet.",
                    "Для входа нужен код. Ввод кода пока недоступен.",
                    false,
                )
            }
            Err(PasswordFormError::SignIn(SignInError::Authentication(AuthError::Server(
                error,
            )))) if matches!(
                (error.status_code, error.id.as_deref()),
                (
                    401,
                    Some(
                        "api.user.login.invalid_credentials_email_username"
                            | "api.user.login.invalid_credentials_username"
                            | "api.user.login.invalid_credentials_email"
                            | "api.user.login.invalid_credentials_sso"
                    )
                )
            ) =>
            {
                (
                    "Check your login and password.",
                    "Проверьте логин и пароль.",
                    true,
                )
            }
            Err(PasswordFormError::SignIn(SignInError::Authentication(AuthError::Server(
                error,
            )))) if error.status_code == 401
                && error.id.as_deref() == Some("api.user.login.not_verified.app_error") =>
            {
                (
                    "Verify your email address and try again.",
                    "Подтвердите адрес почты и повторите вход.",
                    false,
                )
            }
            Err(PasswordFormError::SignIn(SignInError::Authentication(AuthError::Transport(
                _,
            )))) => (
                "Check your connection and try again.",
                "Проверьте связь и повторите вход.",
                false,
            ),
            Err(PasswordFormError::SignIn(SignInError::NotSaved {
                revocation: Revocation::Confirmed,
                ..
            })) => (
                "Couldn’t save the account. The session was closed.",
                "Не удалось сохранить вход. Сессия закрыта.",
                false,
            ),
            Err(PasswordFormError::SignIn(SignInError::NotSaved { .. })) => (
                "Couldn’t save the account. Check your active sessions in Mattermost.",
                "Не удалось сохранить вход. Проверьте активные сессии в Mattermost.",
                false,
            ),
            Err(_) => (
                "Couldn’t sign in. Try again.",
                "Не удалось войти. Попробуйте ещё раз.",
                false,
            ),
        };
        let message = match language {
            Language::En => en,
            Language::Ru => ru,
        };
        page.window
            .run_on_main_thread(move || unsafe {
                UmmkaPasswordError(
                    &NSString::from_str(&id.to_string()),
                    &NSString::from_str(message),
                    select,
                );
            })
            .map_err(|_| OpenError::Unavailable)?;
    };
    Ok(PresentationResult {
        outcome,
        keyboard_navigation,
    })
}

// Only the isolated simulator app can use this synthetic response. Never
// grant a session or send the UI fixture's input to a network endpoint.
#[cfg(all(target_env = "sim", feature = "ios-session-check"))]
pub(crate) async fn check<R: Runtime>(window: WebviewWindow<R>) -> Result<(), OpenError> {
    let (id, _dismissed) = PAGES.reserve().map_err(|_| OpenError::Busy)?;
    let page = Page {
        window,
        owner: Reservation(id),
    };
    let (tx, mut rx) = mpsc::channel(1);
    let options = Presentation {
        server_url: "https://chat.example.org/mattermost".into(),
        site_name: "Северное сияние".into(),
        login_label: "Почта или имя пользователя".into(),
        appearance: Appearance::System,
        keyboard_navigation: false,
        password_identifiers: vec![LoginIdentifier::Email, LoginIdentifier::Username],
        language: Language::Ru,
    };
    open(&page.window, id, options, tx)?;
    if !matches!(rx.recv().await, Some(Action::Submit(login, password)) if login == "boris" && password == "fixture")
    {
        return Err(OpenError::Unavailable);
    }
    page.window
        .run_on_main_thread(move || unsafe {
            UmmkaPasswordError(
                &NSString::from_str(&id.to_string()),
                &NSString::from_str("Проверьте логин и пароль."),
                true,
            );
        })
        .map_err(|_| OpenError::Unavailable)?;
    if !matches!(rx.recv().await, Some(Action::Back)) {
        return Err(OpenError::Unavailable);
    }
    Ok(())
}
