use super::{
    exchange::{ExchangeError, Session},
    session,
};
use crate::{
    pdf::{Document, Page, PageSize, PdfError, Region},
    rest::{TransportError, is_mattermost_id, original_cache::OriginalError},
    sessions::AccountSessions,
};
use serde::Serialize;
use std::sync::{Arc, Mutex};
use tauri::{Manager, Resource, ResourceId, Runtime, Webview};
use tokio_util::sync::CancellationToken;

impl From<ExchangeError> for PdfError {
    fn from(error: ExchangeError) -> Self {
        match error {
            ExchangeError::Transport(TransportError::HistoryStorageUnavailable) => Self::Storage,
            _ => Self::Closed,
        }
    }
}

// A completed blocking task can lose a race with viewer dismissal. Tokio
// drops its unread result on the caller, while XPC/Binder close can block.
#[cfg(any(not(target_os = "linux"), test))]
struct PendingNative<T: Send + 'static>(Option<T>);

#[cfg(any(not(target_os = "linux"), test))]
impl<T: Send + 'static> Drop for PendingNative<T> {
    fn drop(&mut self) {
        if let Some(native) = self.0.take() {
            tauri::async_runtime::spawn_blocking(move || drop(native));
        }
    }
}

#[cfg(any(not(target_os = "linux"), test))]
fn blocking_open<T: Send + 'static>(
    open: impl FnOnce() -> Result<(T, i32), PdfError> + Send + 'static,
) -> tokio::task::JoinHandle<Result<(PendingNative<T>, i32), PdfError>> {
    tokio::task::spawn_blocking(move || {
        open().map(|(native, pages)| (PendingNative(Some(native)), pages))
    })
}

struct OpenDocument {
    pages: i32,
    lifetime: CancellationToken,
    native: Arc<Mutex<Option<Document>>>,
}
impl Resource for OpenDocument {}
impl Drop for OpenDocument {
    fn drop(&mut self) {
        self.lifetime.cancel();
    }
}

async fn release_native(native: Arc<Mutex<Option<Document>>>) -> Result<(), PdfError> {
    let release = move || {
        native.lock().unwrap().take();
    };
    // Linux drops a socket and signals the async child supervisor. XPC and
    // Binder close synchronously and may wait for a native decoder.
    #[cfg(target_os = "linux")]
    release();
    #[cfg(not(target_os = "linux"))]
    tauri::async_runtime::spawn_blocking(release)
        .await
        .map_err(|_| PdfError::Closed)?;
    Ok(())
}

impl OpenDocument {
    fn new(document: Document, pages: i32, lifetime: CancellationToken) -> Self {
        #[cfg(target_os = "linux")]
        let exit = document.exited.clone();
        let native = Arc::new(Mutex::new(Some(document)));
        let end = lifetime.clone();
        let retained = native.clone();
        tauri::async_runtime::spawn(async move {
            #[cfg(target_os = "linux")]
            tokio::select! {
                _ = end.cancelled() => {},
                _ = exit.cancelled() => end.cancel(),
            }
            #[cfg(not(target_os = "linux"))]
            end.cancelled().await;
            let _ = release_native(retained).await;
        });
        Self {
            pages,
            lifetime,
            native,
        }
    }

    async fn check(&self, owner: &Session, sessions: &AccountSessions) -> Result<(), PdfError> {
        if self.lifetime.is_cancelled() {
            return Err(PdfError::Closed);
        }
        // Each read also observes a logout or replacement from another running copy.
        let observed = tokio::select! {
            biased;
            _ = self.lifetime.cancelled() => return Err(PdfError::Closed),
            result = owner.with_history(sessions, |history| history.read(|_| Ok(()))) => result,
        };
        if let Err(error) = observed {
            self.lifetime.cancel();
            return Err(error.into());
        }
        if self.lifetime.is_cancelled() {
            Err(PdfError::Closed)
        } else {
            Ok(())
        }
    }
}

#[derive(Serialize)]
pub(crate) struct OpenResult {
    document: ResourceId,
    pages: i32,
}
#[derive(Serialize)]
pub(crate) struct PageResult<T> {
    number: i32,
    #[serde(flatten)]
    page: T,
}

#[cfg(any(target_os = "macos", target_os = "android", target_os = "linux"))]
async fn selected_pdf_file(
    doc: &Arc<crate::device_document::SelectedDocument>,
    cache_dir: &std::path::Path,
) -> Result<std::fs::File, PdfError> {
    use tauri::http::StatusCode;
    super::selected_file::seekable(doc, cache_dir, 256 * 1024 * 1024)
        .await
        .map_err(|status| match status {
            StatusCode::GONE => PdfError::Missing,
            StatusCode::PAYLOAD_TOO_LARGE => PdfError::Size,
            _ => PdfError::Storage,
        })
}

