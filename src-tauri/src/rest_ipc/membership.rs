use super::{exchange::ExchangeError, session};
use crate::{history::ChannelMembershipUpdate, sessions::AccountSessions};
use serde::Deserialize;
use tauri::{Manager, Resource, ResourceId, Runtime, Webview};

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum MembershipChange {
    Join,
    Leave,
}

struct PendingMembership {
    update: ChannelMembershipUpdate,
    change: MembershipChange,
}

impl Resource for PendingMembership {}

#[tauri::command]
pub(crate) async fn begin_channel_membership_change<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    team_id: Option<String>,
    permalink_team: Option<String>,
    channel_id: String,
    change: MembershipChange,
) -> Result<Option<ResourceId>, ExchangeError> {
    let account = session(&webview, rid)?;
    let update = account
        .with_history(&webview.state::<AccountSessions>(), move |history| {
            match (team_id, permalink_team, &change) {
                (Some(team), None, _) => {
                    history.begin_channel_membership_update(&team, &channel_id)
                }
                (None, Some(team), MembershipChange::Join) => {
                    history.begin_permalink_rejoin(&team, &channel_id)
                }
                _ => Err(crate::history::HistoryError::InvalidDirectory),
            }
        })
        .await?;
    let mut resources = account.open_resources()?;
    Ok(update.map(|update| resources.add(PendingMembership { update, change })))
}

#[tauri::command]
pub(crate) async fn apply_channel_membership_change<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    receipt: ResourceId,
) -> Result<bool, ExchangeError> {
    let account = session(&webview, rid)?;
    // Keep the receipt until the caller releases it: an aborted SQLite transaction is retryable.
    let pending = account
        .open_resources()?
        .get::<PendingMembership>(receipt)
        .map_err(|_| ExchangeError::UnknownMembershipChange)?;
    account
        .with_history(&webview.state::<AccountSessions>(), move |history| {
            history.finish_channel_membership_update(
                &pending.update,
                matches!(pending.change, MembershipChange::Join),
            )
        })
        .await
}

#[tauri::command]
pub(crate) fn release_channel_membership_change<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    receipt: ResourceId,
) -> Result<(), ExchangeError> {
    session(&webview, rid)?
        .open_resources()?
        .take::<PendingMembership>(receipt)
        .map(drop)
        .map_err(|_| ExchangeError::UnknownMembershipChange)
}

#[cfg(test)]
mod tests;
