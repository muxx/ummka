use serde::{Deserialize, Serialize};
mod raster;
#[cfg(any(
    all(test, target_os = "linux"),
    all(feature = "native-http-check", target_os = "android")
))]
pub(crate) mod webp_check;
pub(crate) use raster::Region;
mod decoder;
pub(crate) use decoder::decode_image;

#[cfg(target_os = "android")]
mod android;
#[cfg(target_os = "android")]
pub(crate) use android::{Document, card_image_pixels, image_pixels};
#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
pub(crate) use macos::{Document, card_image_pixels, image_pixels};
#[cfg(any(target_os = "linux", target_os = "macos", target_os = "android"))]
pub(crate) use raster::{CardFrame, CardImageFormat};

#[cfg(any(target_os = "linux", target_os = "macos", target_os = "android"))]
pub(crate) fn card_reader<R: tauri::Runtime>(
    _app: &tauri::AppHandle<R>,
) -> impl FnOnce(std::fs::File, i32, i32) -> Result<CardFrame, PdfError> + Send + 'static {
    #[cfg(target_os = "linux")]
    {
        use tauri::Manager;
        let resources = _app.path().resource_dir().map_err(|_| PdfError::Storage);
        move |file, w, h| card_image_pixels(&resources?, file, w, h)
    }
    #[cfg(not(target_os = "linux"))]
    card_image_pixels
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum PdfError {
    Missing,
    Password,
    Invalid,
    Size,
    Page,
    TextLimit,
    RasterBounds,
    Closed,
    Storage,
    Unsupported,
}

#[derive(Debug, Serialize, Deserialize)]
pub(crate) struct PageSize {
    pub(crate) width: f64,
    pub(crate) height: f64,
}

#[derive(Debug, Serialize, Deserialize)]
pub(crate) struct Page {
    #[serde(flatten)]
    pub(crate) size: PageSize,
    pub(crate) text: String,
}

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "linux")]
pub(crate) use linux::{
    Document, PageClient,
    image::{card_image_pixels, image_pixels},
};
#[cfg(all(test, target_os = "linux"))]
pub(crate) use linux::{ON_READER_SPAWN, PAUSE_RASTER_AFTER_PIXEL};
#[cfg(not(any(target_os = "macos", target_os = "android", target_os = "linux")))]
pub(crate) struct Document;
#[cfg(not(any(target_os = "macos", target_os = "android", target_os = "linux")))]
impl Document {
    pub(crate) fn open(_: std::fs::File) -> Result<(Self, i32), PdfError> {
        Err(PdfError::Unsupported)
    }
    pub(crate) fn render(&self, _: i32, region: Region) -> Result<Vec<u8>, PdfError> {
        region.byte_length()?;
        Err(PdfError::Unsupported)
    }
    pub(crate) fn size(&self, _: i32) -> Result<PageSize, PdfError> {
        Err(PdfError::Unsupported)
    }
    pub(crate) fn read(&self, _: i32) -> Result<Page, PdfError> {
        Err(PdfError::Unsupported)
    }
}

#[cfg(not(any(target_os = "macos", target_os = "android", target_os = "linux")))]
pub(crate) fn image_pixels(_: std::fs::File, _: i32, _: i32) -> Result<Vec<u8>, PdfError> {
    Err(PdfError::Unsupported)
}