#[tauri::command]
pub(crate) async fn open_cached_pdf<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    file_id: String,
    workspace: Option<ResourceId>,
    operation: Option<ResourceId>,
) -> Result<OpenResult, PdfError> {
    if workspace.is_none() && !is_mattermost_id(&file_id) {
        return Err(PdfError::Invalid);
    }
    let owner = session(&webview, rid)?;
    let pending = match operation {
        Some(id) => super::media::operation_lifetime(&owner, id).map_err(|_| PdfError::Closed)?,
        None => owner.lifetime.clone(),
    };
    tokio::select! {
        biased;
        _ = pending.cancelled() => Err(PdfError::Closed),
        result = open_document(&webview, &owner, file_id, workspace) => result,
    }
}

async fn open_document<R: Runtime>(
    webview: &Webview<R>,
    owner: &Session,
    file_id: String,
    workspace: Option<ResourceId>,
) -> Result<OpenResult, PdfError> {
    let sessions = webview.state::<AccountSessions>();
    #[cfg(any(target_os = "macos", target_os = "android", target_os = "linux"))]
    let selected = workspace
        .map(|rid| uuid::Uuid::parse_str(&file_id).map(|id| (rid, id)))
        .transpose()
        .map_err(|_| PdfError::Invalid)?;
    let cached = async {
        owner
            .with_history(&sessions, move |view| Ok(view.open_original(&file_id)))
            .await?
            .map_err(|error| match error {
                OriginalError::History(crate::history::HistoryError::StaleOwner)
                | OriginalError::Cancelled => PdfError::Closed,
                _ => PdfError::Storage,
            })?
            .ok_or(PdfError::Missing)
    };
    #[cfg(any(target_os = "macos", target_os = "android", target_os = "linux"))]
    let (file, lifetime) = if let Some((workspace, id)) = selected {
        let (doc, grant) =
            super::media::selected_source(owner, workspace, id).map_err(|_| PdfError::Missing)?;
        let dir = webview
            .path()
            .app_cache_dir()
            .map_err(|_| PdfError::Storage)?;
        let file = tokio::select! {
            biased; _ = grant.cancelled() => return Err(PdfError::Closed),
            result = selected_pdf_file(&doc, &dir) => result?,
        };
        (file, grant)
    } else {
        (cached.await?, owner.lifetime.child_token())
    };
    #[cfg(not(any(target_os = "macos", target_os = "android", target_os = "linux")))]
    let (file, lifetime) = (cached.await?, owner.lifetime.child_token());
    #[cfg(target_os = "linux")]
    let (native, pages) = {
        let resources = webview
            .path()
            .resource_dir()
            .map_err(|_| PdfError::Storage)?;
        Document::open(file, &resources, &lifetime).await?
    };
    #[cfg(not(target_os = "linux"))]
    let (mut pending, pages) = blocking_open(move || Document::open(file))
        .await
        .map_err(|_| PdfError::Storage)??;
    #[cfg(not(target_os = "linux"))]
    let native = pending
        .0
        .take()
        .expect("completed PDF open owns its document");
    let document = OpenDocument::new(native, pages, lifetime);
    document.check(owner, &sessions).await?;
    let id = owner.open_resources()?.add(document);
    Ok(OpenResult {
        document: id,
        pages,
    })
}

async fn at_page<
    R: Runtime,
    T: Send + 'static,
    #[cfg(target_os = "linux")] F: Future<Output = Result<T, PdfError>>,
>(
    webview: &Webview<R>,
    rid: ResourceId,
    document: ResourceId,
    number: i32,
    #[cfg(target_os = "linux")] operation: impl FnOnce(crate::pdf::PageClient) -> F,
    #[cfg(not(target_os = "linux"))] operation: impl FnOnce(&Document) -> Result<T, PdfError>
    + Send
    + 'static,
) -> Result<T, PdfError> {
    let owner = session(webview, rid)?;
    let doc = owner
        .open_resources()?
        .get::<OpenDocument>(document)
        .map_err(|_| PdfError::Closed)?;
    if !(1..=doc.pages).contains(&number) {
        return Err(PdfError::Page);
    }
    let sessions = webview.state::<AccountSessions>();
    doc.check(&owner, &sessions).await?;
    #[cfg(target_os = "linux")]
    let work = {
        let guard = doc.native.lock().unwrap();
        operation(guard.as_ref().ok_or(PdfError::Closed)?.client.clone())
    };
    #[cfg(not(target_os = "linux"))]
    let work = async {
        let native = doc.native.clone();
        let lifetime = doc.lifetime.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let guard = native.lock().unwrap();
            if lifetime.is_cancelled() {
                return Err(PdfError::Closed);
            }
            operation(guard.as_ref().ok_or(PdfError::Closed)?)
        })
        .await
        .map_err(|_| PdfError::Closed)?
    };
    let result = tokio::select! {
        biased;
        _ = doc.lifetime.cancelled() => return Err(PdfError::Closed),
        result = work => result,
    };
    doc.check(&owner, &sessions).await?;
    result
}

