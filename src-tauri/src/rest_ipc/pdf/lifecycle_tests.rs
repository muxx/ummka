use super::*;
use crate::{
    history::AccountHistory,
    rest::RestConnection,
    sessions::{Account, fixture},
};
use std::time::Duration;
use tauri::WebviewWindowBuilder;

#[tokio::test]
async fn cancellation_releases_a_completed_blocking_open_off_the_command_thread() {
    struct Handle(Option<tokio::sync::oneshot::Sender<std::thread::ThreadId>>);
    impl Drop for Handle {
        fn drop(&mut self) {
            let _ = self.0.take().unwrap().send(std::thread::current().id());
        }
    }
    let (closed, thread) = tokio::sync::oneshot::channel();
    let pending = blocking_open(move || Ok((Handle(Some(closed)), 1)));
    tokio::time::timeout(Duration::from_secs(3), async {
        while !pending.is_finished() {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    let caller = std::thread::current().id();
    drop(pending);
    assert_ne!(
        tokio::time::timeout(Duration::from_secs(3), thread)
            .await
            .unwrap()
            .unwrap(),
        caller
    );
}

#[test]
fn closing_a_pending_cached_open_keeps_the_account_active() {
    check_open_cancellation(Scenario::History);
}

#[cfg(target_os = "linux")]
#[test]
#[ignore = "uses the installed Debian reader"]
fn installed_pending_open_is_cancelled_by_its_caller() {
    check_open_cancellation(Scenario::Cached);
}

#[cfg(target_os = "linux")]
#[test]
#[ignore = "uses the installed Debian reader"]
fn installed_draft_opens_and_revocation_cancels_the_reader() {
    check_open_cancellation(Scenario::Selected);
}

#[cfg(target_os = "linux")]
#[test]
#[ignore = "uses the installed Debian reader"]
fn installed_draft_revocation_interrupts_final_history_check() {
    check_open_cancellation(Scenario::SelectedAfterReply);
}

#[cfg(target_os = "linux")]
#[test]
#[ignore = "uses the installed reader and an isolated Tauri runtime"]
fn installed_close_reaps_while_blocking_io_is_busy() {
    // Tauri's process-wide runtime can only be installed once.
    const PRIVATE: &str = "UMMKA_PDF_SINGLE_BLOCKING_SLOT_TEST";
    if std::env::var_os(PRIVATE).is_none() {
        let status = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "rest_ipc::pdf::lifecycle_tests::installed_close_reaps_while_blocking_io_is_busy",
                "--exact",
                "--ignored",
            ])
            .env(PRIVATE, "1")
            .status()
            .unwrap();
        assert!(status.success());
        return;
    }
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .max_blocking_threads(1)
        .enable_all()
        .build()
        .unwrap();
    tauri::async_runtime::set(runtime.handle().clone());
    check_open_cancellation(Scenario::BusyClose);
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Scenario {
    History,
    #[cfg(target_os = "linux")]
    Cached,
    #[cfg(target_os = "linux")]
    Selected,
    #[cfg(target_os = "linux")]
    SelectedAfterReply,
    #[cfg(target_os = "linux")]
    BusyClose,
    #[cfg(target_os = "linux")]
    RasterClose,
    #[cfg(target_os = "linux")]
    RasterLogout,
}

fn check_open_cancellation(scenario: Scenario) {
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
            include_bytes!("../../../../scripts/native-http/fixtures/to-unicode.pdf"),
        )
        .unwrap();
        drop(writer);
        cached.publish_original(attempt, || Ok(())).unwrap();
        let history = Arc::new(tokio::sync::Mutex::new(cached));
        assert!(owner.history.set(Arc::downgrade(&history)).is_ok());
        let rid = view.resources_table().add(owner);
        let operation = super::super::media::prepare_message_media(view.clone(), rid).unwrap();
        let close = || {
            super::super::media::close_message_media(view.clone(), rid, operation).unwrap();
        };
        #[cfg(target_os = "linux")]
        if scenario != Scenario::History {
            assert_eq!(
                view.path().resource_dir().unwrap(),
                std::path::Path::new("/usr/lib/Ummka")
            );
            if matches!(scenario, Scenario::RasterClose | Scenario::RasterLogout) {
                let ready = open_cached_pdf(view.clone(), rid, id, None, Some(operation))
                    .await
                    .unwrap();
                let doc = session(view, rid)
                    .unwrap()
                    .open_resources()
                    .unwrap()
                    .get::<OpenDocument>(ready.document)
                    .unwrap();
                let exited = doc.native.lock().unwrap().as_ref().unwrap().exited.clone();
                let region = Region {
                    page_width: 6400,
                    x: 0,
                    y: 0,
                    width: 1024,
                    height: 1024,
                };
                let (notify, mut received) = tokio::sync::mpsc::unbounded_channel();
                let tile = crate::pdf::PAUSE_RASTER_AFTER_PIXEL.scope(
                    notify,
                    render_cached_pdf_region(view.clone(), rid, ready.document, 1, region),
                );
                tokio::pin!(tile);
                tokio::time::timeout(Duration::from_secs(5), async {
                    tokio::select! {
                        _ = &mut tile => panic!("tile returned before closing the viewer"),
                        pixel = received.recv() => assert_eq!(pixel.unwrap(), [255; 4]),
                    }
                    if scenario == Scenario::RasterLogout {
                        super::super::close_rest_connection(view.clone(), rid).unwrap();
                    } else {
                        close_cached_pdf(view.clone(), rid, ready.document)
                            .await
                            .unwrap();
                    }
                    assert!(matches!(tile.await, Err(PdfError::Closed)));
                    exited.cancelled().await;
                })
                .await
                .unwrap();
                assert_eq!(account.is_cancelled(), scenario == Scenario::RasterLogout);
                return;
            }
            if scenario == Scenario::BusyClose {
                let mut documents = Vec::new();
                for _ in 0..2 {
                    let result =
                        open_cached_pdf(view.clone(), rid, id.clone(), None, Some(operation))
                            .await
                            .unwrap();
                    let resource = session(view, rid)
                        .unwrap()
                        .open_resources()
                        .unwrap()
                        .get::<OpenDocument>(result.document)
                        .unwrap();
                    let exited = resource
                        .native
                        .lock()
                        .unwrap()
                        .as_ref()
                        .unwrap()
                        .exited
                        .clone();
                    documents.push((result.document, resource.lifetime.clone(), exited));
                }
                let (started, occupied) = tokio::sync::oneshot::channel();
                let (release, gate) = std::sync::mpsc::channel();
                let slot = tauri::async_runtime::spawn_blocking(move || {
                    started.send(()).unwrap();
                    let _ = gate.recv_timeout(Duration::from_secs(8));
                });
                occupied.await.unwrap();
                tokio::time::timeout(Duration::from_secs(3), async {
                    documents[1].1.cancel();
                    close_cached_pdf(view.clone(), rid, documents[0].0)
                        .await
                        .unwrap();
                    for (_, _, exited) in &documents {
                        exited.cancelled().await;
                    }
                })
                .await
                .expect("both readers must be reaped before releasing the blocking slot");
                release.send(()).unwrap();
                slot.await.unwrap();
                close();
                assert!(!account.is_cancelled());
                return;
            }
            if matches!(scenario, Scenario::Selected | Scenario::SelectedAfterReply) {
                use crate::{
                    device_document::SelectedDocument,
                    rest_ipc::{draft_files, media},
                };
                let path = storage.path().join("draft.pdf");
                std::fs::write(
                    &path,
                    include_bytes!("../../../../scripts/native-http/fixtures/to-unicode.pdf"),
                )
                .unwrap();
                let workspace = draft_files::open(view, rid).unwrap();
                let draft = draft_files::DraftAddress::new("c".repeat(26), None).unwrap();
                let added = draft_files::add(
                    view,
                    rid,
                    workspace,
                    &draft,
                    256 * 1024 * 1024,
                    [SelectedDocument::from_selected_path(path)],
                )
                .await
                .unwrap();
                let [draft_files::AddResult::Added(file)] = added.as_slice() else {
                    panic!("missing selected PDF");
                };
                let preview =
                    media::open_draft_preview(view.clone(), rid, workspace, file.id).unwrap();
                let selection = preview.workspace.expect("local selection");
                let open = || {
                    open_cached_pdf(
                        view.clone(),
                        rid,
                        file.id.to_string(),
                        Some(selection),
                        Some(operation),
                    )
                };
                let ready = open().await.unwrap();
                assert_eq!(ready.pages, 4);
                let size = read_cached_pdf_page_size(view.clone(), rid, ready.document, 1)
                    .await
                    .unwrap()
                    .page;
                let page = read_cached_pdf_page(view.clone(), rid, ready.document, 1)
                    .await
                    .unwrap()
                    .page;
                assert_eq!((size.width, size.height), (320.0, 110.0));
                assert_eq!(
                    (page.size.width, page.size.height),
                    (size.width, size.height)
                );
                assert_eq!(page.text, "𝄞Я\r\nxЯ𝄞");
                let region = Region {
                    page_width: 320,
                    x: 0,
                    y: 0,
                    width: 2,
                    height: 2,
                };
                let tile = render_cached_pdf_region(view.clone(), rid, ready.document, 1, region)
                    .await
                    .unwrap();
                assert!(matches!(tauri::ipc::IpcResponse::body(tile).unwrap(),
                    tauri::ipc::InvokeResponseBody::Raw(bytes) if bytes == [255; 16]));
                close_cached_pdf(view.clone(), rid, ready.document)
                    .await
                    .unwrap();
                let revoke = || draft_files::remove(view, rid, workspace, &draft, file.id).unwrap();
                if scenario == Scenario::SelectedAfterReply {
                    let _gate = history.lock().await;
                    let baseline = Arc::strong_count(&history);
                    let opening = open();
                    tokio::pin!(opening);
                    // A selected file first acquires history after the page-count reply.
                    // with_history owns an Arc while it waits on the locked connection.
                    tokio::select! {
                        biased;
                        _ = &mut opening => panic!("open escaped the history gate"),
                        () = async {
                            tokio::time::timeout(Duration::from_secs(3), async {
                                while Arc::strong_count(&history) == baseline { tokio::task::yield_now().await; }
                            }).await.unwrap()
                        } => {}
                    }
                    revoke();
                    assert!(matches!(
                        tokio::time::timeout(Duration::from_secs(2), opening)
                            .await
                            .unwrap(),
                        Err(PdfError::Closed)
                    ));
                } else {
                    cancel_stopped_reader(open(), revoke).await;
                }
                close();
            } else {
                cancel_stopped_reader(
                    open_cached_pdf(view.clone(), rid, id, None, Some(operation)),
                    close,
                )
                .await;
            }
            assert!(!account.is_cancelled());
            return;
        }
        assert!(scenario == Scenario::History);
        let opening = open_cached_pdf(view.clone(), rid, id, None, Some(operation));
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
        "../../../../scripts/native-http/fixtures/to-unicode.pdf"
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

#[test]
#[cfg(target_os = "linux")]
#[ignore = "uses the installed Debian reader"]
fn installed_close_and_logout_interrupt_raster_delivery() {
    check_open_cancellation(Scenario::RasterClose);
    check_open_cancellation(Scenario::RasterLogout);
}

#[cfg(target_os = "linux")]
async fn cancel_stopped_reader(
    opening: impl Future<Output = Result<OpenResult, PdfError>>,
    revoke: impl FnOnce(),
) {
    use rustix::process::{Signal, WaitOptions, kill_process, waitpid};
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
    revoke();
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
}
