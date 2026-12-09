use super::{DesktopService, PATH, PROBE_TIMEOUT_MS, Result, SERVICE};
use gtk::gio;
use gtk::prelude::*;

impl DesktopService {
    pub(super) fn app_audio_allowed(&self) -> Result<bool> {
        let owner = self.server()?;
        match self.service_kind(&owner)? {
            Service::Plasma => {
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
                        PROBE_TIMEOUT_MS,
                        Some(&self.probes),
                    )
                    .map_err(|_| "notification_service_unavailable")?;
                Ok(reply
                    .get::<(gtk::glib::Variant,)>()
                    .and_then(|(v,)| v.get::<bool>())
                    == Some(false))
            }
            Service::Flashback => Ok(flashback_banners_allowed()
                && settings_allow("org.gnome.desktop.sound", None, &["event-sounds"])
                && flashback_application_allows(&["enable-sound-alerts"])),
            // Other notification services own playback of the sound-file hint.
            _ => Ok(false),
        }
    }
    pub(super) fn banners_allowed(&self, owner: &str) -> Result<bool> {
        if !is_flashback_session() {
            return Ok(true);
        }
        Ok(!matches!(self.service_kind(owner)?, Service::Flashback) || flashback_banners_allowed())
    }

    fn service_kind(&self, owner: &str) -> Result<Service> {
        let info = self.call(
            owner,
            "GetServerInformation",
            None,
            "(ssss)",
            Some(&self.probes),
        )?;
        let (name, vendor, _, _) = info
            .get::<(String, String, String, String)>()
            .ok_or("invalid_notification_reply")?;
        Ok(match (name.as_str(), vendor.as_str()) {
            ("Plasma", "KDE") => Service::Plasma,
            ("Notification Daemon", "GNOME") if is_flashback_session() => Service::Flashback,
            _ => Service::Other,
        })
    }
}

enum Service {
    Plasma,
    Flashback,
    Other,
}

fn is_flashback_session() -> bool {
    std::env::var("XDG_CURRENT_DESKTOP")
        .unwrap_or_default()
        .split(':')
        .any(|name| name.eq_ignore_ascii_case("GNOME-Flashback"))
}

fn settings_allow(schema: &str, path: Option<&str>, keys: &[&str]) -> bool {
    gio::SettingsSchemaSource::default()
        .and_then(|schemas| schemas.lookup(schema, true))
        .is_some_and(|schema| {
            let settings = gio::Settings::new_full(&schema, gio::SettingsBackend::NONE, path);
            keys.iter()
                .all(|key| schema.has_key(key) && settings.boolean(key))
        })
}

fn flashback_application_allows(keys: &[&str]) -> bool {
    settings_allow(
        "org.gnome.desktop.notifications.application",
        Some("/org/gnome/desktop/notifications/application/ummka/"),
        keys,
    )
}

fn flashback_banners_allowed() -> bool {
    settings_allow("org.gnome.desktop.notifications", None, &["show-banners"])
        && flashback_application_allows(&["enable", "show-banners"])
}
