use super::*;
use crate::{
    authentication::NativeAuthentication,
    sessions::fixture::{TestVault, using},
};
use std::time::{Duration, Instant};

async fn until(condition: impl Fn() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(8);
    while !condition() {
        assert!(
            Instant::now() < deadline,
            "GTK did not finish allocating the visible form"
        );
        glib::timeout_future(Duration::from_millis(16)).await;
    }
}

#[test]
#[ignore = "owns the GTK main context; run by make check-linux in a disposable display"]
fn maps_password_and_code_at_full_width_without_resizing() {
    gtk::init().unwrap();
    // A light desktop theme with no dark variant must still allow explicit dark mode.
    gtk::Settings::default()
        .unwrap()
        .set_gtk_theme_name(Some("Raleigh"));
    let app = gtk::Application::builder()
        .application_id("app.ummka.PasswordPageCheck")
        .build();
    app.register(None::<&gtk::gio::Cancellable>).unwrap();
    let window = gtk::ApplicationWindow::builder()
        .application(&app)
        .default_width(540)
        .default_height(620)
        .build();
    let context = glib::MainContext::default();
    window.show();
    context.block_on(async {
        until(|| window.is_mapped() && window.allocated_width() == 540).await;
        for system_theme in [false, true] {
            let settings = gtk::Settings::default().unwrap();
            settings.set_gtk_application_prefer_dark_theme(false);
            let client = NativeAuthentication::new("https://chat.example.test/team").unwrap();
            let form = Arc::new(PasswordForm::new(
                client,
                using(Arc::new(TestVault::default())),
            ));
            let page = Page::new(
                Presentation {
                    server_url: "https://chat.example.test/team".into(),
                    site_name: "Test".into(),
                    login_label: "Email or username".into(),
                    language: Language::En,
                    ldap_only: false,
                    appearance: if system_theme {
                        Appearance::Light
                    } else {
                        Appearance::Dark
                    },
                    system_theme,
                    high_contrast: false,
                },
                form,
                &window,
            )
            .ok()
            .unwrap();
            window.add(&page.root);
            let presented = context.spawn_local({
                let page = page.clone();
                async move { page.present().await }
            });
            until(|| page.login.is_mapped() && page.login.allocated_width() == 404).await;
            let changes_theme = |entry: &Entry| {
                let value = entry.text();
                for dark in [true, false] {
                    settings.set_gtk_application_prefer_dark_theme(dark);
                    assert_eq!(
                        page.root.style_context().has_class("night"),
                        dark || !system_theme
                    );
                    assert_eq!(entry.text(), value);
                    assert!(entry.is_focus());
                }
            };
            page.login.set_text("sample");
            changes_theme(&page.login);
            if !system_theme {
                let bg = page
                    .login
                    .style_context()
                    .lookup_color("theme_bg_color")
                    .unwrap();
                assert!(
                    bg.red() < 0.5,
                    "the native page should follow the selected dark appearance"
                );
                let foreground = page.title.style_context().color(gtk::StateFlags::NORMAL);
                assert!(
                    foreground.red() > 0.7,
                    "the heading must remain readable on the dark card"
                );
            }
            page.failed(PasswordFormError::MissingPassword, false);
            assert!(page.password_error.is_visible());
            assert!(!page.error.is_visible());
            let rejection = |id: &str, message: &str| {
                PasswordFormError::SignIn(SignInError::Authentication(AuthError::Server(
                    crate::app_error::PublicError {
                        status_code: 401,
                        id: Some(id.into()),
                        message: Some(message.into()),
                        request_id: None,
                    },
                )))
            };
            page.failed(
                rejection(
                    "api.user.login.invalid_credentials_email_username",
                    "server message",
                ),
                false,
            );
            assert_eq!(page.error.text().as_str(), "Incorrect login or password.");
            assert!(!page.password_error.is_visible());
            page.failed(
                rejection("api.user.login.not_verified.app_error", "server message"),
                false,
            );
            assert!(page.error.text().starts_with("Verify your email"));
            page.failed(
                rejection(
                    "api.user.check_user_login_attempts.too_many.app_error",
                    "Account locked",
                ),
                false,
            );
            assert_eq!(page.error.text().as_str(), "Account locked");
            page.login.set_text("sample");
            page.password.set_text("sample");
            page.stage(true);
            until(|| page.code.is_mapped() && page.code.allocated_width() == 404).await;
            assert!(page.password.text().is_empty());
            assert!(!page.password.is_mapped());
            assert!(page.code.is_focus());
            page.code.set_text("1234567");
            changes_theme(&page.code);
            page.stage(false);
            until(|| page.password.is_mapped()).await;
            assert!(page.password.is_focus());
            assert!(page.code.text().is_empty());
            assert_eq!(page.login.text().as_str(), "sample");
            page.cancel.clicked();
            assert!(matches!(presented.await.unwrap(), Ok(Outcome::Cancelled)));
            window.remove(&page.root);
        }
    });
    window.close();
}
