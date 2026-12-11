use super::{
    image_pixels::{ImageError, ImageOperation},
    session,
};
use crate::{
    rest::{
        TransportError,
        card_image_delivery::CardImageDeliveryError,
        card_image_sources::{
            CardImageError, CardImageObservation, CardImagePlace, CardImageRaster,
            CardImageRasterError, CardImageRole, CardImageWindow,
        },
    },
    sessions::AccountSessions,
};
use serde::Deserialize;
use std::sync::{Arc, Mutex};
use tauri::{Manager, Resource, ResourceId, ResourceTable, Runtime, Webview, ipc::Response};
use tokio_util::sync::{CancellationToken, DropGuard};

struct CardImageView {
    window: Arc<CardImageWindow>,
    lifetime: CancellationToken,
    state: Mutex<ViewState>,
    _release: DropGuard,
}

#[derive(Default)]
struct ViewState {
    current: Option<(i64, Arc<CardImageObservation>)>,
    operations: ResourceTable,
}

struct PendingFrame {
    version: i64,
    operation: ImageOperation,
}

impl Resource for PendingFrame {}

impl Resource for CardImageView {
    fn close(self: Arc<Self>) {
        self.lifetime.cancel();
        self.window.invalidate();
    }
}

impl Drop for CardImageView {
    fn drop(&mut self) {
        self.lifetime.cancel();
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct CardImageTarget {
    channel_id: String,
    post_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct FrameRequest {
    card: u32,
    role: CardImageRole,
    max_width: i32,
    max_height: i32,
}

#[tauri::command]
pub(crate) async fn open_card_image_view<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    target: CardImageTarget,
    sessions: tauri::State<'_, AccountSessions>,
) -> Result<ResourceId, ImageError> {
    let owner = session(&webview, rid)?;
    let window = owner
        .http
        .card_image_window(&sessions, &target.channel_id, &target.post_id)
        .await?;
    let released = CancellationToken::new();
    Ok(owner.retain_until_retired(
        CardImageView {
            window,
            lifetime: owner.lifetime.child_token(),
            state: Mutex::default(),
            _release: released.clone().drop_guard(),
        },
        released,
    )?)
}

#[tauri::command]
pub(crate) fn close_card_image_view<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    view: ResourceId,
) -> Result<(), ImageError> {
    let owner = session(&webview, rid)?;
    if let Ok(view) = owner.open_resources()?.take::<CardImageView>(view) {
        view.close();
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn prepare_card_image_frame<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    view: ResourceId,
    update_at: i64,
) -> Result<ResourceId, ImageError> {
    let owner = session(&webview, rid)?;
    let resources = owner.open_resources()?;
    let view = active_view(&resources, view)?;
    let mut state = view.state.lock().unwrap();
    observe(&view, &mut state, update_at)?;
    Ok(state.operations.add(PendingFrame {
        version: update_at,
        operation: ImageOperation::new(&view.lifetime),
    }))
}

#[tauri::command]
pub(crate) fn cancel_card_image_frame<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    view: ResourceId,
    operation: ResourceId,
) -> Result<(), ImageError> {
    let owner = session(&webview, rid)?;
    let resources = owner.open_resources()?;
    let view = active_view(&resources, view)?;
    if let Ok(pending) = view
        .state
        .lock()
        .unwrap()
        .operations
        .take::<PendingFrame>(operation)
    {
        pending.operation.cancel.cancel();
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn read_card_image_frame<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    view: ResourceId,
    operation: ResourceId,
    request: FrameRequest,
) -> Result<Response, ImageError> {
    let owner = session(&webview, rid)?;
    let (pending, observation) = {
        let resources = owner.open_resources()?;
        let view = active_view(&resources, view)?;
        let mut state = view.state.lock().unwrap();
        let pending = state
            .operations
            .get::<PendingFrame>(operation)
            .map_err(|_| ImageError::Cancelled)?;
        pending.operation.start()?;
        let Some((_, observation)) = state
            .current
            .as_ref()
            .filter(|(version, _)| *version == pending.version)
        else {
            let _ = state.operations.take::<PendingFrame>(operation);
            return Err(ImageError::Superseded);
        };
        (pending, observation.clone())
    };

    let place = CardImagePlace {
        card: request.card as usize,
        role: request.role,
    };
    let result = observation
        .raster(
            place,
            request.max_width,
            request.max_height,
            &pending.operation.cancel,
            crate::pdf::card_reader(webview.app_handle()),
        )
        .await
        .map(|frame| Response::new(frame.map_or_else(Vec::new, encode_frame)));

    // Commit only while the same account, view, operation and version are active.
    let resources = owner.open_resources()?;
    let view = active_view(&resources, view)?;
    let mut state = view.state.lock().unwrap();
    state
        .operations
        .take::<PendingFrame>(operation)
        .map_err(|_| ImageError::Cancelled)?;
    if state.current.as_ref().map(|(version, _)| *version) != Some(pending.version) {
        return Err(ImageError::Superseded);
    }
    result.map_err(Into::into)
}

fn observe(
    view: &CardImageView,
    state: &mut ViewState,
    update_at: i64,
) -> Result<Arc<CardImageObservation>, ImageError> {
    if state.current.as_ref().map(|(version, _)| *version) != Some(update_at) {
        // The same view and post version reuse the signed GET, including across roles.
        state.current = Some((update_at, Arc::new(view.window.observe(update_at)?)));
    }
    Ok(state.current.as_ref().unwrap().1.clone())
}

pub(super) fn observe_resource(
    owner: &super::exchange::Session,
    view: ResourceId,
    update_at: i64,
) -> Result<Arc<CardImageObservation>, ImageError> {
    let resources = owner.open_resources()?;
    let view = active_view(&resources, view)?;
    let mut state = view.state.lock().unwrap();
    observe(&view, &mut state, update_at)
}

fn active_view(
    resources: &ResourceTable,
    view: ResourceId,
) -> Result<Arc<CardImageView>, ImageError> {
    resources.get(view).map_err(|_| ImageError::Cancelled)
}

fn encode_frame(frame: CardImageRaster) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(20 + frame.rgba.len());
    for part in [
        frame.source_width,
        frame.source_height,
        frame.format as u32,
        frame.width,
        frame.height,
    ] {
        bytes.extend(part.to_le_bytes());
    }
    bytes.extend(frame.rgba);
    bytes
}

impl From<CardImageError> for ImageError {
    fn from(error: CardImageError) -> Self {
        match error {
            CardImageError::InvalidTarget | CardImageError::UnexpectedPost => Self::Invalid,
            CardImageError::Unavailable => Self::Unavailable,
            CardImageError::Status(status) => Self::UnexpectedStatus { status },
            CardImageError::Superseded | CardImageError::VersionMismatch => Self::Superseded,
            CardImageError::Transport(cause) => image_transport(cause),
        }
    }
}

impl From<CardImageRasterError> for ImageError {
    fn from(error: CardImageRasterError) -> Self {
        match error {
            CardImageRasterError::Bounds => Self::Bounds,
            CardImageRasterError::Storage => Self::Storage,
            CardImageRasterError::Unavailable | CardImageRasterError::Invalid => Self::Unsupported,
            CardImageRasterError::Delivery(cause) => match cause {
                CardImageDeliveryError::Selection(selection) => selection.into(),
                CardImageDeliveryError::Transport(cause) => image_transport(cause),
                CardImageDeliveryError::Cancelled => Self::Cancelled,
                CardImageDeliveryError::TooLarge => Self::Bounds,
                CardImageDeliveryError::Status(status) => Self::UnexpectedStatus { status },
                CardImageDeliveryError::Redirect => image_transport(TransportError::Redirect),
                CardImageDeliveryError::InvalidSource
                | CardImageDeliveryError::InvalidConfiguration
                | CardImageDeliveryError::InvalidImage => Self::Invalid,
            },
        }
    }
}

fn image_transport(cause: TransportError) -> ImageError {
    match cause {
        TransportError::SessionUnavailable => ImageError::Closed,
        TransportError::OperationInterrupted => ImageError::Cancelled,
        TransportError::HistoryStorageUnavailable => ImageError::Storage,
        cause => ImageError::Transport { cause },
    }
}
