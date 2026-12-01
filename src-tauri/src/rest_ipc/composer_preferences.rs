use super::{
    exchange::{ExchangeError, Session},
    session,
};
use crate::{
    history::{
        AccountHistory, ComposerPreferenceChange, ComposerPreferencesLoad, HistoryError,
        ObservedComposerPreferences, RecentSchedule, RecentScheduleAction,
        SavedComposerPreferences,
    },
    rest::TransportError,
    sessions::AccountSessions,
};
use reqwest::{Method, Request};
use serde::{Deserialize, Serialize, Serializer};
use std::{
    fs::File,
    sync::{
        OnceLock,
        atomic::{AtomicBool, Ordering},
    },
};
use tauri::{Manager, Resource, ResourceId, Runtime, Webview};
use tokio_util::sync::CancellationToken;

struct ReservedComposerPreference {
    _file: File,
    update: PreferenceUpdate,
    released: CancellationToken,
}

impl Resource for ReservedComposerPreference {}

impl Drop for ReservedComposerPreference {
    fn drop(&mut self) {
        self.released.cancel();
    }
}

enum PreferenceUpdate {
    Regular(ComposerPreferenceChange),
    Recent {
        choice: RecentSchedule,
        action: RecentScheduleAction,
        publication: OnceLock<ComposerPreferencesLoad>,
        recovery_authorized: AtomicBool,
    },
}

