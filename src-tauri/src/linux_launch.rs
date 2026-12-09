use crate::linux_profile::LinuxProfile;
use gtk::gio;
use gtk::prelude::*;
use std::cell::RefCell;
use std::rc::Rc;
use tauri::{App, Manager};

enum WindowState {
    Starting(Option<String>),
    Ready(gtk::ApplicationWindow),
}

impl WindowState {
    fn present(&mut self, token: String) {
        match self {
            Self::Starting(pending) => *pending = Some(token),
            Self::Ready(window) => {
                if !token.is_empty() {
                    window.set_startup_id(&token);
                }
                window.present();
            }
        }
    }
}

pub(crate) struct ProfileWindow {
    _registration: gio::Application,
    state: Rc<RefCell<WindowState>>,
}

impl ProfileWindow {
    pub fn register(app: &App, token: &str) -> Result<Option<Self>, Box<dyn std::error::Error>> {
        let profile = LinuxProfile::open(&app.config().identifier).map_err(|e| e.to_string())?;
        let name = format!("io.github.muxx.ummka.Profile.p{}", profile.key);
        let registration = gio::Application::new(Some(&name), gio::ApplicationFlags::empty());
        let present = gio::SimpleAction::new("present", Some(gtk::glib::VariantTy::STRING));
        let state = Rc::new(RefCell::new(WindowState::Starting(None)));
        let target = Rc::clone(&state);
        present.connect_activate(move |_, value| {
            if let Some(token) = value.and_then(|v| v.str()) {
                target.borrow_mut().present(token.to_owned());
            }
        });
        registration.add_action(&present);
        registration.register(gio::Cancellable::NONE)?;
        let bus = registration
            .dbus_connection()
            .ok_or("missing session bus")?;
        if registration.is_remote() {
            registration.activate_action("present", Some(&token.to_variant()));
            bus.flush_sync(gio::Cancellable::NONE)?;
            return Ok(None);
        }
        Ok(Some(Self {
            _registration: registration,
            state,
        }))
    }

    pub fn ready(&self, app: &tauri::AppHandle) {
        let window = app.get_webview_window("main").expect("missing main window");
        let window = window.gtk_window().expect("missing GTK window");
        let mut state = self.state.borrow_mut();
        if let WindowState::Starting(Some(token)) =
            std::mem::replace(&mut *state, WindowState::Ready(window))
        {
            state.present(token);
        }
    }
}
