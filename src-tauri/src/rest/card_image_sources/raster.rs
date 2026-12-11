use super::{
    CardImageDeliveryError, CardImageError, CardImageObservation, NativeHttp, PostImagePlace,
    TransportError, anonymous_client,
};
use crate::pdf::{self, CardFrame, CardImageFormat, PdfError};
use std::{fmt, fs::File, io::Write, path::Path};
use tokio_util::sync::CancellationToken;

#[cfg(any(
    all(test, target_os = "macos"),
    all(feature = "native-http-check", target_os = "android")
))]
mod checks;

#[derive(Debug, PartialEq, Eq)]
pub struct CardImageRaster {
    pub(crate) original_digest: [u8; 32],
    pub source_width: u32,
    pub source_height: u32,
    pub(crate) format: CardImageFormat,
    /// Frames counted by the server for a signed source that may animate.
    pub(crate) animation_frames: Option<u64>,
    pub width: u32,
    pub height: u32,
    /// Top-to-bottom, packed sRGB with straight alpha.
    pub rgba: Vec<u8>,
}

impl CardImageRaster {
    fn from_frame(
        frame: CardFrame,
        original_digest: [u8; 32],
        animation_frames: Option<u64>,
    ) -> Self {
        Self {
            original_digest,
            source_width: frame.source_width,
            source_height: frame.source_height,
            format: frame.format,
            animation_frames,
            width: frame.width,
            height: frame.height,
            rgba: frame.rgba,
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum CardImageRasterError {
    Delivery(CardImageDeliveryError),
    Bounds,
    Storage,
    Unavailable,
    Invalid,
}

impl fmt::Display for CardImageRasterError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Delivery(cause) => cause.fmt(f),
            Self::Bounds => f.write_str("Card image exceeds raster limits"),
            Self::Storage => f.write_str("Could not transfer the card image descriptor"),
            Self::Unavailable => f.write_str("Card image decoder is unavailable"),
            Self::Invalid => f.write_str("Invalid or unsupported card image"),
        }
    }
}

impl std::error::Error for CardImageRasterError {}

impl From<CardImageError> for CardImageRasterError {
    fn from(cause: CardImageError) -> Self {
        Self::Delivery(cause.into())
    }
}
impl From<CardImageDeliveryError> for CardImageRasterError {
    fn from(cause: CardImageDeliveryError) -> Self {
        Self::Delivery(cause)
    }
}
impl From<PdfError> for CardImageRasterError {
    fn from(cause: PdfError) -> Self {
        match cause {
            PdfError::RasterBounds | PdfError::Size => Self::Bounds,
            PdfError::Storage => Self::Storage,
            PdfError::Closed | PdfError::Unsupported => Self::Unavailable,
            _ => Self::Invalid,
        }
    }
}

impl CardImageObservation {
    /// Produce the bounded first frame from the selected card and occupied place.
    pub(crate) async fn raster(
        &self,
        place: impl Into<PostImagePlace>,
        max_width: i32,
        max_height: i32,
        cancel: &CancellationToken,
        render: impl FnOnce(File, i32, i32) -> Result<CardFrame, PdfError> + Send + 'static,
    ) -> Result<Option<CardImageRaster>, CardImageRasterError> {
        self.raster_with(
            place,
            (max_width, max_height),
            cancel,
            anonymous_client,
            render,
        )
        .await
    }

    async fn raster_with(
        &self,
        place: impl Into<PostImagePlace>,
        (width, height): (i32, i32),
        cancel: &CancellationToken,
        anonymous: impl FnOnce() -> Result<NativeHttp, TransportError>,
        render: impl FnOnce(File, i32, i32) -> Result<CardFrame, PdfError> + Send + 'static,
    ) -> Result<Option<CardImageRaster>, CardImageRasterError> {
        let place = place.into();
        let decoding = self.lifetime.child_token();
        let _stop_worker = decoding.clone().drop_guard();
        self.while_observed(cancel, CardImageDeliveryError::Cancelled.into(), async {
            if width <= 0 || height <= 0 {
                return Err(CardImageRasterError::Bounds);
            }
            let Some((source, image)) = self
                .read_place(
                    place,
                    cancel,
                    anonymous,
                    Some(&self.window.connection.card_image_cache),
                )
                .await?
            else {
                return Ok(None);
            };
            let directory = self
                .window
                .history
                .lock()
                .await
                .private_directory()
                .to_owned();
            use sha2::{Digest, Sha256};
            let original_digest = Sha256::digest(image.bytes.as_slice()).into();
            let bytes = image.bytes.clone();
            let frame = pdf::decode_image(decoding, move || {
                let file = private_descriptor(&directory, &bytes).map_err(|_| PdfError::Storage)?;
                render(file, width, height)
            })
            .await;
            self.confirmed_current().await?;
            let frame = frame?;
            // Local draft thumbnails also accept platform photo formats. A remote
            // message card retains the formats published by the server contract.
            if matches!(
                frame.format,
                CardImageFormat::Bmp | CardImageFormat::Tiff | CardImageFormat::Heif
            ) {
                return Err(CardImageRasterError::Invalid);
            }
            if let Some((url, policy)) = image.cache_entry {
                self.window
                    .connection
                    .card_image_cache
                    .insert(&url, policy, image.bytes);
            }
            Ok(Some(CardImageRaster::from_frame(
                frame,
                original_digest,
                source.frame_count.filter(|_| source.may_animate),
            )))
        })
        .await
    }

