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
    let app = gtk::Application::builder()
        .application_id("app.ummka.PasswordPageCheck")
        .build();
    app.register(None::<&gtk::gio::Cancellable>).unwrap();
    let window = gtk::ApplicationWindow::builder()
        .application(&app)
        .default_width(540)
        .default_height(620)
        .build();
    let client = NativeAuthentication::new("https://chat.example.test/team").unwrap();
    let form = Arc::new(PasswordForm::new(
        client,
        using(Arc::new(TestVault::default())),
    ));
    let context = glib::MainContext::default();
    window.show();
    context.block_on(async {
        until(|| window.is_mapped() && window.allocated_width() == 540).await;
        let page = Page::new(
            Presentation {
                server_url: "https://chat.example.test/team".into(),
                site_name: "Test".into(),
                login_label: "Email or username".into(),
                language: Language::En,
                ldap_only: false,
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
        page.login.set_text("sample");
        page.password.set_text("sample");
        page.stage(true);
        until(|| page.code.is_mapped() && page.code.allocated_width() == 404).await;
        assert!(page.password.text().is_empty());
        assert!(!page.password.is_mapped());
        assert!(page.code.is_focus());
        page.code.set_text("1234567");
        page.stage(false);
        until(|| page.password.is_mapped()).await;
        assert!(page.password.is_focus());
        assert!(page.code.text().is_empty());
        assert_eq!(page.login.text().as_str(), "sample");
        page.cancel.clicked();
        assert!(matches!(presented.await.unwrap(), Ok(Outcome::Cancelled)));
    });
    window.close();
}
