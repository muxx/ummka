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
            let _ = tauri::async_runtime::spawn_blocking(move || {
                retained.lock().unwrap().take();
            })
            .await;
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
        if let Err(error) = owner
            .with_history(sessions, |history| history.read(|_| Ok(())))
            .await
        {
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
    let (native, pages) = tauri::async_runtime::spawn_blocking(move || Document::open(file))
        .await
        .map_err(|_| PdfError::Storage)??;
    let document = OpenDocument::new(native, pages, lifetime);
    document.check(owner, &sessions).await?;
    let id = owner.open_resources()?.add(document);
    Ok(OpenResult {
        document: id,
        pages,
    })
}

async fn at_page<R: Runtime, T: Send + 'static>(
    webview: &Webview<R>,
    rid: ResourceId,
    document: ResourceId,
    number: i32,
    operation: impl FnOnce(&Document) -> Result<T, PdfError> + Send + 'static,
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
    let native = doc.native.clone();
    let lifetime = doc.lifetime.clone();
    let work = tauri::async_runtime::spawn_blocking(move || {
        let guard = native.lock().unwrap();
        if lifetime.is_cancelled() {
            return Err(PdfError::Closed);
        }
        operation(guard.as_ref().ok_or(PdfError::Closed)?)
    });
    let result = tokio::select! {
        biased;
        _ = doc.lifetime.cancelled() => return Err(PdfError::Closed),
        result = work => result.map_err(|_| PdfError::Closed)?,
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
    tauri::async_runtime::spawn_blocking(move || {
        doc.native.lock().unwrap().take();
    })
    .await
    .map_err(|_| PdfError::Closed)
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
mod lifecycle_tests {
    use super::*;
    use crate::{
        history::AccountHistory,
        rest::RestConnection,
        sessions::{Account, fixture},
    };
    use std::time::Duration;
    use tauri::WebviewWindowBuilder;

    #[test]
    fn closing_a_pending_cached_open_keeps_the_account_active() {
        check_open_cancellation(false);
    }

    #[cfg(target_os = "linux")]
    #[test]
    #[ignore = "uses the installed Debian reader"]
    fn installed_pending_open_is_cancelled_by_its_caller() {
        check_open_cancellation(true);
    }

    fn check_open_cancellation(installed: bool) {
        let app = crate::build(tauri::test::mock_builder(), crate::context()).unwrap();
        let window = WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        let view: &Webview<_> = window.as_ref();
        tauri::async_runtime::block_on(async {
            let storage = tempfile::tempdir().unwrap();
            let site = "https://pdf.example.test";
            let user = "a".repeat(26);
            let sessions = fixture::using(Arc::new(fixture::TestVault::default()));
            sessions
                .activate(site, &user, "fixture-token")
                .await
                .unwrap();
            let signed = RestConnection::new(site)
                .unwrap()
                .for_account(&sessions, &user)
                .await
                .unwrap();
            let owner = Session::new(signed);
            let account = owner.lifetime.clone();
            let mut cached =
                AccountHistory::open(storage.path(), &Account::new(site, &user).unwrap()).unwrap();
            let id = "f".repeat(26);
            let crate::history::originals::OriginalStart::Write(attempt, mut writer) =
                cached.start_original(&id).unwrap()
            else {
                panic!("empty history");
            };
            std::io::Write::write_all(
                &mut writer,
                include_bytes!("../../../scripts/native-http/fixtures/to-unicode.pdf"),
            )
            .unwrap();
            drop(writer);
            cached.publish_original(attempt, || Ok(())).unwrap();
            let history = Arc::new(tokio::sync::Mutex::new(cached));
            assert!(owner.history.set(Arc::downgrade(&history)).is_ok());
            let rid = view.resources_table().add(owner);
            let operation = super::super::media::prepare_message_media(view.clone(), rid).unwrap();
            let opening = open_cached_pdf(view.clone(), rid, id, None, Some(operation));
            let close = || {
                super::super::media::close_message_media(view.clone(), rid, operation).unwrap();
            };
            #[cfg(target_os = "linux")]
            if installed {
                use rustix::process::{Signal, WaitOptions, kill_process, waitpid};
                assert_eq!(
                    view.path().resource_dir().unwrap(),
                    std::path::Path::new("/usr/lib/Ummka")
                );
                let (send, mut received) = tokio::sync::mpsc::unbounded_channel();
                let stop = Box::new(move |pid| {
                    kill_process(pid, Signal::STOP).unwrap();
                    assert!(
                        waitpid(Some(pid), WaitOptions::UNTRACED)
                            .unwrap()
                            .unwrap()
                            .1
                            .stopped()
                    );
                    send.send(pid).unwrap();
                });
                let opening = crate::pdf::ON_READER_SPAWN.scope(stop, opening);
                tokio::pin!(opening);
                // Poll the real command until it has sent Open to the stopped reader
                // and is waiting for its reply without a document ID.
                let pid = tokio::select! {
                    biased;
                    _ = &mut opening => panic!("stopped reader replied"),
                    pid = tokio::time::timeout(Duration::from_secs(5), received.recv()) => pid.unwrap().unwrap(),
                };
                close();
                assert!(matches!(
                    tokio::time::timeout(Duration::from_secs(2), opening)
                        .await
                        .unwrap(),
                    Err(PdfError::Closed)
                ));
                let proc = std::path::PathBuf::from(format!("/proc/{}", pid.as_raw_nonzero()));
                tokio::time::timeout(Duration::from_secs(3), async {
                    while proc.exists() {
                        tokio::time::sleep(Duration::from_millis(5)).await;
                    }
                })
                .await
                .unwrap();
                assert!(!account.is_cancelled());
                return;
            }
            assert!(!installed);
            let _gate = history.lock().await;
            tokio::pin!(opening);
            tokio::select! { biased; _ = &mut opening => panic!("cached open must be pending"), () = async {} => {} }
            close();
            assert!(matches!(
                tokio::time::timeout(Duration::from_secs(2), opening)
                    .await
                    .unwrap(),
                Err(PdfError::Closed)
            ));
            assert!(!account.is_cancelled());
        });
    }

    #[tokio::test]
    #[cfg(target_os = "linux")]
    #[ignore = "uses the installed Debian reader"]
    async fn installed_reader_exit_releases_the_open_resource() {
        use std::{io::Write, path::Path};
        let mut file = tempfile::NamedTempFile::new().unwrap();
        file.write_all(include_bytes!(
            "../../../scripts/native-http/fixtures/to-unicode.pdf"
        ))
        .unwrap();
        let account = CancellationToken::new();
        let lifetime = account.child_token();
        let (reader, pages) = Document::open(
            std::fs::File::open(file.path()).unwrap(),
            Path::new("/usr/lib/Ummka"),
            &lifetime,
        )
        .await
        .unwrap();
        let pid = reader.pid;
        let resource = OpenDocument::new(reader, pages, lifetime);
        rustix::process::kill_process(pid, rustix::process::Signal::KILL).unwrap();
        let proc = std::path::PathBuf::from(format!("/proc/{}", pid.as_raw_nonzero()));
        tokio::time::timeout(Duration::from_secs(3), async {
            resource.lifetime.cancelled().await;
            while proc.exists() || resource.native.lock().unwrap().is_some() {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .unwrap();
        assert!(resource.native.lock().unwrap().is_none());
        assert!(!account.is_cancelled());
    }
}
