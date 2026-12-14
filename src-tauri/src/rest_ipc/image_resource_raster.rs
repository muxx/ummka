use super::{
    exchange::{ExchangeError, Session},
    image_pixels::{self, ImageRequest},
};
use crate::rest::RestConnection;
#[cfg(any(target_os = "linux", target_os = "macos", target_os = "android"))]
use crate::rest::card_image_sources::{
    CardImageObservation, CardImagePlace, CardImageRole, PostImagePlace,
};
use crate::sessions::AccountSessions;
use serde::{Deserialize, Serialize};
#[cfg(any(target_os = "linux", target_os = "macos", target_os = "android"))]
use std::sync::Arc;
use tauri::http::{Response, StatusCode};
use tokio_util::sync::CancellationToken;

#[derive(Clone, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum RasterSource {
    #[cfg(any(target_os = "linux", target_os = "macos", target_os = "android"))]
    Draft {
        workspace: u32,
        file: uuid::Uuid,
        #[serde(default)]
        preview: bool,
    },
    Attachment {
        request: ImageRequest,
    },
    #[cfg(any(target_os = "linux", target_os = "macos", target_os = "android"))]
    Card {
        view: u32,
        update_at: i64,
        card: u32,
        role: CardImageRole,
        max_width: i32,
        max_height: i32,
    },
    /// A Markdown image of the signed post, found by its exact destination.
    #[cfg(any(target_os = "linux", target_os = "macos", target_os = "android"))]
    MessageImage {
        view: u32,
        update_at: i64,
        url: String,
        max_width: i32,
        max_height: i32,
    },
}
pub(super) enum Raster {
    #[cfg(any(target_os = "linux", target_os = "macos", target_os = "android"))]
    Draft(Arc<crate::device_document::SelectedDocument>, bool),
    Attachment(ImageRequest),
    #[cfg(any(target_os = "linux", target_os = "macos", target_os = "android"))]
    Card {
        observation: Arc<CardImageObservation>,
        place: PostImagePlace,
        width: i32,
        height: i32,
    },
}

impl RasterSource {
    pub(super) fn bind(
        self,
        owner: &Session,
    ) -> Result<(Raster, CancellationToken), ExchangeError> {
        let invalid = ExchangeError::InvalidExchangeState;
        match self {
            #[cfg(any(target_os = "linux", target_os = "macos", target_os = "android"))]
            Self::Draft {
                workspace,
                file,
                preview,
            } => {
                let (source, lifetime) = if preview {
                    super::media::selected_source(owner, workspace, file).map_err(|_| invalid)?
                } else {
                    super::draft_files::image_selection(owner, workspace, file)
                        .map_err(|_| invalid)?
                };
                Ok((Raster::Draft(source, preview), lifetime))
            }
            Self::Attachment { request } => {
                if !crate::rest::is_mattermost_id(&request.file_id)
                    || request.max_width <= 0
                    || request.max_height <= 0
                {
                    return Err(invalid);
                }
                Ok((Raster::Attachment(request), owner.lifetime.child_token()))
            }
            #[cfg(any(target_os = "linux", target_os = "macos", target_os = "android"))]
            Self::Card {
                view,
                update_at,
                card,
                role,
                max_width,
                max_height,
            } => bind_post_image(
                owner,
                view,
                update_at,
                CardImagePlace {
                    card: card as usize,
                    role,
                }
                .into(),
                (max_width, max_height),
            ),
            #[cfg(any(target_os = "linux", target_os = "macos", target_os = "android"))]
            Self::MessageImage {
                view,
                update_at,
                url,
                max_width,
                max_height,
            } => bind_post_image(
                owner,
                view,
                update_at,
                PostImagePlace::message(url).ok_or(invalid)?,
                (max_width, max_height),
            ),
        }
    }
}

