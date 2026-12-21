//! Best-effort DM decoration on the Firebase worker. Never use a URL from a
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

struct Preview {
    revision: String,
    post: PortraitPost,
    // None means no verified DM. An empty image keeps its conversation settings.
    image: Option<Vec<u8>>,
}

struct Lookup {
    http: NativeHttp,
    account: Account,
    token: SessionToken,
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

    async fn portrait(&self, post: &PortraitPost, deadline: Instant) -> Option<Vec<u8>> {
        let props = post.props.as_object()?;
        let sender = post.user_id.as_str();
        let channel = post.channel_id.as_str();
        let me = self.account.user_id();
        if post.delete_at != 0
            || !matches!(post.r#type.as_str(), "" | "me")
            || sender == me
            || !is_mattermost_id(sender)
            || ["from_webhook", "override_icon_url", "override_username"]
                .iter()
                .any(|key| props.contains_key(*key))
        {
            return None;
        }
        let bytes = timeout_at(deadline, self.get("GetChannel", channel, 128 * 1024))
            .await
            .ok()??;
        let dm: PortraitChannel = serde_json::from_slice(&bytes).ok()?;
        if dm.id != channel
            || dm.r#type != "D"
            || dm.delete_at != 0
            || (dm.name != format!("{me}__{sender}") && dm.name != format!("{sender}__{me}"))
        {
            return None;
        }
        // A missing image must not make a verified DM lose its Android sound settings.
        let image = timeout_at(deadline, self.get("GetProfileImage", sender, 512 * 1024))
            .await
            .ok()
            .flatten()
            .unwrap_or_default();
        Some(image)
    }
}

fn lookup(registration: &str, post: &str, artwork: bool) -> Option<Preview> {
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
    let result = tauri::async_runtime::block_on(async {
        let budget = if artwork { 3000 } else { 500 };
        let deadline = Instant::now() + Duration::from_millis(budget);
        let bytes = timeout_at(deadline, lookup.get("GetPost", post, MAX_POST_BYTES))
            .await
            .ok()??;
        let signed: PortraitPost = serde_json::from_slice(&bytes).ok()?;
        if signed.id != post
            || !is_mattermost_id(&signed.channel_id)
            || (!signed.root_id.is_empty() && !is_mattermost_id(&signed.root_id))
        {
            return None;
        }
        let image = if artwork {
            lookup.portrait(&signed, deadline).await
        } else {
            None
        };
        Some(Preview {
            revision: revision.clone(),
            post: signed,
            image,
        })
    })?;
    current().then_some(result)
}

#[jni_mangle("muxx.ummka.PushAccounts")]
pub fn portrait<'local>(
    mut env: EnvUnowned<'local>,
    _: JObject<'local>,
    registration: JString<'local>,
    post: JString<'local>,
    artwork: bool,
) -> jni::sys::jobject {
    env.with_env(|env| {
        let id = registration.try_to_string(env)?;
        let post = post.try_to_string(env)?;
        let Some(preview) = lookup(&id, &post, artwork) else {
            return Ok::<_, jni::errors::Error>(std::ptr::null_mut());
        };
        let revision = env.new_string(preview.revision)?;
        let channel = env.new_string(preview.post.channel_id)?;
        let root = env.new_string(preview.post.root_id)?;
        let image = env.byte_array_from_slice(preview.image.as_deref().unwrap_or_default())?;
        env.new_object(
            jni_str!("muxx/ummka/PushPortrait"),
            jni_sig!((JString, JString, JString, long, boolean, [byte]) -> void),
            &[
                JValue::Object(revision.as_ref()),
                JValue::Object(channel.as_ref()),
                JValue::Object(root.as_ref()),
                JValue::Long(preview.post.create_at),
                JValue::Bool(preview.image.is_some()),
                JValue::Object(image.as_ref()),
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
