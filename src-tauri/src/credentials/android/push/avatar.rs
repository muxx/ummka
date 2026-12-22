//! Best-effort sender artwork on the Firebase worker. Never use a URL from a
//! notification or a post, or pass the account credential through JNI.
use super::{Account, CredentialStore, NativeHttp, SessionToken, Store, owner};
use crate::{
    models::{portrait_channel::PortraitChannel, portrait_post::PortraitPost},
    native_http::limited_body,
    rest::{MAX_POST_BYTES, is_mattermost_id, portrait_request},
};
use jni::{
    EnvUnowned,
    errors::ThrowRuntimeExAndDefault,
    jni_mangle, jni_sig, jni_str,
    objects::{JObject, JString, JValue},
};
use reqwest::StatusCode;
use std::time::Duration;
use tokio::time::{Instant, timeout_at};

struct Lookup {
    http: NativeHttp,
    account: Account,
    token: SessionToken,
}

enum Portrait {
    Webhook,
    Profile {
        direct_channel: Option<String>,
        image: Vec<u8>,
    },
}

impl Lookup {
    async fn get(&self, operation: &str, id: &str, limit: usize) -> Option<Vec<u8>> {
        let mut request = portrait_request(self.account.installation(), operation, id)?;
        self.token.authorize(&mut request);
        let mut response = self.http.send(request).await.ok()?;
        if response.status() != StatusCode::OK {
            return None;
        }
        limited_body(&mut response, limit).await
    }

    async fn portrait(&self, id: &str, budget: Duration) -> Option<Portrait> {
        let deadline = Instant::now() + budget;
        let bytes = timeout_at(deadline, self.get("GetPost", id, MAX_POST_BYTES))
            .await
            .ok()??;
        let post: PortraitPost = serde_json::from_slice(&bytes).ok()?;
        let props = post.props.as_object()?;
        let sender = post.user_id;
        let channel = post.channel_id;
        let me = self.account.user_id();
        if post.id != id
            || post.delete_at != 0
            || !(matches!(post.r#type.as_str(), "" | "me" | "slack_attachment")
                || post.r#type.starts_with("custom_"))
            || !is_mattermost_id(&sender)
            || !is_mattermost_id(&channel)
        {
            return None;
        }
        // Both plugins and webhooks post attachments. Only the marker identifies a webhook.
        if props.get("from_webhook").and_then(|v| v.as_str()) == Some("true") {
            return Some(Portrait::Webhook);
        }
        if sender == me
            || [
                "from_webhook",
                "override_icon_url",
                "override_icon_emoji",
                "override_username",
            ]
            .iter()
            .any(|key| props.contains_key(*key))
        {
            return None;
        }
        let bytes = timeout_at(deadline, self.get("GetChannel", &channel, 128 * 1024))
            .await
            .ok()??;
        let chat: PortraitChannel = serde_json::from_slice(&bytes).ok()?;
        if chat.id != channel || chat.delete_at != 0 {
            return None;
        }
        let direct_channel = match chat.r#type.as_str() {
            "D" if chat.name == format!("{me}__{sender}")
                || chat.name == format!("{sender}__{me}") =>
            {
                Some(channel)
            }
            "G" | "O" | "P" => None,
            _ => return None,
        };
        // A props replacement on 10.10 can erase the webhook marker before
        // delivery. Keep a verified DM's sound settings even without a photo.
        let image = if post.create_at > 0 && post.create_at == post.update_at {
            timeout_at(deadline, self.get("GetProfileImage", &sender, 512 * 1024))
                .await
                .ok()
                .flatten()
                .unwrap_or_default()
        } else {
            Vec::new()
        };
        Some(Portrait::Profile {
            direct_channel,
            image,
        })
    }
}

fn lookup(registration: &str, post: &str, budget: Duration) -> Option<Portrait> {
    if !is_mattermost_id(post) {
        return None;
    }
    let (account, revision) = owner(registration)?;
    let token = Store::for_app().ok()?.read(&account).ok()??;
    let current = || owner(registration).is_some_and(|(_, rev)| rev == revision);
    if !current() {
        return None;
    }
    let lookup = Lookup {
        http: NativeHttp::new().ok()?,
        account,
        token,
    };
    let result = tauri::async_runtime::block_on(lookup.portrait(post, budget))?;
    current().then_some(result)
}

#[jni_mangle("muxx.ummka.PushAccounts")]
pub fn portrait<'local>(
    mut env: EnvUnowned<'local>,
    _: JObject<'local>,
    registration: JString<'local>,
    post: JString<'local>,
    budget_ms: jni::sys::jlong,
) -> jni::sys::jobject {
    env.with_env(|env| {
        let id = registration.try_to_string(env)?;
        let post = post.try_to_string(env)?;
        let budget = Duration::from_millis(budget_ms.clamp(0, 3000) as u64);
        let Some(portrait) = lookup(&id, &post, budget) else {
            return Ok::<_, jni::errors::Error>(std::ptr::null_mut());
        };
        let (direct, bytes, webhook) = match portrait {
            Portrait::Webhook => (None, vec![], true),
            Portrait::Profile {
                direct_channel,
                image,
            } => (direct_channel, image, false),
        };
        let channel = match direct {
            Some(id) => JObject::from(env.new_string(id)?),
            None => JObject::null(),
        };
        let image = env.byte_array_from_slice(&bytes)?;
        env.new_object(
            jni_str!("muxx/ummka/PushPortrait"),
            jni_sig!((JString, [byte], boolean) -> void),
            &[
                JValue::Object(&channel),
                JValue::Object(image.as_ref()),
                JValue::Bool(webhook),
            ],
        )
        .map(|object| object.into_raw())
    })
    .resolve::<ThrowRuntimeExAndDefault>()
}

// A dismissed notification may still have a cached shortcut. Recover after
// process death even when the notification manager has no cards to enumerate.
#[jni_mangle("muxx.ummka.PushAccounts")]
pub fn registrations<'local>(mut env: EnvUnowned<'local>, _: JObject<'local>) -> jni::sys::jstring {
    env.with_env(|env| {
        let ids = Store::for_app().and_then(|store| {
            let db = store.connect()?;
            let mut query = db.prepare("SELECT push_id FROM sessions WHERE push_id IS NOT NULL")?;
            Ok(query
                .query_map([], |r| r.get::<_, String>(0))?
                .collect::<Result<Vec<_>, _>>()?)
        });
        match ids {
            Ok(ids) => env.new_string(ids.join(",")).map(|s| s.into_raw()),
            Err(_) => Ok(std::ptr::null_mut()),
        }
    })
    .resolve::<ThrowRuntimeExAndDefault>()
}
