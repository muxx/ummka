use super::{exchange::ExchangeError, session};
use crate::app_error::PublicError;
use crate::history::HistoryError;
use crate::rest::{
    TransportError, is_mattermost_id,
    mobile_file_policy::MobileFilePolicyError,
    original_cache::OriginalError,
    viewer_file::{ViewerFile, ViewerFileError},
};
use crate::sessions::AccountSessions;
use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{Resource, ResourceId, Runtime, Webview};
use tokio_util::sync::CancellationToken;

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(crate) enum ViewerError {
    Connection {
        cause: ExchangeError,
    },
    Transport {
        cause: TransportError,
    },
    Server {
        error: PublicError,
        history_limited: bool,
    },
    UnexpectedStatus {
        status: u16,
    },
    Cancelled,
    InvalidFile,
    MobileDownloadDisabled,
    InvalidMobilePolicy,
    Unavailable,
}

impl From<ExchangeError> for ViewerError {
    fn from(cause: ExchangeError) -> Self {
        Self::Connection { cause }
    }
}
impl From<TransportError> for ViewerError {
    fn from(cause: TransportError) -> Self {
        Self::Transport { cause }
    }
}
impl From<MobileFilePolicyError> for ViewerError {
    fn from(error: MobileFilePolicyError) -> Self {
        match error {
            MobileFilePolicyError::Server(error) => Self::Server {
                error,
                history_limited: false,
            },
            MobileFilePolicyError::Transport(cause) => Self::Transport { cause },
            MobileFilePolicyError::UnexpectedStatus(status) => Self::UnexpectedStatus { status },
            MobileFilePolicyError::Cancelled => Self::Cancelled,
            MobileFilePolicyError::InvalidResponse => Self::InvalidMobilePolicy,
        }
    }
}
impl From<ViewerFileError> for ViewerError {
    fn from(error: ViewerFileError) -> Self {
        match error {
            ViewerFileError::Transport(cause) => Self::Transport { cause },
            ViewerFileError::Server {
                error,
                history_limited,
            } => Self::Server {
                error,
                history_limited,
            },
            ViewerFileError::UnexpectedStatus(status) => Self::UnexpectedStatus { status },
            ViewerFileError::InvalidFile => Self::InvalidFile,
            ViewerFileError::Cancelled => Self::Cancelled,
        }
    }
}

impl From<OriginalError> for ViewerError {
    fn from(error: OriginalError) -> Self {
        match error {
            OriginalError::History(HistoryError::StaleOwner) | OriginalError::Cancelled => {
                Self::Cancelled
            }
            OriginalError::Transport(cause) => Self::Transport { cause },
            _ => Self::Unavailable,
        }
    }
}

struct Request {
    file: String,
    post: String,
    cancel: CancellationToken,
    started: AtomicBool,
}
impl Resource for Request {}

#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ViewerResult {
    ChooserOpened,
    Missing,
    NoViewer,
    Cancelled,
}

#[tauri::command]
pub(crate) fn prepare_original_viewer<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    post_id: Option<String>,
    file_id: String,
) -> Result<ResourceId, ViewerError> {
    if post_id.as_ref().is_some_and(|id| !is_mattermost_id(id)) || !is_mattermost_id(&file_id) {
        return Err(TransportError::OperationDenied.into());
    }
    let owner = session(&webview, rid)?;
    let cancel = owner.http.signed_lifetime()?;
    Ok(owner.open_resources()?.add(Request {
        file: file_id,
        post: post_id.unwrap_or_default(),
        cancel,
        started: AtomicBool::new(false),
    }))
}

#[tauri::command]
pub(crate) fn cancel_original_viewer<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    operation: ResourceId,
) -> Result<(), ViewerError> {
    let owner = session(&webview, rid)?;
    if let Ok(request) = owner.open_resources()?.take::<Request>(operation) {
        request.cancel.cancel();
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn show_original_viewer<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    operation: ResourceId,
    sessions: tauri::State<'_, AccountSessions>,
) -> Result<ViewerResult, ViewerError> {
    let owner = session(&webview, rid)?;
    let request = owner
        .open_resources()?
        .get::<Request>(operation)
        .map_err(|_| ExchangeError::UnknownExchange)?;
    if request.started.swap(true, Ordering::AcqRel) {
        return Err(ExchangeError::InvalidExchangeState.into());
    }
    let prepare = async {
        let cache = owner.http.original_cache(&sessions).await?;
        if cache.open(&request.file).await?.is_none() {
            return Ok(None);
        }
        if !owner
            .http
            .mobile_file_download_allowed(&request.cancel)
            .await?
        {
            return Err(ViewerError::MobileDownloadDisabled);
        }
        let meta = owner
            .http
            .viewer_file(&request.post, &request.file, &request.cancel)
            .await?;
        Ok(cache
            .viewer_grant(&request.file)
            .await?
            .map(|grant| (grant, meta)))
    };
    let result = async {
        let descriptor = tokio::select! {
            biased;
            _=request.cancel.cancelled()=>return Ok(ViewerResult::Cancelled),
            prepared=prepare=>prepared?,
        };
        match descriptor {
            None => Ok(ViewerResult::Missing),
            Some((grant, meta)) => choose(&webview, grant, meta, request.cancel.clone()).await,
        }
    }
    .await;
    if let Ok(mut table) = owner.open_resources() {
        let _ = table.take::<Request>(operation);
    }
    match result {
        Err(ViewerError::Cancelled) => Ok(ViewerResult::Cancelled),
        other => other,
    }
}

async fn choose<R: Runtime>(
    webview: &Webview<R>,
    grant: String,
    meta: ViewerFile,
    cancel: CancellationToken,
) -> Result<ViewerResult, ViewerError> {
    let (send, receive) = tokio::sync::oneshot::channel();
    webview
        .with_webview(move |view| {
            view.jni_handle().exec(move |env, activity, _| {
                if cancel.is_cancelled() {
                    let _ = send.send(Ok(ViewerResult::Cancelled));
                    return;
                }
                let call = || {
                    let grant = env.new_string(grant)?;
                    let name = env.new_string(meta.name)?;
                    let media = env.new_string(meta.mime)?;
                    env.call_method(
                        activity,
                        "presentOriginalViewer",
                        "(Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;)I",
                        &[(&grant).into(), (&name).into(), (&media).into()],
                    )?
                    .i()
                };
                let result = match call() {
                    Ok(0) => Ok(ViewerResult::Cancelled),
                    Ok(1) => Ok(ViewerResult::NoViewer),
                    Ok(2) => Ok(ViewerResult::ChooserOpened),
                    _ => {
                        let _ = env.exception_clear();
                        Err(ViewerError::Unavailable)
                    }
                };
                let _ = send.send(result);
            });
        })
        .map_err(|_| ViewerError::Unavailable)?;
    receive.await.map_err(|_| ViewerError::Unavailable)?
}