impl ReservedComposerPreference {
    fn store(
        &self,
        view: &mut AccountHistory,
        observed: Option<RecentSchedule>,
        authorize_recovery: bool,
    ) -> Result<bool, HistoryError> {
        if authorize_recovery {
            return match &self.update {
                PreferenceUpdate::Recent {
                    choice,
                    action,
                    recovery_authorized,
                    ..
                } => {
                    let authorized =
                        view.authorize_recent_schedule_recovery(*choice, *action, observed)?;
                    recovery_authorized.store(authorized, Ordering::Release);
                    Ok(authorized)
                }
                PreferenceUpdate::Regular(_) => Err(HistoryError::InvalidDirectory),
            };
        }
        match &self.update {
            PreferenceUpdate::Regular(change) => {
                view.store_composer_preference(*change)?;
                Ok(false)
            }
            PreferenceUpdate::Recent {
                choice,
                action,
                publication,
                ..
            } => {
                let load = publication.get().ok_or(HistoryError::InvalidDirectory)?;
                match action {
                    RecentScheduleAction::Write | RecentScheduleAction::ReadBeforeWrite => {
                        view.confirm_recent_schedule_write(*choice, load)
                    }
                    RecentScheduleAction::Check => {
                        view.settle_recent_schedule_check(*choice, load, observed)
                    }
                }
            }
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RecentSchedulePreferenceBody {
    user_id: String,
    category: String,
    name: String,
    value: String,
}

fn validate_recent_schedule_request(
    request: &Request,
    installation: &str,
    user_id: &str,
    choice: RecentSchedule,
) -> Result<(), ExchangeError> {
    let denied = ExchangeError::Transport(TransportError::OperationDenied);
    if request.method() != Method::PUT
        || request.url().as_str()
            != format!(
                "{}/api/v4/users/me/preferences",
                installation.trim_end_matches('/')
            )
    {
        return Err(denied);
    }
    let Some(body) = request.body().and_then(reqwest::Body::as_bytes) else {
        return Err(denied);
    };
    let Ok([body]) = serde_json::from_slice::<[RecentSchedulePreferenceBody; 1]>(body) else {
        return Err(denied);
    };
    if body.user_id != user_id
        || body.category != "scheduled_posts"
        || body.name != "recently_used_custom_time"
        || serde_json::from_str::<serde_json::Value>(&body.value).ok()
            != Some(
                serde_json::json!({"timestamp": choice.scheduled_at, "update_at": choice.updated_at}),
            )
    {
        return Err(denied);
    }
    Ok(())
}

impl Session {
    pub(super) fn recent_schedule_recovery_check(
        &self,
        reservation: Option<ResourceId>,
    ) -> Result<Option<RecentSchedule>, ExchangeError> {
        let Some(reservation) = reservation else {
            return Ok(None);
        };
        let reserved = self
            .open_resources()?
            .get::<ReservedComposerPreference>(reservation)
            .map_err(|_| ExchangeError::Cancelled)?;
        match &reserved.update {
            PreferenceUpdate::Recent {
                choice,
                action: RecentScheduleAction::Check,
                publication,
                ..
            } if publication.get().is_none() => Ok(Some(*choice)),
            _ => Err(ExchangeError::InvalidExchangeState),
        }
    }

    pub(super) async fn authorize_recent_schedule_send(
        &self,
        sessions: &AccountSessions,
        reservation: ResourceId,
        request: &Request,
        cancel: &CancellationToken,
    ) -> Result<(), ExchangeError> {
        let account = self
            .http
            .account()
            .ok_or(ExchangeError::Transport(TransportError::SessionUnavailable))?;
        let reserved = self
            .open_resources()?
            .get::<ReservedComposerPreference>(reservation)
            .map_err(|_| ExchangeError::Cancelled)?;
        let PreferenceUpdate::Recent {
            choice,
            action,
            publication,
            recovery_authorized,
        } = &reserved.update
        else {
            return Err(ExchangeError::Transport(TransportError::OperationDenied));
        };
        validate_recent_schedule_request(
            request,
            account.installation(),
            account.user_id(),
            *choice,
        )?;
        if *action == RecentScheduleAction::Check
            || (*action == RecentScheduleAction::ReadBeforeWrite
                && !recovery_authorized.load(Ordering::Acquire))
        {
            return Err(ExchangeError::Transport(TransportError::OperationDenied));
        }
        let choice = *choice;
        let cancel = cancel.clone();
        let dispatch = self
            .with_history(sessions, move |view| {
                view.claim_recent_schedule_write(choice, || cancel.is_cancelled())
            })
            .await?
            .ok_or(ExchangeError::SupersededPreference)?;
        publication
            .set(dispatch)
            .map_err(|_| ExchangeError::InvalidExchangeState)
    }
}

#[tauri::command]
pub(crate) async fn read_composer_preferences<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
) -> Result<SavedComposerPreferences, ExchangeError> {
    session(&webview, rid)?
        .with_history(
            &webview.state::<AccountSessions>(),
            AccountHistory::read_composer_preferences,
        )
        .await
}

struct PendingComposerPreferences(ComposerPreferencesLoad);

impl Resource for PendingComposerPreferences {}

#[tauri::command]
pub(crate) async fn begin_composer_preferences_read<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
) -> Result<ResourceId, ExchangeError> {
    let owner = session(&webview, rid)?;
    let load = owner
        .with_history(
            &webview.state::<AccountSessions>(),
            AccountHistory::begin_composer_preferences_read,
        )
        .await?;
    Ok(owner
        .open_resources()?
        .add(PendingComposerPreferences(load)))
}

#[tauri::command]
pub(crate) async fn store_composer_preferences_read<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    load: ResourceId,
    preferences: serde_json::Value,
    recovery_check: Option<ResourceId>,
) -> Result<SavedComposerPreferences, ExchangeError> {
    let owner = session(&webview, rid)?;
    owner
        .http
        .account()
        .ok_or(ExchangeError::Transport(TransportError::SessionUnavailable))?;
    let mut ticket =
        owner.take_pending::<PendingComposerPreferences>(load, ExchangeError::Cancelled)?;
    ticket.0.recovery_check = owner.recent_schedule_recovery_check(recovery_check)?;
    owner
        .with_history(&webview.state::<AccountSessions>(), move |view| {
            let preferences: ObservedComposerPreferences =
                serde_json::from_value(preferences).map_err(|_| HistoryError::InvalidDirectory)?;
            view.store_composer_preferences_read(ticket.0, &preferences)
        })
        .await
}

