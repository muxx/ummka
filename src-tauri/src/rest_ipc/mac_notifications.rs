use super::session;
use serde::Deserialize;
use serde_json::{Value, json};
use std::ffi::{CStr, CString, c_char, c_void};
use std::sync::OnceLock;
use tauri::{AppHandle, Emitter, EventTarget, Manager, ResourceId, Runtime, Webview};
use tokio::sync::oneshot;

type Reply = extern "C" fn(*mut c_void, bool);
unsafe extern "C" {
    fn ummka_delivered_posts(
        server: *const c_char,
        user: *const c_char,
        context: *mut c_void,
        reply: extern "C" fn(*mut c_void, *const c_char),
    );
    fn ummka_install_notifications(
        open: extern "C" fn(*const c_char, *const c_char, *const c_char),
    );
    fn ummka_can_play_notification_audio(context: *mut c_void, reply: Reply);
    fn ummka_mac_badges_enabled(context: *mut c_void, reply: Reply);
    fn ummka_authorize_notifications(context: *mut c_void, reply: Reply);
    fn ummka_post_notification(json: *const c_char, context: *mut c_void, reply: Reply);
    fn ummka_clear_notifications(json: *const c_char, context: *mut c_void, reply: Reply);
}
static APP: OnceLock<AppHandle> = OnceLock::new();
pub(crate) fn install(app: &AppHandle) {
    if APP.set(app.clone()).is_ok() {
        // The delegate lives through application exit, including cold notification launches.
        unsafe {
            ummka_install_notifications(open_post);
        }
    }
}
extern "C" fn open_post(server: *const c_char, user: *const c_char, href: *const c_char) {
    let Some(app) = APP.get() else { return };
    // The delegate supplies non-null UTF-8 buffers for the duration of this call.
    let values = unsafe {
        (
            CStr::from_ptr(server).to_str(),
            CStr::from_ptr(user).to_str(),
            CStr::from_ptr(href).to_str(),
        )
    };
    let (Ok(server), Ok(user), Ok(href)) = values else {
        return;
    };
    let Ok(owner) = crate::sessions::Account::new(server, user) else {
        return;
    };
    let Ok(url) = tauri::Url::parse(href) else {
        return;
    };
    if app
        .state::<crate::channels_links::ChannelsLinks>()
        .offer_notification(&url, &owner)
        != Ok(true)
    {
        return;
    }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window
            .unminimize()
            .and_then(|()| window.show())
            .and_then(|()| window.set_focus());
    }
    let _ = app.emit_to(EventTarget::webview("main"), "channels-link-available", ());
}
extern "C" fn complete(context: *mut c_void, ok: bool) {
    // Each native completion consumes exactly one sender, even if its IPC caller has gone.
    let sender = unsafe { Box::from_raw(context.cast::<oneshot::Sender<bool>>()) };
    let _ = sender.send(ok);
}
async fn result(start: impl FnOnce(*mut c_void, Reply)) -> Result<bool, &'static str> {
    let (send, recv) = oneshot::channel::<bool>();
    start(Box::into_raw(Box::new(send)).cast(), complete);
    recv.await.map_err(|_| "notification_cancelled")
}
#[tauri::command]
pub(crate) async fn mac_has_other_login<R: Runtime>(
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
        // One registered source needs no Keychain lookup. Re-read under the writer lock for multiple installations.
        if installations()?.iter().all(|server| server == &source) {
            return Ok(false);
        }
        crate::credentials::mac_store(&app.config().identifier)?
            .has_other_login(&source, installations)
    })
    .await
    .map_err(|_| "credential_storage_unavailable")?
    .map_err(|_| "credential_storage_unavailable")
}

#[tauri::command]
pub(crate) async fn mac_can_play_notification_audio() -> Result<bool, &'static str> {
    if APP.get().is_none() {
        return Ok(false);
    }
    result(|ctx, reply| unsafe { ummka_can_play_notification_audio(ctx, reply) }).await
}
#[tauri::command]
pub(crate) async fn mac_badges_enabled() -> Result<bool, &'static str> {
    if APP.get().is_none() {
        return Ok(false);
    }
    result(|ctx, reply| unsafe { ummka_mac_badges_enabled(ctx, reply) }).await
}
#[tauri::command]
pub(crate) async fn authorize_mac_notifications() -> Result<bool, &'static str> {
    if APP.get().is_none() {
        return Ok(false);
    }
    result(|context, reply| unsafe { ummka_authorize_notifications(context, reply) }).await
}

#[tauri::command]
pub(crate) async fn delivered_mac_posts<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
) -> Result<Value, &'static str> {
    let session = session(&webview, rid).map_err(|_| "unknown_connection")?;
    let owner = session.http.account().ok_or("unsigned_connection")?;
    let server = CString::new(owner.installation()).map_err(|_| "invalid_account")?;
    let user = CString::new(owner.user_id()).map_err(|_| "invalid_account")?;
    delivered(Some((server, user))).await
}

#[tauri::command]
pub(crate) async fn delivered_mac_recipients() -> Result<Value, &'static str> {
    delivered(None).await
}