#[tauri::command]
pub(crate) async fn read_cached_pdf_page<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    document: ResourceId,
    number: i32,
) -> Result<PageResult<Page>, PdfError> {
    let page = at_page(&webview, rid, document, number, move |doc| doc.read(number)).await?;
    Ok(PageResult { number, page })
}

#[tauri::command]
pub(crate) async fn read_cached_pdf_page_size<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    document: ResourceId,
    number: i32,
) -> Result<PageResult<PageSize>, PdfError> {
    let page = at_page(&webview, rid, document, number, move |doc| doc.size(number)).await?;
    Ok(PageResult { number, page })
}

#[tauri::command]
pub(crate) async fn render_cached_pdf_region<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    document: ResourceId,
    number: i32,
    region: Region,
) -> Result<tauri::ipc::Response, PdfError> {
    at_page(&webview, rid, document, number, move |doc| {
        doc.render(number, region)
    })
    .await
    .map(tauri::ipc::Response::new)
}

#[tauri::command]
pub(crate) async fn close_cached_pdf<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    document: ResourceId,
) -> Result<(), PdfError> {
    // Retiring the connection cancels all of its document resources.
    let Ok(owner) = session(&webview, rid) else {
        return Ok(());
    };
    let doc = {
        let Ok(mut resources) = owner.open_resources() else {
            return Ok(());
        };
        let Ok(doc) = resources.take::<OpenDocument>(document) else {
            return Ok(());
        };
        doc
    };
    doc.lifetime.cancel();
    release_native(doc.native.clone()).await
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;
    use crate::{
        history::HistoryDatabase,
        rest::RestConnection,
        sessions::{
            Account,
            fixture::{TestVault, using},
        },
    };
    use std::path::Path;
    use std::process::Command;

    const PEER_ROOT: &str = "UMMKA_TEST_PDF_REVOKE_ROOT";
    const INSTALLATION: &str = "https://pdf-owner.example.test";
    const USER: &str = "Abc01234567890123456789012";

    #[tokio::test]
    async fn a_removed_selected_pdf_is_missing() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("selected.pdf");
        std::fs::write(&path, b"%PDF-1.7").unwrap();
        let url = objc2_foundation::NSURL::from_file_path(&path).unwrap();
        let doc = crate::device_document::SelectedDocument::from_panel_url(url)
            .await
            .unwrap();
        std::fs::remove_file(&path).unwrap();
        assert!(matches!(
            selected_pdf_file(&doc, dir.path()).await,
            Err(PdfError::Missing)
        ));
    }

    #[test]
    fn retire_pdf_owner_in_peer() {
        let Some(root) = std::env::var_os(PEER_ROOT) else {
            return;
        };
        let account = Account::new(INSTALLATION, USER).unwrap();
        HistoryDatabase::retire_existing(Path::new(&root), &account, true).unwrap();
    }

    #[tokio::test]
    async fn a_peer_retiring_the_generation_invalidates_an_already_checked_read() {
        let store = tempfile::tempdir().unwrap();
        let sessions = using(Arc::new(TestVault::with_history(store.path().to_owned())));
        sessions
            .activate(INSTALLATION, USER, "pdf-fixture")
            .await
            .unwrap();
        let signed = RestConnection::new(INSTALLATION)
            .unwrap()
            .for_account(&sessions, USER)
            .await
            .unwrap();
        let owner = Session::new(signed);
        let document = OpenDocument {
            pages: 1,
            lifetime: owner.lifetime.child_token(),
            native: Arc::new(Mutex::new(None)),
        };
        // A read's first check accepts this generation. A second process can
        // revoke it while decoding is outside the history/database guard.
        assert!(document.check(&owner, &sessions).await.is_ok());
        let child = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "rest_ipc::pdf::tests::retire_pdf_owner_in_peer"])
            .env(PEER_ROOT, store.path())
            .status()
            .unwrap();
        assert!(child.success());
        assert!(!owner.lifetime.is_cancelled());
        // The same check after decoding refuses that independently retired history.
        assert!(matches!(
            document.check(&owner, &sessions).await,
            Err(PdfError::Closed)
        ));
        assert!(document.lifetime.is_cancelled());
    }
}

#[cfg(all(test, any(target_os = "linux", target_os = "macos")))]
mod lifecycle_tests;