#[tauri::command]
pub(crate) fn cancel_composer_preferences_read<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    load: ResourceId,
) -> Result<(), ExchangeError> {
    session(&webview, rid)?
        .take_pending::<PendingComposerPreferences>(load, ExchangeError::Cancelled)
        .map(drop)
}

#[tauri::command]
pub(crate) async fn begin_composer_preference_write<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    change: ComposerPreferenceChange,
) -> Result<Option<ComposerPreferenceWrite>, ExchangeError> {
    let owner = session(&webview, rid)?;
    let file = owner
        .with_history(&webview.state::<AccountSessions>(), move |view| {
            let Some(file) = view.reserve_composer_preference(change)? else {
                return Ok(None);
            };
            let update = match change {
                ComposerPreferenceChange::RecentSchedule { choice } => {
                    if let Some((choice, action)) = view.prepare_recent_schedule(Some(choice))? {
                        Some(PreferenceUpdate::Recent {
                            choice,
                            action,
                            publication: match action {
                                RecentScheduleAction::Check => {
                                    OnceLock::from(view.begin_composer_preferences_read()?)
                                }
                                _ => OnceLock::new(),
                            },
                            recovery_authorized: AtomicBool::new(false),
                        })
                    } else {
                        None
                    }
                }
                ComposerPreferenceChange::RecoverRecentSchedule => view
                    .prepare_recent_schedule(None)?
                    .map(|(choice, action)| PreferenceUpdate::Recent {
                        choice,
                        action,
                        publication: OnceLock::new(),
                        recovery_authorized: AtomicBool::new(false),
                    }),
                change => Some(PreferenceUpdate::Regular(change)),
            };
            Ok(Some((file, update)))
        })
        .await?;
    file.map(|(file, update)| {
        let Some(update) = update else {
            return Ok(ComposerPreferenceWrite::Superseded);
        };
        let recent = match &update {
            PreferenceUpdate::Recent { choice, action, .. } => Some((*choice, *action)),
            PreferenceUpdate::Regular(_) => None,
        };
        let released = CancellationToken::new();
        let reservation = owner.retain_until_retired(
            ReservedComposerPreference {
                _file: file,
                update,
                released: released.clone(),
            },
            released,
        )?;
        Ok(match recent {
            Some((choice, action)) => ComposerPreferenceWrite::Recent(RecentScheduleWrite {
                reservation,
                choice,
                action,
            }),
            None => ComposerPreferenceWrite::Reserved(reservation),
        })
    })
    .transpose()
}

pub(crate) enum ComposerPreferenceWrite {
    Reserved(ResourceId),
    Recent(RecentScheduleWrite),
    Superseded,
}

#[derive(Serialize)]
pub(crate) struct RecentScheduleWrite {
    reservation: ResourceId,
    choice: RecentSchedule,
    action: RecentScheduleAction,
}

impl Serialize for ComposerPreferenceWrite {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match self {
            Self::Reserved(resource) => resource.serialize(serializer),
            Self::Recent(recent) => recent.serialize(serializer),
            Self::Superseded => serializer.serialize_str("superseded"),
        }
    }
}

#[tauri::command]
pub(crate) async fn store_composer_preference<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    reservation: ResourceId,
    observed: Option<RecentSchedule>,
    authorize_recovery: Option<bool>,
) -> Result<bool, ExchangeError> {
    let owner = session(&webview, rid)?;
    owner
        .http
        .account()
        .ok_or(ExchangeError::Transport(TransportError::SessionUnavailable))?;
    let reserved = owner
        .open_resources()?
        .get::<ReservedComposerPreference>(reservation)
        .map_err(|_| ExchangeError::Cancelled)?;
    owner
        .with_history(&webview.state::<AccountSessions>(), move |view| {
            reserved.store(view, observed, authorize_recovery.unwrap_or(false))
        })
        .await
}

#[tauri::command]
pub(crate) fn end_composer_preference_write<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    reservation: ResourceId,
) {
    if let Ok(owner) = session(&webview, rid)
        && let Ok(mut resources) = owner.open_resources()
    {
        let _ = resources.take::<ReservedComposerPreference>(reservation);
    }
}