async fn delivered(recipient: Option<(CString, CString)>) -> Result<Value, &'static str> {
    if APP.get().is_none() {
        return Ok(json!([]));
    }
    let (send, receive) = oneshot::channel::<Result<Value, &'static str>>();
    extern "C" fn complete_posts(context: *mut c_void, raw: *const c_char) {
        // The native callback returns once, while its UTF-8 buffer is alive.
        let sender = unsafe {
            Box::from_raw(context.cast::<oneshot::Sender<Result<Value, &'static str>>>())
        };
        let result = if raw.is_null() {
            Err("invalid_notification_list")
        } else {
            serde_json::from_slice(unsafe { CStr::from_ptr(raw) }.to_bytes())
                .map_err(|_| "invalid_notification_list")
        };
        let _ = sender.send(result);
    }
    unsafe {
        ummka_delivered_posts(
            recipient
                .as_ref()
                .map_or(std::ptr::null(), |(server, _)| server.as_ptr()),
            recipient
                .as_ref()
                .map_or(std::ptr::null(), |(_, user)| user.as_ptr()),
            Box::into_raw(Box::new(send)).cast(),
            complete_posts,
        )
    };
    receive.await.map_err(|_| "notification_cancelled")?
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PostNotice {
    post_id: String,
    root_id: Option<String>,
    channel_id: String,
    team: String,
    title: String,
    body: String,
    sound: Option<String>,
    create_at: u64,
    clear_on_read_at: u64,
    delivery_team_id: String,
}
fn bundled_sound(sound: Option<&str>) -> &str {
    sound
        .filter(|name| {
            matches!(
                *name,
                "bing" | "crackle" | "down" | "hello" | "ripple" | "upstairs"
            )
        })
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    #[test]
    fn unavailable_saved_sounds_leave_the_banner_silent() {
        assert_eq!(super::bundled_sound(Some("starling")), "");
        assert_eq!(super::bundled_sound(Some("bing")), "bing");
        assert_eq!(super::bundled_sound(None), "");
    }
}

#[tauri::command]
pub(crate) async fn post_mac_notification<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    notice: PostNotice,
) -> Result<bool, &'static str> {
    let session = session(&webview, rid).map_err(|_| "unknown_connection")?;
    if APP.get().is_none() {
        return Ok(false);
    }
    let owner = session.http.account().ok_or("unsigned_connection")?;
    if !crate::rest::is_mattermost_id(&notice.post_id)
        || !crate::rest::is_mattermost_id(&notice.channel_id)
        || notice.team.is_empty()
        || !notice
            .team
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
    {
        return Err("invalid_notification_address");
    }
    if notice
        .root_id
        .as_deref()
        .is_some_and(|id| !crate::rest::is_mattermost_id(id))
    {
        return Err("invalid_notification_address");
    }
    let sound = bundled_sound(notice.sound.as_deref());
    let server = owner.installation();
    let user = owner.user_id();
    let href = format!(
        "{}/{}/pl/{}",
        server.trim_end_matches('/'),
        notice.team,
        notice.post_id
    );
    let id = json!([server, user, notice.post_id]).to_string();
    let group = json!([server, user, notice.channel_id]).to_string();
    let data = json!({"at":notice.create_at,"readThreshold":notice.clear_on_read_at,"root":notice.root_id.unwrap_or_default(),"team":notice.delivery_team_id,"id":id,"group":group,"server":server,"user":user,"href":href,"channel":notice.channel_id,"post":notice.post_id,"title":notice.title,"body":notice.body,"sound":sound});
    let json = CString::new(data.to_string()).map_err(|_| "invalid_notification")?;
    result(|ctx, reply| unsafe { ummka_post_notification(json.as_ptr(), ctx, reply) }).await
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ClearFilter {
    server: String,
    user: String,
    channel: Option<String>,
    post: Option<String>,
    root: Option<String>,
    through: Option<u64>,
    visited_through: Option<u64>,
    thread: Option<String>,
    threads_only: Option<bool>,
    views: Option<std::collections::BTreeMap<String, u64>>,
}
#[tauri::command]
pub(crate) async fn clear_mac_notifications(filter: ClearFilter) -> Result<bool, &'static str> {
    let ClearFilter {
        server,
        user,
        channel,
        post,
        root,
        through,
        visited_through,
        thread,
        threads_only,
        views,
    } = filter;
    crate::sessions::Account::new(&server, &user).map_err(|_| "invalid_account")?;
    if APP.get().is_none() {
        return Ok(false);
    }
    let mut filter = json!({"server":server,"user":user});
    for (key, value) in [("channel", channel), ("post", post), ("root", root)] {
        if let Some(id) = value {
            if !crate::rest::is_mattermost_id(&id) {
                return Err("invalid_notification_address");
            }
            filter[key] = Value::String(id);
        }
    }
    if let Some(thread) = thread {
        filter["thread"] = Value::String(thread);
    }
    if let Some(true) = threads_only {
        filter["threadsOnly"] = Value::Bool(true);
    }
    if let Some(views) = views {
        filter["views"] = json!(views);
    }
    if let Some(time) = through {
        filter["through"] = Value::from(time);
    }
    if let Some(time) = visited_through {
        filter["visitedThrough"] = Value::from(time);
    }
    let json = CString::new(filter.to_string()).map_err(|_| "invalid_notification")?;
    result(|ctx, reply| unsafe { ummka_clear_notifications(json.as_ptr(), ctx, reply) }).await
}
