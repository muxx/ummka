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

// A later broadcast may still be outside Firebase's service queue at read time.
// Keep a small window of signed boundaries keyed by this login's sealed revision.
#[derive(serde::Deserialize)]
pub(crate) struct Receipt {
    channel: Option<String>,
    thread: Option<String>,
    through: i64,
}

struct Recent {
    revision: String,
    receipt: Receipt,
    expires: Instant,
}

static READS: std::sync::Mutex<std::collections::VecDeque<Recent>> =
    std::sync::Mutex::new(std::collections::VecDeque::new());

pub(super) fn remember(revision: &str, receipts: Vec<Receipt>) {
    let mut reads = READS.lock().unwrap();
    let expires = Instant::now() + Duration::from_secs(30);
    for receipt in receipts {
        if reads.len() >= 256 {
            reads.pop_front();
        }
        reads.push_back(Recent {
            revision: revision.to_owned(),
            receipt,
            expires,
        });
    }
}

fn recent(revision: &str, post: Option<&PortraitPost>) -> bool {
    let now = Instant::now();
    let mut reads = READS.lock().unwrap();
    reads.retain(|entry| entry.expires > now);
    reads.iter().any(|entry| {
        let r = &entry.receipt;
        entry.revision == revision
            && post.is_none_or(|post| {
                post.create_at > 0
                    && post.create_at <= r.through
                    && r.channel
                        .as_ref()
                        .is_none_or(|channel| channel == &post.channel_id)
                    && match &r.thread {
                        Some(thread) => is_mattermost_id(thread) && thread == &post.root_id,
                        None => r.channel.is_some() && post.root_id.is_empty(),
                    }
            })
    })
}

enum Outcome {
    Read,
    Direct(String, Vec<u8>),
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

    async fn portrait(
        &self,
        id: &str,
        revision: &str,
        artwork: bool,
        deadline: Instant,
    ) -> Option<Outcome> {
        let bytes = timeout_at(deadline, self.get("GetPost", id, MAX_POST_BYTES))
            .await
            .ok()??;
        let post: PortraitPost = serde_json::from_slice(&bytes).ok()?;
        if post.id != id || !is_mattermost_id(&post.channel_id) {
            return None;
        }
        if recent(revision, Some(&post)) {
            return Some(Outcome::Read);
        }
        if !artwork {
            return None;
        }
        let props = post.props.as_object()?;
        let sender = post.user_id;
        let channel = post.channel_id;
        let me = self.account.user_id();
        if post.delete_at != 0
            || !matches!(post.r#type.as_str(), "" | "me")
            || sender == me
            || !is_mattermost_id(&sender)
            || ["from_webhook", "override_icon_url", "override_username"]
                .iter()
                .any(|key| props.contains_key(*key))
        {
            return None;
        }
        let bytes = timeout_at(deadline, self.get("GetChannel", &channel, 128 * 1024))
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
        let image = timeout_at(deadline, self.get("GetProfileImage", &sender, 512 * 1024))
            .await
            .ok()
            .flatten()
            .unwrap_or_default();
        Some(Outcome::Direct(channel, image))
    }
}

fn lookup(registration: &str, post: &str, artwork: bool) -> Option<Outcome> {
    if !is_mattermost_id(post) {
        return None;
    }
    let (account, revision) = owner(registration)?;
    if !artwork && !recent(&revision, None) {
        return None;
    }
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
        lookup.portrait(post, &revision, artwork, deadline).await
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
        let (channel, bytes, read) = match lookup(&id, &post, artwork) {
            None => return Ok::<_, jni::errors::Error>(std::ptr::null_mut()),
            Some(Outcome::Read) => (String::new(), Vec::new(), true),
            Some(Outcome::Direct(channel, bytes)) => (channel, bytes, false),
        };
        let channel = env.new_string(channel)?;
        let image = env.byte_array_from_slice(&bytes)?;
        env.new_object(
            jni_str!("muxx/ummka/PushPortrait"),
            jni_sig!((JString, [byte], boolean) -> void),
            &[
                JValue::Object(channel.as_ref()),
                JValue::Object(image.as_ref()),
                JValue::Bool(read),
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
