//! UIKit owns the controls. Passwords only cross the in-process boundary to PasswordForm.
use super::{
    Appearance, Language, LoginIdentifier, OpenError, Outcome, PAGES, PasswordForm, Presentation,
    PresentationResult, Reservation,
};
use crate::authentication::{
    AuthError, Revocation, SignInError,
    form::{PasswordFormError, PasswordResult, PasswordStage},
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
    fn UmmkaPasswordStep(id: &NSString, code: bool, message: &NSString, rejected: bool);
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
    Code(String),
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
            let action = RcBlock::new(
                move |login: *mut NSString, password: *mut NSString, code: *mut NSString| {
                    // UIKit lends these strings only during the call. All nil means Back.
                    let value = match unsafe { (login.as_ref(), password.as_ref(), code.as_ref()) }
                    {
                        (Some(login), Some(password), None) => {
                            Action::Submit(login.to_string(), password.to_string())
                        }
                        (None, None, Some(token)) => Action::Code(token.to_string()),
                        _ => Action::Back,
                    };
                    let _ = sender.try_send(value);
                },
            );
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

impl<R: Runtime> Page<R> {
    fn show(&self, code: bool, message: &'static str, rejected: bool) -> Result<(), OpenError> {
        let id = self.owner.0;
        self.window
            .run_on_main_thread(move || unsafe {
                UmmkaPasswordStep(
                    &NSString::from_str(&id.to_string()),
                    code,
                    &NSString::from_str(message),
                    rejected,
                );
            })
            .map_err(|_| OpenError::Unavailable)
    }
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
            _ = &mut dismissed => {
                form.cancel();
                break Outcome::Back;
            },
            item = actions.recv() => item.ok_or(OpenError::Unavailable)?,
        };
        // Finish any exchange even if the owner reloads during persistence.
        let result = match action {
            Action::Submit(login, password) => {
                form.submit_password(&login, password, ldap_only).await
            }
            Action::Code(token) => form.submit_code(&token).await,
            Action::Back if form.back() => {
                page.show(false, "", false)?;
                continue;
            }
            Action::Back => {
                form.cancel();
                break Outcome::Back;
            }
        };
        let (en, ru, rejected) = match result {
            Ok(PasswordResult::SignedIn(account)) => {
                break Outcome::SignedIn {
                    user_id: account.user_id().to_owned(),
                };
            }
            Ok(PasswordResult::SecondFactorRequired) => ("", "", false),
            Err(PasswordFormError::InvalidCode) => {
                ("Enter six digits.", "Введите шесть цифр.", false)
            }
            Err(PasswordFormError::RejectedCode) => (
                "Incorrect code. Enter a new code from your authenticator.",
                "Неверный код. Введите новый из приложения.",
                true,
            ),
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
            Err(PasswordFormError::SignIn(SignInError::Authentication(AuthError::Server(
                error,
            )))) if error.status_code >= 500 || error.status_code == 429 => (
                "The server is busy. Try again.",
                "Сервер занят. Попробуйте ещё раз.",
                false,
            ),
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
        page.show(
            form.stage() == PasswordStage::SecondFactor,
            message,
            rejected,
        )?;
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
    stage: &str,
) -> Result<(), OpenError> {
    use crate::{authentication::NativeAuthentication, sessions::AccountSessions};
    assert!(unsafe { UmmkaPasswordKeyboardCheck() });
    let server = "https://chat.example.org/mattermost";
    use crate::registry_ipc::{connect_installation, forget_installation};
    use tauri::Manager;
    let app = window.app_handle().clone();
    if stage == "password-switch" {
        connect_installation(app.clone(), server.into())
            .await
            .unwrap();
    }
    let (id, dismissed) = PAGES.reserve().map_err(|_| OpenError::Busy)?;
    let owner = Reservation(id);
    let sessions = AccountSessions::for_application("io.github.muxx.ummka.test.password".into());
    let mut client = NativeAuthentication::new(server).unwrap();
    use std::sync::atomic::{AtomicBool, Ordering};
    let busy = AtomicBool::new(true);
    client.fixture = Some(Arc::new(move |request| {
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
            return Ok(response.status(401)
                .body(format!(r#"{{"id":"api.user.check_user_login_attempts.too_many{suffix}.app_error","status_code":401}}"#))
                .unwrap().into());
        }
        if body["password"] == "alternate" {
            return Ok(response
                .status(401)
                .body(r#"{"id":"api.user.login.invalid_credentials_sso","status_code":401}"#)
                .unwrap()
                .into());
        }
        if body["password"] == "disabled-user" {
            return Ok(response
                .status(401)
                .body(r#"{"id":"api.user.login.inactive.app_error","status_code":401}"#)
                .unwrap()
                .into());
        }
        if body["password"] == "fixture" {
            return Ok(response.status(401)
                .body(r#"{"id":"api.user.login.invalid_credentials_email_username","status_code":401}"#)
                .unwrap().into());
        }
        assert!(body["password"] == " valid ");
        match body["token"].as_str() {
            None => {
                return Ok(response
                    .status(400)
                    .body(r#"{"id":"mfa.validate_token.authenticate.app_error","status_code":400}"#)
                    .unwrap()
                    .into());
            }
            Some("246810") if busy.swap(false, Ordering::Relaxed) => {
                return Err(crate::native_http::TransportError::Network);
            }
            Some("456789") if busy.swap(false, Ordering::Relaxed) => {
                return Ok(response.status(503).body("{}").unwrap().into());
            }
            Some("123456" | "456789") => {
                return Ok(response
                    .status(401)
                    .body(
                        r#"{"id":"api.user.check_user_mfa.bad_code.app_error","status_code":401}"#,
                    )
                    .unwrap()
                    .into());
            }
            Some("987654") => {
                return Ok(response.status(401)
                    .body(r#"{"id":"api.user.login.invalid_credentials_email_username","status_code":401}"#)
                    .unwrap().into());
            }
            Some("246810") => (),
            _ => panic!("unexpected code in simulator fixture"),
        }
        Ok(response
            .header("Token", "fixture-password-token")
            .body(format!(r#"{{"id":"{}"}}"#, "b".repeat(26)))
            .unwrap()
            .into())
    }));
    let form = Arc::new(PasswordForm::new(
        client.for_password_page(id),
        sessions.clone(),
    ));
    let options = |server: &str| Presentation {
        server_url: server.into(),
        site_name: "Северное сияние".into(),
        login_label: "Почта или имя пользователя".into(),
        appearance: Appearance::System,
        keyboard_navigation: false,
        password_identifiers: vec![LoginIdentifier::Email, LoginIdentifier::Username],
        language: Language::Ru,
    };
    if stage == "password-switch" {
        let signal =
            crate::ios_session_check::BrowserSignal::new(c"app.ummka.check.switch").unwrap();
        let reopen =
            crate::ios_session_check::BrowserSignal::new(c"app.ummka.check.reopen").unwrap();
        let other = "https://other.example.test";
        let change = async {
            signal.wait().await.unwrap();
            assert_eq!(form.stage(), PasswordStage::SecondFactor);
            connect_installation(app.clone(), other.into())
                .await
                .unwrap();
        };
        let (result, ()) = tokio::join!(
            run(window, owner, options(server), form.clone(), dismissed),
            change
        );
        assert!(matches!(result?.outcome, Outcome::Back));
        assert_eq!(form.stage(), PasswordStage::Cancelled);
        assert_eq!(
            form.submit_code("246810").await,
            Err(PasswordFormError::Unavailable)
        );
        // Enter through the command that checks the selected installation and
        // creates its own client. The simulator rejects any inherited request.
        // The dismissal runs on the main queue. Wait until XCTest observes it
        // before presenting the new installation's password method.
        reopen.wait().await.unwrap();
        let result = super::present_password_sign_in(
            app.get_webview_window("main").unwrap().as_ref().clone(),
            Presentation {
                site_name: "Юг".into(),
                login_label: "Почта".into(),
                password_identifiers: vec![LoginIdentifier::Email],
                ..options(other)
            },
            tauri::ipc::Channel::new(|_| Ok(())),
        )
        .await?;
        assert!(matches!(result.outcome, Outcome::Back));
        assert!(!crate::ios_session_check::UNEXPECTED_AUTH.load(Ordering::SeqCst));
        for base in [other, server] {
            assert!(sessions.current_account_id(base).await.unwrap().is_none());
            forget_installation(app.clone(), base.into()).await.unwrap();
        }
        return Ok(());
    }
    let result = run(window, owner, options(server), form, dismissed).await?;
    if stage == "password-login" {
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
            return Ok(response.body(r#"{"status":"OK"}"#).unwrap().into());
        }
        assert_eq!(request.url().path(), "/mattermost/api/v4/users/login");
        tauri::async_runtime::block_on(connect_installation(change.clone(), other.into())).unwrap();
        Ok(response
            .header("Token", "late-grant")
            .body(format!(r#"{{"id":"{}"}}"#, "b".repeat(26)))
            .unwrap()
            .into())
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
