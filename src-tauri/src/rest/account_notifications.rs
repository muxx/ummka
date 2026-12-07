//! Own-account notification writes. Mattermost replaces the complete string map.
use super::{RestConnection, TransportError};
use crate::{native_http::limited_body, sessions::SessionToken};
use reqwest::{Method, Request, StatusCode, Url, header::CONTENT_TYPE};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Deserialize)]
#[serde(
    tag = "kind",
    content = "value",
    rename_all = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum NotificationChange {
    Desktop(Level),
    Push(Level),
    DesktopThreads(bool),
    PushThreads(bool),
    Channel(bool),
    Sound(Sound),
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Level {
    All,
    Mention,
    None,
}

#[derive(Debug, Deserialize)]
pub(crate) enum Sound {
    Off,
    Bing,
    Crackle,
    Down,
    Hello,
    Ripple,
    Upstairs,
}

type Properties = BTreeMap<String, String>;

impl NotificationChange {
    fn apply(self, props: &mut Properties) {
        use NotificationChange::*;
        let level = |level| match level {
            Level::All => "all",
            Level::Mention => "mention",
            Level::None => "none",
        };
        let threads = |all| if all { "all" } else { "mention" };
        let (key, value) = match self {
            Desktop(v) => ("desktop", level(v)),
            Push(v) => ("push", level(v)),
            DesktopThreads(v) => ("desktop_threads", threads(v)),
            PushThreads(v) => ("push_threads", threads(v)),
            Channel(v) => ("channel", if v { "true" } else { "false" }),
            Sound(sound) => {
                let melody = match sound {
                    self::Sound::Off => None,
                    self::Sound::Bing => Some("Bing"),
                    self::Sound::Crackle => Some("Crackle"),
                    self::Sound::Down => Some("Down"),
                    self::Sound::Hello => Some("Hello"),
                    self::Sound::Ripple => Some("Ripple"),
                    self::Sound::Upstairs => Some("Upstairs"),
                };
                if let Some(name) = melody {
                    props.insert("desktop_notification_sound".into(), name.into());
                }
                (
                    "desktop_sound",
                    if melody.is_some() { "true" } else { "false" },
                )
            }
        };
        props.insert(key.into(), value.into());
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum NotificationError {
    InvalidNotificationResponse,
    #[serde(untagged)]
    Transport(TransportError),
    #[serde(untagged)]
    Server {
        status: u16,
    },
}

#[derive(Deserialize)]
struct Profile {
    id: String,
    notify_props: Properties,
}

impl RestConnection {
    async fn notify_profile(
        &self,
        mut request: Request,
        token: &SessionToken,
        user_id: &str,
    ) -> Result<Properties, NotificationError> {
        token.authorize(&mut request);
        let mut response = self
            .http
            .send(request)
            .await
            .map_err(NotificationError::Transport)?;
        if response.status() != StatusCode::OK {
            return Err(NotificationError::Server {
                status: response.status().as_u16(),
            });
        }
        let invalid = || NotificationError::InvalidNotificationResponse;
        let bytes = limited_body(&mut response, 1024 * 1024)
            .await
            .ok_or_else(invalid)?;
        if bytes.iter().find(|byte| !byte.is_ascii_whitespace()) != Some(&b'{') {
            return Err(invalid());
        }
        let profile: Profile = serde_json::from_slice(&bytes).map_err(|_| invalid())?;
        if profile.id != user_id {
            return Err(invalid());
        }
        Ok(profile.notify_props)
    }

    pub(crate) async fn update_own_notification(
        &self,
        change: NotificationChange,
    ) -> Result<(), NotificationError> {
        let session = self.account.as_ref().ok_or(NotificationError::Transport(
            TransportError::SessionUnavailable,
        ))?;
        let user_id = session.account().user_id();
        let base = session.account().installation();
        let me = Url::parse(&format!("{base}/api/v4/users/me"))
            .map_err(|_| NotificationError::Transport(TransportError::InvalidInstallation))?;
        let patch = Url::parse(&format!("{base}/api/v4/users/me/patch"))
            .map_err(|_| NotificationError::Transport(TransportError::InvalidInstallation))?;
        session
            .dispatch(|token| async move {
                let _guard = session.notification_writes.lock().await;
                Ok(async {
                    let mut expected = self
                        .notify_profile(Request::new(Method::GET, me), &token, user_id)
                        .await?;
                    change.apply(&mut expected);
                    let mut request = Request::new(Method::PUT, patch);
                    request
                        .headers_mut()
                        .insert(CONTENT_TYPE, "application/json".parse().unwrap());
                    *request.body_mut() = Some(
                        serde_json::json!({"notify_props": expected})
                            .to_string()
                            .into(),
                    );
                    let confirmed = self.notify_profile(request, &token, user_id).await?;
                    if confirmed != expected {
                        return Err(NotificationError::InvalidNotificationResponse);
                    }
                    Ok(())
                }
                .await)
            })
            .await
            .map_err(NotificationError::Transport)?
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn muting_keeps_the_selected_melody_and_unrelated_settings() {
        let mut props = Properties::from([("plugin.key".into(), "verbatim".into())]);
        NotificationChange::Sound(Sound::Ripple).apply(&mut props);
        NotificationChange::Sound(Sound::Off).apply(&mut props);
        assert_eq!(
            props,
            Properties::from([
                ("desktop_sound".into(), "false".into()),
                ("desktop_notification_sound".into(), "Ripple".into()),
                ("plugin.key".into(), "verbatim".into()),
            ])
        );
    }
    #[test]
    fn accepts_only_known_choices_for_the_signed_owner() {
        for invalid in [
            r#"{"kind":"desktop","value":"bad"}"#,
            r#"{"kind":"push","value":"all","userId":"another"}"#,
            r#"{"kind":"notify_props","value":{}}"#,
            r#"{"kind":"sound","value":"other"}"#,
        ] {
            assert!(serde_json::from_str::<NotificationChange>(invalid).is_err());
        }
    }
}

#[cfg(all(feature = "native-http-check", any(test, target_os = "android")))]
pub(crate) async fn check_wire(
    client: &crate::native_http::NativeHttp,
    base: &str,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    use crate::sessions::fixture::{TestVault, using};
    use std::sync::Arc;
    let site = format!("{base}/Notify%20Site");
    let user = "u".repeat(26);
    let account = using(Arc::new(TestVault::default()));
    account
        .activate(&site, &user, "fixture-notifications")
        .await?;
    let make = || RestConnection::with_client(&site, || Ok(client.clone()));
    let first = make()?.for_account(&account, &user).await?;
    let second = make()?.for_account(&account, &user).await?;
    assert!(matches!(
        first
            .update_own_notification(NotificationChange::Sound(Sound::Off))
            .await,
        Err(NotificationError::Server { status: 403 })
    ));
    let (a, b) = tokio::join!(
        first.update_own_notification(NotificationChange::Sound(Sound::Off)),
        second.update_own_notification(NotificationChange::Desktop(Level::None))
    );
    a.unwrap();
    b.unwrap();
    Ok(())
}
