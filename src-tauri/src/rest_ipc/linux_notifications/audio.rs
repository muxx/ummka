use super::{Center, PATH, Result, SERVICE};
use gtk::gio;
use gtk::prelude::*;

impl Center {
    pub(super) fn app_audio_allowed(&self) -> Result<bool> {
        let owner = self.server()?;
        let info = self.call(&owner, "GetServerInformation", None, "(ssss)")?;
        let (name, vendor, _, _) = info
            .get::<(String, String, String, String)>()
            .ok_or("invalid_notification_reply")?;
        match (name.as_str(), vendor.as_str()) {
            ("Plasma", "KDE") => {
                let reply = self
                    .bus
                    .call_sync(
                        Some(&owner),
                        PATH,
                        "org.freedesktop.DBus.Properties",
                        "Get",
                        Some(&(SERVICE, "Inhibited").to_variant()),
                        None,
                        gio::DBusCallFlags::NO_AUTO_START,
                        -1,
                        gio::Cancellable::NONE,
                    )
                    .map_err(|_| "notification_service_unavailable")?;
                Ok(reply
                    .get::<(gtk::glib::Variant,)>()
                    .and_then(|(v,)| v.get::<bool>())
                    == Some(false))
            }
            ("Notification Daemon", "GNOME") => Ok(flashback_audio_allowed()),
            // Other notification services own playback of the sound-file hint.
            _ => Ok(false),
        }
    }
}

fn flashback_audio_allowed() -> bool {
    if !std::env::var("XDG_CURRENT_DESKTOP")
        .unwrap_or_default()
        .split(':')
        .any(|name| name.eq_ignore_ascii_case("GNOME-Flashback"))
    {
        return false;
    }
    let Some(schemas) = gio::SettingsSchemaSource::default() else {
        return false;
    };
    let allowed = |schema: &str, path: Option<&str>, keys: &[&str]| {
        schemas.lookup(schema, true).is_some_and(|schema| {
            let settings = gio::Settings::new_full(&schema, gio::SettingsBackend::NONE, path);
            keys.iter()
                .all(|key| schema.has_key(key) && settings.boolean(key))
        })
    };
    allowed("org.gnome.desktop.sound", None, &["event-sounds"])
        && allowed("org.gnome.desktop.notifications", None, &["show-banners"])
        && allowed(
            "org.gnome.desktop.notifications.application",
            Some("/org/gnome/desktop/notifications/application/ummka/"),
            &["enable", "enable-sound-alerts", "show-banners"],
        )
}
