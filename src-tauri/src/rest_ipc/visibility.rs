use super::{exchange::ExchangeError, session};
use crate::{
    history::{VisibilityObservation, VisibilityReservation, VisibilityVersion, VisibilityWrite},
    rest::TransportError,
    sessions::AccountSessions,
};
use serde::Serialize;
use tauri::{Manager, Resource, ResourceId, Runtime, Webview};
use tokio_util::sync::CancellationToken;

struct ReservedWrite {
    _file: VisibilityReservation,
    team: String,
    channel: String,
    marker: String,
    released: CancellationToken,
}

impl Resource for ReservedWrite {}

impl Drop for ReservedWrite {
    fn drop(&mut self) {
        self.released.cancel();
    }
}

#[derive(Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum VisibilityWriteStart {
    Busy,
    AlreadyShown,
    Reserved {
        reservation: ResourceId,
        version: String,
        needs_verification: bool,
    },
}

#[tauri::command]
pub(crate) async fn begin_conversation_visibility_write<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    team_id: String,
    channel_id: String,
    desired: bool,
) -> Result<Option<VisibilityWriteStart>, ExchangeError> {
    let owner = session(&webview, rid)?;
    let team = team_id.clone();
    let channel = channel_id.clone();
    let result = owner
        .with_history(&webview.state::<AccountSessions>(), move |db| {
            db.prepare_visibility_write(&team, &channel, desired)
        })
        .await?;
    Ok(match result {
        Some(VisibilityWrite::Busy) => Some(VisibilityWriteStart::Busy),
        Some(VisibilityWrite::AlreadyShown) => Some(VisibilityWriteStart::AlreadyShown),
        Some(VisibilityWrite::Reserved {
            file,
            version,
            marker,
            needs_verification,
        }) => {
            let released = CancellationToken::new();
            let reservation = owner.retain_until_retired(
                ReservedWrite {
                    _file: file,
                    team: team_id,
                    channel: channel_id,
                    marker,
                    released: released.clone(),
                },
                released,
            )?;
            Some(VisibilityWriteStart::Reserved {
                reservation,
                version,
                needs_verification,
            })
        }
        None => None,
    })
}

#[tauri::command]
pub(crate) fn end_conversation_visibility_write<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    reservation: ResourceId,
) {
    if let Ok(owner) = session(&webview, rid)
        && let Ok(mut resources) = owner.open_resources()
    {
        let _ = resources.take::<ReservedWrite>(reservation);
    }
}

#[tauri::command]
pub(crate) async fn read_conversation_visibility_version<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    team_id: String,
    channel_id: String,
) -> Result<Option<VisibilityVersion>, ExchangeError> {
    session(&webview, rid)?
        .with_history(&webview.state::<AccountSessions>(), move |db| {
            db.read_visibility_version(&team_id, &channel_id)
        })
        .await
}

#[tauri::command]
pub(crate) async fn store_conversation_visibility<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    team_id: String,
    channel_id: String,
    expected: String,
    mut observation: VisibilityObservation,
    reservation: Option<ResourceId>,
) -> Result<bool, ExchangeError> {
    let owner = session(&webview, rid)?;
    let proof = reservation
        .map(|id| {
            let reserved = owner
                .open_resources()?
                .get::<ReservedWrite>(id)
                .map_err(|_| ExchangeError::Cancelled)?;
            if reserved.team != team_id || reserved.channel != channel_id {
                return Err(ExchangeError::Transport(TransportError::OperationDenied));
            }
            Ok(reserved)
        })
        .transpose()?;
    owner
        .with_history(&webview.state::<AccountSessions>(), move |db| {
            observation.resolve_uncertainty =
                proof.as_ref().map(|reserved| reserved.marker.clone());
            db.store_visibility(&team_id, &channel_id, &expected, &observation)
        })
        .await
}
