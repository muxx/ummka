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

fn luminance(color: &gtk::gdk::RGBA) -> f64 {
    fn linear(channel: f64) -> f64 {
        if channel <= 0.04045 {
            channel / 12.92
        } else {
            ((channel + 0.055) / 1.055).powf(2.4)
        }
    }
    0.2126 * linear(color.red()) + 0.7152 * linear(color.green()) + 0.0722 * linear(color.blue())
}

fn contrast(a: f64, b: f64) -> f64 {
    (a.max(b) + 0.05) / (a.min(b) + 0.05)
}

// Sample a vertical strip through the control's straight edge and fill. GTK
// paints gradients, borders and inset shadows on top of the actual card color.
fn painted_column(style: &gtk::StyleContext, state: gtk::StateFlags, card: &gdk::RGBA) -> Vec<f64> {
    use gtk::cairo::{Context, Format, ImageSurface};
    let surface = ImageSurface::create(Format::ARgb32, 96, 40).unwrap();
    let cr = Context::new(&surface).unwrap();
    cr.set_source_rgb(card.red(), card.green(), card.blue());
    cr.paint().unwrap();
    style.save();
    style.set_state(state);
    gtk::render_background(style, &cr, 0., 0., 96., 40.);
    gtk::render_frame(style, &cr, 0., 0., 96., 40.);
    style.restore();
    let column = gdk::pixbuf_get_from_surface(&surface, 48, 0, 1, 40).unwrap();
    let bytes = column.read_pixel_bytes();
    bytes
        .chunks(column.rowstride() as usize)
        .map(|p| {
            let v = |i: usize| f64::from(p[i]) / 255.;
            luminance(&gdk::RGBA::new(v(0), v(1), v(2), 1.))
        })
        .collect()
}

async fn check_controls(page: &Page, entry: &Entry, card: &gdk::RGBA) {
    assert!(entry.is_focus());
    let style = page.root.style_context();
    let focused = gtk::StateFlags::FOCUSED;
    let window = page
        .root
        .toplevel()
        .unwrap()
        .downcast::<gtk::Window>()
        .unwrap();
    let surface = window.window().unwrap();
    surface.focus(gtk::current_event_time());
    surface.display().sync();
    let send = |args: &[&str]| {
        assert!(
            std::process::Command::new("xdotool")
                .args(args)
                .status()
                .unwrap()
                .success()
        );
    };
    send(&["key", "Tab", "shift+Tab"]);
    until(|| entry.is_focus() && style.has_class("keyboard-navigation")).await;
    let (x, y) = entry
        .translate_coordinates(
            &window,
            entry.allocated_width() / 2,
            entry.allocated_height() / 2,
        )
        .unwrap();
    let (x, y) = surface.root_coords(x, y);
    send(&["mousemove", &x.to_string(), &y.to_string(), "click", "1"]);
    until(|| entry.is_focus() && !style.has_class("keyboard-navigation")).await;
    let plain = painted_column(&entry.style_context(), focused, card);
    send(&["key", "shift+Tab"]);
    until(|| style.has_class("keyboard-navigation")).await;
    entry.grab_focus();
    let ring = painted_column(&entry.style_context(), focused, card);
    assert_ne!(
        plain[..5],
        ring[..5],
        "pointer focus must hide the keyboard ring"
    );
    let back = page.back.style_context();
    for state in [
        gtk::StateFlags::PRELIGHT,
        gtk::StateFlags::ACTIVE,
        gtk::StateFlags::FOCUSED,
    ] {
        let artwork = gdk::RGBA::new(0.20, 0.44, 0.47, 1.);
        let fill = painted_column(&back, state, &artwork);
        assert!(
            contrast(luminance(&back.color(state)), fill[20]) >= 3.,
            "Back icon has insufficient contrast in {state:?}"
        );
        if state == gtk::StateFlags::FOCUSED {
            assert!(
                fill[..5]
                    .windows(2)
                    .any(|line| line.iter().all(|pixel| contrast(*pixel, fill[20]) >= 3.)),
                "Back has no two-pixel keyboard focus ring"
            );
        }
    }
    for widget in [
        entry.upcast_ref::<gtk::Widget>(),
        page.password.upcast_ref(),
        page.submit.upcast_ref(),
        page.cancel.upcast_ref(),
    ] {
        for (state, thickness) in [(gtk::StateFlags::NORMAL, 1), (gtk::StateFlags::FOCUSED, 2)] {
            let pixels = painted_column(&widget.style_context(), state, card);
            assert!(
                pixels[..5]
                    .windows(thickness)
                    .any(|line| line
                        .iter()
                        .all(|pixel| contrast(*pixel, luminance(card)) >= 3.
                            && contrast(*pixel, pixels[20]) >= 3.)),
                "{} has no contrasting {thickness}-pixel edge in {state:?}",
                widget.type_().name()
            );
        }
    }
    let fill = painted_column(&page.submit.style_context(), gtk::StateFlags::NORMAL, card);
    for (busy, label) in [(false, &page.idle), (true, &page.progress)] {
        page.set_busy(busy);
        let text = luminance(&label.style_context().color(label.state_flags()));
        assert!(
            fill[12..28]
                .iter()
                .all(|background| contrast(text, *background) >= 4.5),
            "submit label has insufficient contrast (busy={busy})"
        );
    }
    page.set_busy(false);
}

