use super::notification::{ClearFilter, PostNotice, bundled_sound, signed_owner};
use super::session;
use serde_json::{Value, json};
use std::ffi::{CStr, CString, c_char, c_void};
use std::sync::OnceLock;
use tauri::{AppHandle, Manager, ResourceId, Runtime, Webview};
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
    crate::channels_links::open_notification(app, server, user, href, || {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window
                .unminimize()
                .and_then(|()| window.show())
                .and_then(|()| window.set_focus());
        }
    });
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
    let owner = signed_owner(&webview, rid)?;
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
    let href = notice.href(owner)?;
    let sound = bundled_sound(notice.sound.as_deref()).unwrap_or_default();
    let server = owner.installation();
    let user = owner.user_id();
    let id = json!([server, user, notice.post_id]).to_string();
    let group = json!([server, user, notice.channel_id]).to_string();
    let data = json!({"delivery":notice.delivery,"at":notice.create_at,"readThreshold":notice.clear_on_read_at,"root":notice.root_id.unwrap_or_default(),"team":notice.delivery_team_id,"id":id,"group":group,"server":server,"user":user,"href":href,"channel":notice.channel_id,"post":notice.post_id,"title":notice.title,"body":notice.body,"sound":sound});
    let json = CString::new(data.to_string()).map_err(|_| "invalid_notification")?;
    result(|ctx, reply| unsafe { ummka_post_notification(json.as_ptr(), ctx, reply) }).await
}
#[tauri::command]
pub(crate) async fn clear_mac_notifications(filter: ClearFilter) -> Result<bool, &'static str> {
    filter.validate()?;
    if APP.get().is_none() {
        return Ok(false);
    }
    let json = CString::new(serde_json::to_string(&filter).map_err(|_| "invalid_notification")?)
        .map_err(|_| "invalid_notification")?;
    result(|ctx, reply| unsafe { ummka_clear_notifications(json.as_ptr(), ctx, reply) }).await
}
