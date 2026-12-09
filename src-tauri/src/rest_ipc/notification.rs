use super::session;
use crate::sessions::Account;
use serde::{Deserialize, Serialize};
use tauri::{Manager, ResourceId, Runtime, Webview};

#[derive(Deserialize, Serialize)]
pub(super) struct DeliveryMark {
    pub(super) run: String,
    pub(super) sequence: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PostNotice {
    pub(super) delivery: Option<DeliveryMark>,
    pub(super) post_id: String,
    pub(super) root_id: Option<String>,
    pub(super) channel_id: String,
    pub(super) team: String,
    pub(super) title: String,
    pub(super) body: String,
    pub(super) sound: Option<String>,
    pub(super) create_at: u64,
    pub(super) clear_on_read_at: u64,
    pub(super) delivery_team_id: String,
}

impl PostNotice {
    pub(super) fn href(&self, owner: &Account) -> Result<String, &'static str> {
        if !crate::rest::is_mattermost_id(&self.post_id)
            || !crate::rest::is_mattermost_id(&self.channel_id)
            || self.team.is_empty()
            || !self
                .team
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
        {
            return Err("invalid_notification_address");
        }
        if self
            .root_id
            .as_deref()
            .is_some_and(|id| !crate::rest::is_mattermost_id(id))
        {
            return Err("invalid_notification_address");
        }
        Ok(format!(
            "{}/{}/pl/{}",
            owner.installation().trim_end_matches('/'),
            self.team,
            self.post_id
        ))
    }
}

pub(super) fn signed_owner<R: Runtime>(
    webview: &Webview<R>,
    rid: ResourceId,
) -> Result<Account, &'static str> {
    let source = session(webview, rid).map_err(|_| "unknown_connection")?;
    source.http.account().cloned().ok_or("unsigned_connection")
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ClearFilter {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) delivered_through: Option<DeliveryMark>,
    pub(super) server: String,
    pub(super) user: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) channel: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) post: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) root: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) through: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) visited_through: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) thread: Option<String>,
    #[serde(skip_serializing_if = "without_threads_filter")]
    pub(super) threads_only: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) views: Option<std::collections::BTreeMap<String, u64>>,
}

fn without_threads_filter(value: &Option<bool>) -> bool {
    *value != Some(true)
}

impl ClearFilter {
    pub(super) fn validate(&self) -> Result<(), &'static str> {
        Account::new(&self.server, &self.user).map_err(|_| "invalid_account")?;
        for id in [&self.channel, &self.post, &self.root]
            .into_iter()
            .flatten()
        {
            if !crate::rest::is_mattermost_id(id) {
                return Err("invalid_notification_address");
            }
        }
        Ok(())
    }
}

#[tauri::command]
pub(crate) async fn desktop_has_other_login<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
) -> Result<bool, &'static str> {
    let current = session(&webview, rid).map_err(|_| "unknown_connection")?;
    let source = current
        .http
        .account()
        .ok_or("unsigned_connection")?
        .installation()
        .to_owned();
    let app = webview.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let installations = || {
            crate::registry_ipc::saved_selection(&app)
                .map(|selection| selection.installations)
                .map_err(|_| crate::credentials::CredentialError::StorageUnavailable)
        };
        // One registered source needs no credential lookup. Re-read under the writer lock for multiple installations.
        if installations()?.iter().all(|server| server == &source) {
            return Ok(false);
        }
        crate::credentials::has_other_login(&app.config().identifier, &source, installations)
    })
    .await
    .map_err(|_| "credential_storage_unavailable")?
    .map_err(|_| "credential_storage_unavailable")
}

pub(super) fn bundled_sound(sound: Option<&str>) -> Option<&str> {
    sound.filter(|name| {
        matches!(
            *name,
            "bing" | "crackle" | "down" | "hello" | "ripple" | "upstairs"
        )
    })
}

#[cfg(test)]
mod tests {
    #[test]
    fn unavailable_saved_sounds_leave_the_banner_silent() {
        assert_eq!(super::bundled_sound(Some("starling")), None);
        assert_eq!(super::bundled_sound(Some("bing")), Some("bing"));
        assert_eq!(super::bundled_sound(None), None);
    }
}
