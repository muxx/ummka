//! Internal URLs are scoped to a WebView, a signed connection, and one grant.
use super::{
    exchange::ExchangeError,
    session,
};
use crate::rest::is_mattermost_id;
use serde::Deserialize;
#[cfg(test)]
use super::exchange::Session;
#[cfg(test)]
use std::sync::Arc;
use tauri::{
    Manager, Resource, ResourceId, Runtime, Webview,
};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

#[derive(Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum ImageSource {
    Team { id: String, version: u64 },
    Profile { id: String, version: u64 },
    Emoji { id: String },
}

impl ImageSource {
    fn route(&self) -> Option<String> {
        match self {
            Self::Team { id, version } | Self::Profile { id, version } => {
                if !is_mattermost_id(id) || !(1..(1 << 53)).contains(version) {
                    return None;
                }
                Some(match self {
                    Self::Team { .. } => format!("teams/{id}/image?_={version}"),
                    _ => format!("users/{id}/image?_={version}"),
                })
            }
            Self::Emoji { id } => is_mattermost_id(id).then(|| format!("emoji/{id}/image")),
        }
    }
}

struct Grant {
    nonce: Uuid,
    lifetime: CancellationToken,
}
impl Resource for Grant {}

#[tauri::command]
pub(crate) fn grant_image_source<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    source: ImageSource,
) -> Result<String, ExchangeError> {
    let owner = session(&webview, rid)?;
    if owner.http.account().is_none() {
        return Err(ExchangeError::UnknownConnection);
    }
    source.route().ok_or(ExchangeError::Transport(
        crate::rest::TransportError::OperationDenied,
    ))?;
    let nonce = Uuid::new_v4();
    let grant = owner.open_resources()?.add(Grant {
        nonce,
        lifetime: owner.lifetime.child_token(),
    });
    Ok(format!("{rid}/{grant}/{nonce}"))
}

fn address(path: &str) -> Option<(ResourceId, ResourceId, Uuid)> {
    let mut parts = path.split('/');
    let rid = parts.next()?.parse().ok()?;
    let grant = parts.next()?.parse().ok()?;
    let nonce = parts.next()?.parse().ok()?;
    (parts.next().is_none()).then_some((rid, grant, nonce))
}

#[tauri::command]
pub(crate) fn revoke_image_source<R: Runtime>(
    webview: Webview<R>,
    path: String,
) -> Result<(), ExchangeError> {
    let (rid, id, nonce) = address(&path).ok_or(ExchangeError::UnknownExchange)?;
    let owner = session(&webview, rid)?;
    let mut resources = owner.open_resources()?;
    if let Ok(grant) = resources.get::<Grant>(id)
        && grant.nonce == nonce
    {
        grant.lifetime.cancel();
        let _ = resources.take::<Grant>(id);
    }
    Ok(())
}

#[cfg(test)]
fn resolve<R: Runtime>(view: &Webview<R>, path: &str) -> Option<(Arc<Session>, Arc<Grant>)> {
    let (rid, id, nonce) = address(path)?;
    let owner = session(view, rid).ok()?;
    let grant = owner.open_resources().ok()?.get::<Grant>(id).ok()?;
    (grant.nonce == nonce).then_some((owner, grant))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_known_image_routes_and_exact_versions_are_admitted() {
        let id = "u".repeat(26);
        assert_eq!(
            ImageSource::Team {
                id: id.clone(),
                version: 1
            }
            .route(),
            Some(format!("teams/{id}/image?_=1"))
        );
        assert!(
            ImageSource::Profile {
                id: id.clone(),
                version: 1 << 53
            }
            .route()
            .is_none()
        );
        assert!(
            ImageSource::Emoji {
                id: format!("../{id}")
            }
            .route()
            .is_none()
        );
        assert!(address("1/2/not-a-uuid").is_none());
        assert!(address(&format!("1/2/{}/extra", Uuid::new_v4())).is_none());
    }
    #[cfg(desktop)]
    #[test]
    fn source_is_scoped_to_its_window_and_revocation_cancels_active_reads() {
        use crate::sessions::fixture;
        use tauri::WebviewWindowBuilder;
        let app = crate::build(tauri::test::mock_builder(), crate::context()).unwrap();
        let main = WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        let other = WebviewWindowBuilder::new(&app, "other", Default::default())
            .build()
            .unwrap();
        let base = "https://chat.example.test";
        let user = "a".repeat(26);
        let sessions = fixture::using(Arc::new(fixture::TestVault::default()));
        tauri::async_runtime::block_on(sessions.activate(base, &user, "fixture-token")).unwrap();
        let anon = crate::rest::RestConnection::new(base).unwrap();
        let rid = main.resources_table().add(Session::new(anon));
        let source = ImageSource::Team {
            id: "t".repeat(26),
            version: 3,
        };
        assert!(grant_image_source(main.as_ref().clone(), rid, source.clone()).is_err());
        let signed = tauri::async_runtime::block_on(
            crate::rest::RestConnection::new(base)
                .unwrap()
                .for_account(&sessions, &user),
        )
        .unwrap();
        let rid = main.resources_table().add(Session::new(signed));
        let path = grant_image_source(main.as_ref().clone(), rid, source.clone()).unwrap();
        let (_, active) = resolve(main.as_ref(), &path).unwrap();
        assert!(resolve(other.as_ref(), &path).is_none());
        revoke_image_source(main.as_ref().clone(), path.clone()).unwrap();
        assert!(active.lifetime.is_cancelled());
        assert!(resolve(main.as_ref(), &path).is_none());
        let path = grant_image_source(main.as_ref().clone(), rid, source).unwrap();
        let (_, active) = resolve(main.as_ref(), &path).unwrap();
        super::super::close_rest_connection(main.as_ref().clone(), rid).unwrap();
        assert!(active.lifetime.is_cancelled());
        assert!(resolve(main.as_ref(), &path).is_none());
    }
}