#[cfg(any(target_os = "linux", target_os = "macos", target_os = "android"))]
fn bind_post_image(
    owner: &Session,
    view: u32,
    update_at: i64,
    place: PostImagePlace,
    (width, height): (i32, i32),
) -> Result<(Raster, CancellationToken), ExchangeError> {
    let invalid = ExchangeError::InvalidExchangeState;
    if width <= 0 || height <= 0 {
        return Err(invalid);
    }
    let observation =
        super::card_image::observe_resource(owner, view, update_at).map_err(|_| invalid)?;
    let lifetime = observation.lifetime();
    Ok((
        Raster::Card {
            observation,
            place,
            width,
            height,
        },
        lifetime,
    ))
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct PictureInfo {
    pub(super) source_width: u32,
    pub(super) source_height: u32,
    pub(super) format: u32,
    pub(super) original_digest: [u8; 32],
    /// The original can be served as an animation derived from this grant.
    pub(super) animated: bool,
}

/// Source pixels the WebView accepts for a decoded frame.
#[cfg(any(target_os = "linux", target_os = "macos", target_os = "android"))]
const MAX_ANIMATED_PIXELS: u64 = 33_177_600;

/// A source the signed post allows to animate (a Markdown image or an image
/// link preview) animates when its isolated decoder found a GIF and its signed
/// metadata counts more than one frame.
#[cfg(any(target_os = "linux", target_os = "macos", target_os = "android"))]
fn animates(frame: &crate::rest::card_image_sources::CardImageRaster) -> bool {
    frame.format == crate::pdf::CardImageFormat::Gif
        && frame.animation_frames.is_some_and(|count| count > 1)
        && u64::from(frame.source_width) * u64::from(frame.source_height) <= MAX_ANIMATED_PIXELS
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum ImageFailure {
    Status(StatusCode),
    Withdrawn,
}

impl From<StatusCode> for ImageFailure {
    fn from(status: StatusCode) -> Self {
        Self::Status(status)
    }
}

impl ImageFailure {
    pub(super) fn status(self) -> StatusCode {
        match self {
            Self::Status(status) => status,
            Self::Withdrawn => StatusCode::GONE,
        }
    }
}

fn attachment_status(error: image_pixels::ImageError) -> ImageFailure {
    use StatusCode as S;
    use image_pixels::ImageError as E;
    let status = match error {
        E::Server { error, .. } => S::from_u16(error.status_code)
            .ok()
            .filter(|status| status.is_client_error() || status.is_server_error())
            .unwrap_or(S::BAD_GATEWAY),
        E::Invalid => S::UNPROCESSABLE_ENTITY,
        E::Bounds => S::PAYLOAD_TOO_LARGE,
        E::Unsupported => S::UNSUPPORTED_MEDIA_TYPE,
        E::Storage => S::INTERNAL_SERVER_ERROR,
        E::Busy => S::SERVICE_UNAVAILABLE,
        E::Transport { .. } | E::UnexpectedStatus { .. } => S::BAD_GATEWAY,
        E::Closed => return ImageFailure::Withdrawn,
        #[cfg(any(target_os = "linux", target_os = "macos", target_os = "android"))]
        E::Cancelled | E::Superseded | E::Unavailable => return ImageFailure::Withdrawn,
    };
    status.into()
}

#[cfg(any(target_os = "linux", target_os = "macos", target_os = "android"))]
pub(super) fn card_image_status(
    error: crate::rest::card_image_sources::CardImageRasterError,
) -> StatusCode {
    use crate::rest::{
        TransportError,
        card_image_delivery::CardImageDeliveryError as Delivery,
        card_image_sources::{CardImageError as Selection, CardImageRasterError},
    };
    match error {
        CardImageRasterError::Delivery(Delivery::Selection(Selection::Status(504))) => {
            StatusCode::GATEWAY_TIMEOUT
        }
        CardImageRasterError::Delivery(
            Delivery::Selection(
                Selection::Status(408 | 429 | 500..=599)
                | Selection::Transport(TransportError::Network),
            )
            | Delivery::Status(408 | 429 | 500..=599)
            | Delivery::Transport(TransportError::Network),
        ) => StatusCode::SERVICE_UNAVAILABLE,
        CardImageRasterError::Delivery(Delivery::Selection(
            Selection::Unavailable | Selection::Transport(TransportError::SessionUnavailable),
        )) => StatusCode::FORBIDDEN,
        CardImageRasterError::Delivery(Delivery::Selection(Selection::VersionMismatch)) => {
            StatusCode::CONFLICT
        }
        CardImageRasterError::Delivery(Delivery::Selection(Selection::Superseded)) => {
            StatusCode::GONE
        }
        _ => StatusCode::BAD_GATEWAY,
    }
}

impl Raster {
    pub(super) async fn read<R: tauri::Runtime>(
        &self,
        app: &tauri::AppHandle<R>,
        http: &RestConnection,
        sessions: &AccountSessions,
        cancel: &CancellationToken,
    ) -> Result<(Response<Vec<u8>>, Option<PictureInfo>), ImageFailure> {
        use StatusCode as S;
        let mut attachment = None;
        let mut delivery = None;
        let (width, height, pixels, info) = match self {
            #[cfg(any(target_os = "linux", target_os = "macos", target_os = "android"))]
            Self::Draft(source, preview) => {
                use tauri::Manager;
                let cache_dir = app
                    .path()
                    .app_cache_dir()
                    .map_err(|_| S::INTERNAL_SERVER_ERROR)?;
                let render = crate::pdf::card_reader(app);
                let frame =
                    super::draft_image::raster(source, &cache_dir, cancel, *preview, render)
                        .await?;
                (frame.0, frame.1, frame.2, None)
            }
            Self::Attachment(request) => {
                let image_pixels::AttachmentPixels {
                    mut bytes,
                    read,
                    delivery: handoff,
                } = image_pixels::representation(app, http, sessions, request, cancel)
                    .await
                    .map_err(attachment_status)?;
                delivery = handoff;
                if bytes.is_empty() {
                    read.confirm()
                        .await
                        .map_err(|error| attachment_status(error.into()))?;
                    return Err(S::NO_CONTENT.into());
                }
                attachment = Some(read);
                let header = bytes.get(..8).ok_or(S::UNPROCESSABLE_ENTITY)?;
                let w = u32::from_le_bytes(header[..4].try_into().unwrap());
                let h = u32::from_le_bytes(header[4..].try_into().unwrap());
                (w, h, bytes.split_off(8), None)
            }
            #[cfg(any(target_os = "linux", target_os = "macos", target_os = "android"))]
            Self::Card {
                observation,
                place,
                width,
                height,
            } => {
                let frame = observation
                    .raster(
                        place.clone(),
                        *width,
                        *height,
                        cancel,
                        crate::pdf::card_reader(app),
                    )
                    .await
                    .map_err(card_image_status)?
                    .ok_or(S::NO_CONTENT)?;
                let info = PictureInfo {
                    source_width: frame.source_width,
                    source_height: frame.source_height,
                    format: frame.format as u32,
                    original_digest: frame.original_digest,
                    animated: animates(&frame),
                };
                (frame.width, frame.height, frame.rgba, Some(info))
            }
        };
        let png = tauri::async_runtime::spawn_blocking(move || encode_png(width, height, &pixels))
            .await
            .map_err(|_| S::INTERNAL_SERVER_ERROR)??;
        if let Some(read) = attachment {
            read.confirm()
                .await
                .map_err(|error| attachment_status(error.into()))?;
        }
        #[cfg(any(target_os = "linux", target_os = "macos", target_os = "android"))]
        if let Self::Card {
            observation, place, ..
        } = self
        {
            observation
                .select(std::slice::from_ref(place))
                .await
                .map_err(|error| card_image_status(error.into()))?;
        }
        let mut response = Response::builder();
        if let Some(delivery) = delivery {
            response = response.extension(delivery);
        }
        // The native fixture samples the returned PNG in a canvas.
        #[cfg(feature = "webview-check")]
        let response = response.header("Access-Control-Allow-Origin", "*");
        Ok((
            response
                .header("Content-Type", "image/png")
                .header("Cache-Control", "private, no-store")
                .header("X-Content-Type-Options", "nosniff")
                .body(png)
                .unwrap(),
            info,
        ))
    }
}
fn encode_png(w: u32, h: u32, rgba: &[u8]) -> Result<Vec<u8>, StatusCode> {
    let pixels = u64::from(w) * u64::from(h);
    if pixels == 0 || pixels > 1_048_576 || rgba.len() != pixels as usize * 4 {
        return Err(StatusCode::UNPROCESSABLE_ENTITY);
    }
    let mut png = Vec::new();
    let mut encoder = png::Encoder::new(&mut png, w, h);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    encoder.set_compression(png::Compression::Fast);
    let mut writer = encoder
        .write_header()
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    writer
        .write_image_data(rgba)
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    writer
        .finish()
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    Ok(png)
}

#[cfg(test)]
mod tests {
    #[cfg(any(target_os = "linux", target_os = "macos", target_os = "android"))]
    #[test]
    fn card_image_confirmation_distinguishes_network_from_lost_access() {
        use super::{StatusCode, card_image_status};
        use crate::rest::{TransportError, card_image_sources::CardImageError};
        for (error, expected) in [
            (
                CardImageError::Transport(TransportError::Network),
                StatusCode::SERVICE_UNAVAILABLE,
            ),
            (CardImageError::Status(502), StatusCode::SERVICE_UNAVAILABLE),
            (CardImageError::Status(504), StatusCode::GATEWAY_TIMEOUT),
            (CardImageError::Unavailable, StatusCode::FORBIDDEN),
            (
                CardImageError::Transport(TransportError::SessionUnavailable),
                StatusCode::FORBIDDEN,
            ),
            (CardImageError::VersionMismatch, StatusCode::CONFLICT),
            (CardImageError::Superseded, StatusCode::GONE),
        ] {
            assert_eq!(card_image_status(error.into()), expected);
        }
    }

    #[cfg(any(target_os = "linux", target_os = "macos", target_os = "android"))]
    #[test]
    fn message_image_source_names_only_its_view_version_and_destination() {
        use super::RasterSource;
        let url = "https://chat.example.test/api/v4/image?url=x";
        let wire = || {
            serde_json::json!({
                "kind": "messageImage", "view": 3, "updateAt": 400, "url": url,
                "maxWidth": 640, "maxHeight": 480,
            })
        };
        let source: RasterSource = serde_json::from_value(wire()).unwrap();
        assert!(matches!(
            source,
            RasterSource::MessageImage { view: 3, update_at: 400, url: ref read, .. } if read == url
        ));
        for (name, value) in [
            ("card", serde_json::json!(0)),
            ("role", serde_json::json!("image")),
            ("bytes", serde_json::json!("AAAA")),
        ] {
            let mut source = wire();
            source[name] = value;
            assert!(serde_json::from_value::<RasterSource>(source).is_err());
        }
    }

    #[cfg(any(target_os = "linux", target_os = "macos", target_os = "android"))]
    #[test]
    fn only_a_counted_multi_frame_gif_the_post_allows_animates() {
        use super::animates;
        use crate::{pdf::CardImageFormat, rest::card_image_sources::CardImageRaster};
        let frame = |format, animation_frames, source_width, source_height| CardImageRaster {
            original_digest: [0; 32],
            source_width,
            source_height,
            format,
            animation_frames,
            width: 1,
            height: 1,
            rgba: vec![0; 4],
        };
        assert!(animates(&frame(CardImageFormat::Gif, Some(2), 7680, 4320)));
        // `None` also stands for a counted GIF in a place that stays still.
        for (format, frames, width, height) in [
            (CardImageFormat::Png, Some(2), 2, 2),
            (CardImageFormat::Webp, Some(9), 2, 2),
            (CardImageFormat::Gif, Some(1), 2, 2),
            (CardImageFormat::Gif, Some(0), 2, 2),
            (CardImageFormat::Gif, None, 2, 2),
            (CardImageFormat::Gif, Some(2), 7681, 4320),
        ] {
            assert!(!animates(&frame(format, frames, width, height)));
        }
    }

    #[test]
    fn upstream_gone_is_a_terminal_response() {
        use super::{ImageFailure, StatusCode, attachment_status, image_pixels};
        let server = image_pixels::ImageError::Server {
            error: crate::app_error::PublicError {
                status_code: 410,
                id: None,
                message: None,
                request_id: None,
            },
            history_limited: false,
        };
        assert_eq!(
            attachment_status(server),
            ImageFailure::Status(StatusCode::GONE)
        );
        assert_eq!(
            attachment_status(image_pixels::ImageError::Closed),
            ImageFailure::Withdrawn
        );
    }

    #[test]
    fn prepared_raster_preserves_pixels_and_bounds() {
        let rgba = [11, 121, 73, 127, 241, 0, 9, 255];
        let bytes = super::encode_png(2, 1, &rgba).unwrap();
        let mut reader = png::Decoder::new(std::io::Cursor::new(bytes))
            .read_info()
            .unwrap();
        let mut decoded = vec![0; reader.output_buffer_size().unwrap()];
        reader.next_frame(&mut decoded).unwrap();
        assert_eq!(decoded, rgba);
        assert!(super::encode_png(1, 1, &rgba).is_err());
    }
}