fn check_label_contrast(widget: &gtk::Widget, background: f64) -> usize {
    let style = widget.style_context();
    if style.has_class("password-detail") || style.has_class("password-error") {
        let color = style.color(gtk::StateFlags::NORMAL);
        assert_eq!(color.alpha(), 1.0);
        assert_eq!(
            style
                .style_property_for_state("opacity", gtk::StateFlags::NORMAL)
                .get::<f64>()
                .unwrap(),
            1.0
        );
        let foreground = luminance(&color);
        let ratio = contrast(foreground, background);
        assert!(
            ratio >= 4.5,
            "native sign-in text contrast was {ratio:.2}:1"
        );
        return 1;
    }
    widget.downcast_ref::<gtk::Container>().map_or(0, |parent| {
        parent
            .children()
            .iter()
            .map(|child| check_label_contrast(child, background))
            .sum()
    })
}

#[test]
#[ignore = "owns the GTK main context; run by make check-linux in a disposable display"]
fn maps_password_and_code_at_full_width_without_resizing() {
    gtk::init().unwrap();
    gtk::Settings::default()
        .unwrap()
        .set_gtk_enable_animations(false);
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
        use LoginIdentifier::{Email, Ldap, Username};
        for (appearance, desktop_theme, high_contrast, ids, purpose) in [
            (
                Appearance::Dark,
                "Raleigh",
                false,
                vec![Email],
                gtk::InputPurpose::Email,
            ),
            (
                Appearance::Light,
                "Adwaita",
                false,
                vec![Email, Username],
                gtk::InputPurpose::Email,
            ),
            (
                Appearance::System,
                "Adwaita",
                false,
                vec![Username],
                gtk::InputPurpose::FreeForm,
            ),
            (
                Appearance::System,
                "HighContrast",
                true,
                vec![Email, Ldap],
                gtk::InputPurpose::FreeForm,
            ),
        ] {
            let system_theme = matches!(appearance, Appearance::System);
            let settings = gtk::Settings::default().unwrap();
            settings.set_gtk_theme_name(Some(desktop_theme));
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
                    initial_login: None,
                    initial_message: None,
                    login_label: "Email or username".into(),
                    language: Language::En,
                    password_identifiers: ids,
                    appearance,
                    high_contrast,
                    keyboard_navigation: false,
                },
                form,
                &window,
            )
            .ok()
            .unwrap();
            assert_eq!(page.login.input_purpose(), purpose);
            assert!(
                page.login
                    .input_hints()
                    .contains(gtk::InputHints::NO_SPELLCHECK)
            );
            // The preview package supplies the SVG decoder used by the GTK artwork.
            assert!(
                gtk::gdk_pixbuf::Pixbuf::from_resource("/ummka/entry/lockup-small.svg").is_ok()
            );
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
                        if system_theme {
                            dark
                        } else {
                            matches!(appearance, Appearance::Dark)
                        }
                    );
                    assert_eq!(entry.text(), value);
                    assert!(entry.is_focus());
                }
            };
            page.login.set_text("sample");
            changes_theme(&page.login);
            let card_bg = page
                .title
                .style_context()
                .lookup_color("theme_bg_color")
                .unwrap();
            assert_eq!(
                check_label_contrast(page.root.upcast_ref(), luminance(&card_bg)),
                6
            );
            let panel = page.title.parent().unwrap().downcast::<GtkBox>().unwrap();
            let address = panel
                .children()
                .into_iter()
                .filter_map(|w| w.downcast::<Label>().ok())
                .find(|label| label.style_context().has_class("password-detail"))
                .unwrap();
            assert_eq!(address.text(), "https://chat.example.test/team");
            check_controls(&page, &page.login, &card_bg).await;
            if matches!(appearance, Appearance::Dark) {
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
            assert!(page.login.is_focus());
            assert!(page.login.selection_bounds().is_none());
            let relations = page.login.accessible().unwrap().ref_relation_set().unwrap();
            let description = relations
                .relation_by_type(atk::RelationType::DescribedBy)
                .unwrap();
            assert!(
                description
                    .target()
                    .contains(&page.error.accessible().unwrap())
            );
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
            check_controls(&page, &page.code, &card_bg).await;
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