    /// Read the original bytes of a place again, preferring a fresh cached response.
    pub(crate) async fn original(
        &self,
        place: PostImagePlace,
        cancel: &CancellationToken,
    ) -> Result<Option<std::sync::Arc<Vec<u8>>>, CardImageDeliveryError> {
        let cache = &self.window.connection.card_image_cache;
        let image = self
            .read_place(place, cancel, anonymous_client, Some(cache))
            .await?;
        Ok(image.map(|(_, image)| image.bytes))
    }
}

fn private_descriptor(directory: &Path, bytes: &[u8]) -> std::io::Result<File> {
    let temporary = tempfile::NamedTempFile::new_in(directory)?;
    let reader = File::open(temporary.path())?;
    let (mut writer, path) = temporary.into_parts();
    // Unlink before writing any source bytes. The sandbox gets only the read-only end.
    path.close()?;
    writer.write_all(bytes)?;
    Ok(reader)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;
    use std::os::unix::fs::MetadataExt;

    #[cfg(target_os = "linux")]
    #[tokio::test]
    #[ignore = "uses the disposable private Mattermost channel and installed Debian reader"]
    async fn installed_private_card_access() -> Result<(), Box<dyn std::error::Error>> {
        use crate::authentication::NativeAuthentication;
        use crate::rest::{
            RestConnection,
            card_image_sources::{CardImagePlace, CardImageRole},
        };
        use crate::sessions::fixture::{TestVault, using};
        use std::{env, sync::Arc};

        let base = "https://lan:8065";
        let directory = tempfile::tempdir()?;
        let sessions = using(Arc::new(TestVault::with_history(
            directory.path().to_owned(),
        )));
        let login = serde_json::from_value(serde_json::json!({
            "login_id": "preview", "password": env::var("PREVIEW_PASSWORD")?,
        }))?;
        let user = NativeAuthentication::new(base)?
            .sign_in(&sessions, login)
            .await?;
        let connection = Arc::new(
            RestConnection::new(base)?
                .for_account(&sessions, user.user_id())
                .await?,
        );
        let window = connection
            .card_image_window(
                &sessions,
                &env::var("PREVIEW_CARD_CHANNEL")?,
                &env::var("PREVIEW_CARD_REPLY")?,
            )
            .await?;
        let observation = window.observe(env::var("PREVIEW_CARD_VERSION")?.parse()?)?;
        let result = observation
            .raster(
                CardImagePlace {
                    card: 0,
                    role: CardImageRole::Image,
                },
                64,
                64,
                &CancellationToken::new(),
                |file, w, h| pdf::card_image_pixels(Path::new("/usr/lib/Ummka"), file, w, h),
            )
            .await;
        match env::var("PREVIEW_CARD_ACCESS")?.as_str() {
            "allowed" => {
                let frame = result?.expect("fixture has a primary image");
                assert_eq!((frame.width, frame.height), (48, 32));
                // Card grants bind to this observation's lifetime. Closing the
                // native view invalidates the window and cancels existing readers.
                let reading = observation.lifetime();
                assert!(!reading.is_cancelled());
                window.invalidate();
                assert!(reading.is_cancelled());
            }
            "denied" => assert_eq!(result.map(|_| ()), Err(CardImageError::Unavailable.into())),
            other => panic!("unexpected fixture state {other}"),
        }
        Ok(())
    }

    #[test]
    fn descriptor_is_read_only_and_source_bytes_have_no_name() {
        let scratch = tempfile::tempdir().unwrap();
        let mut file = private_descriptor(scratch.path(), &[1, 2, 3]).unwrap();
        assert_eq!(std::fs::read_dir(scratch.path()).unwrap().count(), 0);
        assert_eq!(file.metadata().unwrap().nlink(), 0);
        assert!(file.write_all(&[4]).is_err());
        let mut bytes = Vec::new();
        file.read_to_end(&mut bytes).unwrap();
        assert_eq!(bytes, [1, 2, 3]);
    }
}
