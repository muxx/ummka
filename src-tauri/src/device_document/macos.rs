use super::*;
use objc2::rc::Retained;
use objc2_foundation::NSURL;

pub(super) struct ScopedUrl {
    url: Retained<NSURL>,
    started: bool,
}
impl Drop for ScopedUrl {
    fn drop(&mut self) {
        if self.started {
            // Balance precisely the successful start on this retained picker URL.
            unsafe { self.url.stopAccessingSecurityScopedResource() };
        }
    }
}

pub(super) fn selected_path(
    locator: &ScopedUrl,
) -> Result<std::path::PathBuf, DocumentUnavailable> {
    locator.url.to_file_path().ok_or(DocumentUnavailable)
}

impl SelectedDocument {
    pub async fn from_panel_url(url: Retained<NSURL>) -> Result<Arc<Self>, DocumentUnavailable> {
        tokio::task::spawn_blocking(move || {
            if !url.isFileURL() {
                return Err(DocumentUnavailable);
            }
            // Ordinary local URLs can already be accessible without a security scope.
            let started = unsafe { url.startAccessingSecurityScopedResource() };
            super::desktop::selected(ScopedUrl { url, started })
        })
        .await
        .map_err(|_| DocumentUnavailable)?
    }
}
