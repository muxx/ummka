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
    #[cfg(all(target_env = "sim", feature = "ios-session-check"))]
    fn UmmkaPasswordKeyboardCheck() -> bool;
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
            )))) if error.status_code == 401
                && error.id.as_deref() == Some("api.user.login.invalid_credentials_sso") =>
            {
                (
                    "Check your login and password or try another sign-in method.",
                    "Проверьте логин и пароль или выберите другой способ входа.",
                    true,
                )
            }
            Err(PasswordFormError::SignIn(SignInError::Authentication(AuthError::Server(
                error,
            )))) if error.id.as_deref() == Some("api.user.login.inactive.app_error") => (
                "Account deactivated. Contact your administrator.",
                "Аккаунт деактивирован. Обратитесь к администратору.",
                false,
            ),
            Err(PasswordFormError::SignIn(SignInError::Authentication(AuthError::Server(
                error,
            )))) if error.id.as_deref()
                == Some("api.user.check_user_login_attempts.too_many.app_error") =>
            {
                (
                    "Account locked. Reset your password.",
                    "Аккаунт заблокирован. Сбросьте пароль.",
                    true,
                )
            }
            Err(PasswordFormError::SignIn(SignInError::Authentication(AuthError::Server(
                error,
            )))) if error.id.as_deref()
                == Some("api.user.check_user_login_attempts.too_many_ldap.app_error") =>
            {
                (
                    "Account locked. Contact your administrator.",
                    "Аккаунт заблокирован. Обратитесь к администратору.",
                    true,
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

// Use the production form and account store. Only the simulator build can
// replace the HTTP response, and only this client has the fixture installed.
#[cfg(all(target_env = "sim", feature = "ios-session-check"))]
pub(crate) async fn check<R: Runtime>(
    window: WebviewWindow<R>,
    save: bool,
) -> Result<(), OpenError> {
    use crate::{authentication::NativeAuthentication, sessions::AccountSessions};
    assert!(unsafe { UmmkaPasswordKeyboardCheck() });
    let (id, dismissed) = PAGES.reserve().map_err(|_| OpenError::Busy)?;
    let owner = Reservation(id);
    let server = "https://chat.example.org/mattermost";
    let sessions = AccountSessions::for_application("io.github.muxx.ummka.test.password".into());
    let mut client = NativeAuthentication::new(server).unwrap();
    client.fixture = Some(Arc::new(|request| {
        assert_eq!(request.url().path(), "/mattermost/api/v4/users/login");
        assert_eq!(request.method(), reqwest::Method::POST);
        let body: serde_json::Value =
            serde_json::from_slice(request.body().unwrap().as_bytes().unwrap()).unwrap();
        assert!(body["login_id"] == "boris");
        let response = tauri::http::Response::builder();
        if let Some("locked" | "directory") = body["password"].as_str() {
            let suffix = if body["password"] == "directory" {
                "_ldap"
            } else {
                ""
            };
            return response.status(401)
                .body(format!(r#"{{"id":"api.user.check_user_login_attempts.too_many{suffix}.app_error","status_code":401}}"#))
                .unwrap().into();
        }
        if body["password"] == "challenge" {
            return response
                .status(401)
                .body(r#"{"id":"mfa.validate_token.authenticate.app_error","status_code":401}"#)
                .unwrap()
                .into();
        }
        if body["password"] == "alternate" {
            return response
                .status(401)
                .body(r#"{"id":"api.user.login.invalid_credentials_sso","status_code":401}"#)
                .unwrap()
                .into();
        }
        if body["password"] == "disabled-user" {
            return response
                .status(401)
                .body(r#"{"id":"api.user.login.inactive.app_error","status_code":401}"#)
                .unwrap()
                .into();
        }
        if body["password"] == "fixture" {
            return response.status(401)
                .body(r#"{"id":"api.user.login.invalid_credentials_email_username","status_code":401}"#)
                .unwrap().into();
        }
        assert!(body["password"] == " valid ");
        response
            .header("Token", "fixture-password-token")
            .body(format!(r#"{{"id":"{}"}}"#, "b".repeat(26)))
            .unwrap()
            .into()
    }));
    let form = Arc::new(PasswordForm::new(
        client.for_password_page(id),
        sessions.clone(),
    ));
    let options = Presentation {
        server_url: server.into(),
        site_name: "Северное сияние".into(),
        login_label: "Почта или имя пользователя".into(),
        appearance: Appearance::System,
        keyboard_navigation: false,
        password_identifiers: vec![LoginIdentifier::Email, LoginIdentifier::Username],
        language: Language::Ru,
    };
    use tauri::Manager;
    let app = window.app_handle().clone();
    let result = run(window, owner, options, form, dismissed).await?;
    if save {
        assert!(
            matches!(result.outcome, Outcome::SignedIn { user_id } if user_id == "b".repeat(26))
        );
        let saved = sessions.restore(server, &"b".repeat(26)).await.unwrap();
        sessions
            .open_history(saved)
            .await
            .unwrap()
            .save_draft(&"c".repeat(26), None, None, "password draft")
            .unwrap();
    } else {
        assert!(matches!(result.outcome, Outcome::Back));
        assert!(sessions.current_account_id(server).await.unwrap().is_none());
        check_superseded(app, server, sessions).await;
    }
    Ok(())
}

// Hold a successful login response across a real registry change, then make
// sure that the only follow-up request is to revoke that exact grant.
#[cfg(all(target_env = "sim", feature = "ios-session-check"))]
async fn check_superseded<R: Runtime>(
    app: tauri::AppHandle<R>,
    server: &str,
    sessions: crate::sessions::AccountSessions,
) {
    use crate::{
        authentication::NativeAuthentication,
        registry_ipc::{connect_installation, forget_installation},
    };
    let other = "https://other.example.test";
    connect_installation(app.clone(), server.into())
        .await
        .unwrap();
    let (id, _dismissed) = PAGES.reserve().unwrap();
    let _owner = Reservation(id);
    let mut client = NativeAuthentication::new(server)
        .unwrap()
        .for_password_page(id);
    let change = app.clone();
    client.fixture = Some(Arc::new(move |request| {
        let response = tauri::http::Response::builder();
        if request.url().path() == "/mattermost/api/v4/users/logout" {
            assert!(request.headers()["authorization"] == "Bearer late-grant");
            return response.body(r#"{"status":"OK"}"#).unwrap().into();
        }
        assert_eq!(request.url().path(), "/mattermost/api/v4/users/login");
        tauri::async_runtime::block_on(connect_installation(change.clone(), other.into())).unwrap();
        response
            .header("Token", "late-grant")
            .body(format!(r#"{{"id":"{}"}}"#, "b".repeat(26)))
            .unwrap()
            .into()
    }));
    let form = PasswordForm::new(client, sessions.clone());
    assert!(matches!(
        form.submit_password("boris", "secret".into(), false).await,
        Err(PasswordFormError::SignIn(SignInError::NotSaved {
            revocation: Revocation::Confirmed,
            ..
        }))
    ));
    assert!(sessions.current_account_id(server).await.unwrap().is_none());
    forget_installation(app.clone(), other.into())
        .await
        .unwrap();
    assert!(matches!(
        form.submit_password("boris", "secret".into(), false).await,
        Err(PasswordFormError::SignIn(SignInError::Interrupted))
    ));
    forget_installation(app, server.into()).await.unwrap();
}
