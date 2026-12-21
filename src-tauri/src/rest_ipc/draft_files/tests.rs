use super::*;
use crate::{
    rest::RestConnection,
    rest_ipc::{clear_connections, close_rest_connection},
    sessions::{
        AccountSessions,
        fixture::{TestVault, using},
    },
};
use std::{future::ready, time::Duration};
use tauri::{App, Manager, WebviewWindow, WebviewWindowBuilder, test::MockRuntime};
use tokio::{io::AsyncReadExt, sync::oneshot};

const SERVER: &str = "https://chat.example.test";
const PEER: &str = "https://other.example.test";
const SIZE: u64 = 5;

fn fixture() -> (
    App<MockRuntime>,
    WebviewWindow<MockRuntime>,
    AccountSessions,
) {
    let app = tauri::test::mock_app();
    let window = WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    (app, window, using(Arc::new(TestVault::default())))
}

async fn signed(
    view: &Webview<MockRuntime>,
    sessions: &AccountSessions,
    base: &str,
    user: &str,
) -> ResourceId {
    let connection = RestConnection::new(base)
        .unwrap()
        .for_account(sessions, user)
        .await
        .unwrap();
    view.resources_table().add(Session::new(connection))
}

fn address(root: Option<&str>) -> DraftAddress {
    DraftAddress::new("c".repeat(26), root.map(|letter| letter.repeat(26))).unwrap()
}

async fn document(name: &str, bytes: &[u8]) -> Arc<SelectedDocument> {
    let info = DocumentInfo {
        name: name.into(),
        size: Some(bytes.len() as u64),
        mime_type: None,
    };
    SelectedDocument::from_pasted_image(info, bytes.to_vec())
        .await
        .unwrap()
}

fn added(result: AddResult) -> DraftFile {
    match result {
        AddResult::Added(file) => file,
        other => panic!("expected an attached file, got {other:?}"),
    }
}

#[tokio::test]
async fn edit_close_drops_only_its_own_source_and_rejects_pending_metadata() {
    let (_app, window, accounts) = fixture();
    let view = window.as_ref();
    let user = "a".repeat(26);
    accounts.activate(SERVER, &user, "first").await.unwrap();
    let rid = signed(view, &accounts, SERVER, &user).await;
    let session = account(view, rid).unwrap();
    let workspace = open_workspace(&session).unwrap();
    let channel = "c".repeat(26);
    let post = "p".repeat(26);
    let retained = "r".repeat(26);
    let open = || {
        let owner = open_edit(
            &session,
            workspace,
            channel.clone(),
            post.clone(),
            vec![retained.clone()],
        )
        .unwrap();
        DraftAddress::for_edit(
            channel.clone(),
            EditAddress {
                post_id: post.clone(),
                owner,
            },
        )
        .unwrap()
    };
    let first = open();
    let second = open();
    let forged = DraftAddress::for_edit(
        channel.clone(),
        EditAddress {
            post_id: "z".repeat(26),
            ..first.edit.clone().unwrap()
        },
    )
    .unwrap();
    assert_eq!(
        list_workspace(&session, workspace, &forged),
        Err(DraftFilesError::UnknownEditOwner)
    );
    assert_eq!(
        close_edit(&session, workspace, &forged),
        Err(DraftFilesError::UnknownEditOwner)
    );
    let another_channel =
        DraftAddress::for_edit("d".repeat(26), first.edit.clone().unwrap()).unwrap();
    assert_eq!(
        list_workspace(&session, workspace, &another_channel),
        Err(DraftFilesError::UnknownEditOwner)
    );
    assert!(matches!(
        stage::stage_in_workspace(
            &session,
            &accounts,
            workspace,
            first.clone(),
            None,
            vec![Uuid::new_v4()],
        )
        .await,
        Err(DraftFilesError::InvalidDraft)
    ));

    let source = document("chosen.txt", b"first").await;
    let weak = Arc::downgrade(&source);
    add_to_workspace(&session, workspace, &first, SIZE, [ready(Ok(source))])
        .await
        .unwrap();
    let neighbor = document("neighbor.txt", b"other").await;
    let other = Arc::downgrade(&neighbor);
    add_to_workspace(&session, workspace, &second, SIZE, [ready(Ok(neighbor))])
        .await
        .unwrap();
    assert!(snapshot(view, rid, workspace).unwrap().is_empty());

    let (started, waiting) = oneshot::channel();
    let (complete, metadata) = oneshot::channel();
    let pending = add_to_workspace(
        &session,
        workspace,
        &first,
        SIZE,
        [async move {
            started.send(()).unwrap();
            metadata.await.unwrap()
        }],
    );
    let prove_close = async {
        waiting.await.unwrap();
        close_edit(&session, workspace, &first).unwrap();
        assert!(weak.upgrade().is_none());
        assert!(other.upgrade().is_some());
        let reopened = open();
        assert!(
            list_workspace(&session, workspace, &reopened)
                .unwrap()
                .is_empty()
        );
        complete
    };
    let (result, complete) = tokio::join!(pending, prove_close);
    assert_eq!(result, Err(DraftFilesError::Cancelled));
    let late = document("late.txt", b"third").await;
    assert!(complete.send(Ok(late)).is_err());
    assert_eq!(
        list_workspace(&session, workspace, &first),
        Err(DraftFilesError::UnknownEditOwner)
    );
}

#[tokio::test]
async fn identical_metadata_keeps_chooser_order_and_each_address_owns_its_source() {
    assert!(DraftAddress::new("bad".into(), None).is_err());
    assert!(DraftAddress::new("c".repeat(26), Some("bad".into())).is_err());
    let (_app, window, accounts) = fixture();
    let view = window.as_ref();
    let user = "a".repeat(26);
    let other_user = "b".repeat(26);
    accounts.activate(SERVER, &user, "first").await.unwrap();
    accounts
        .activate(PEER, &other_user, "second")
        .await
        .unwrap();
    let rid = signed(view, &accounts, SERVER, &user).await;
    let peer = signed(view, &accounts, PEER, &other_user).await;
    let anonymous = view
        .resources_table()
        .add(Session::new(RestConnection::new(SERVER).unwrap()));
    assert_eq!(
        open(view, anonymous),
        Err(DraftFilesError::AccountUnavailable)
    );
    let ws = open(view, rid).unwrap();
    let another = open(view, rid).unwrap();
    let other = open(view, peer).unwrap();
    let sibling = crate::ipc_test::sibling(view);
    assert_eq!(
        open(&sibling, rid),
        Err(DraftFilesError::AccountUnavailable)
    );
    assert!(snapshot(view, rid, ws).unwrap().is_empty());

    let channel = address(None);
    let thread_one = address(Some("t"));
    let thread_two = address(Some("s"));
    let results = add(
        view,
        rid,
        ws,
        &channel,
        SIZE,
        [
            document("план.txt", b"first").await,
            document("план.txt", b"other").await,
        ]
        .into_iter()
        .map(|source| ready(Ok(source))),
    )
    .await
    .unwrap();
    let mut results = results.into_iter().map(added);
    let first = results.next().unwrap();
    let second = results.next().unwrap();
    assert_eq!(first.document, second.document);
    assert_ne!(first.id, second.id);
    assert_eq!(
        list(view, rid, ws, &channel).unwrap(),
        [first.clone(), second.clone()]
    );

    let first_source = source(view, rid, ws, &channel, first.id).unwrap();
    let mut first_reader = first_source.open().await.unwrap();
    let mut second_reader = source(view, rid, ws, &channel, second.id)
        .unwrap()
        .open()
        .await
        .unwrap();
    assert_eq!(first_reader.read_u8().await.unwrap(), b'f');
    let mut text = String::new();
    second_reader.read_to_string(&mut text).await.unwrap();
    assert_eq!(text, "other");

    for thread in [&thread_one, &thread_two] {
        assert!(list(view, rid, ws, thread).unwrap().is_empty());
        assert_eq!(
            source(view, rid, ws, thread, first.id).err(),
            Some(DraftFilesError::UnknownFile)
        );
        add(
            view,
            rid,
            ws,
            thread,
            SIZE,
            [ready(Ok(first_source.clone()))],
        )
        .await
        .unwrap();
    }
    assert_ne!(
        list(view, rid, ws, &thread_one).unwrap()[0].id,
        list(view, rid, ws, &thread_two).unwrap()[0].id
    );
    assert!(list(view, rid, another, &channel).unwrap().is_empty());
    assert!(list(view, peer, other, &channel).unwrap().is_empty());
    assert!(snapshot(view, rid, another).unwrap().is_empty());
    assert!(snapshot(view, peer, other).unwrap().is_empty());
    assert_eq!(
        snapshot(&sibling, rid, ws),
        Err(DraftFilesError::AccountUnavailable)
    );
    assert!(source(view, peer, ws, &channel, first.id).is_err());
    assert_eq!(
        remove(view, rid, another, &channel, first.id),
        Err(DraftFilesError::UnknownFile)
    );
    assert!(source(view, rid, ws, &channel, first.id).is_ok());
    remove(view, rid, ws, &channel, first.id).unwrap();
    assert_eq!(
        source(view, rid, ws, &channel, first.id).err(),
        Some(DraftFilesError::UnknownFile)
    );
    assert_eq!(list(view, rid, ws, &channel).unwrap(), [second]);
    drop(first_source);
    text.clear();
    first_reader.read_to_string(&mut text).await.unwrap();
    assert_eq!(text, "irst");
}

#[tokio::test]
async fn snapshot_records_only_accepted_changes_and_keeps_duplicate_names_in_order() {
    let (_app, window, accounts) = fixture();
    let view = window.as_ref();
    let user = "a".repeat(26);
    accounts.activate(SERVER, &user, "fixture").await.unwrap();
    let rid = signed(view, &accounts, SERVER, &user).await;
    let ws = open(view, rid).unwrap();
    let draft = address(Some("t"));
    let first = document("plan.txt", b"12345").await;
    let second = document("plan.txt", b"123").await;
    let lower = edit_time();
    let result = add(
        view,
        rid,
        ws,
        &draft,
        SIZE,
        [
            ready(Ok(first)),
            ready(Err(DocumentUnavailable)),
            ready(Ok(second)),
        ],
    )
    .await
    .unwrap();
    assert_eq!(result[1], AddResult::Unavailable);
    let selected = snapshot(view, rid, ws).unwrap();
    let [row] = selected.as_slice() else {
        panic!("one accepted address")
    };
    assert_eq!(row.channel_id, draft.channel_id);
    assert_eq!(row.root_id, draft.root_id);
    assert!((lower..=edit_time()).contains(&row.edited_at));
    assert_eq!(
        row.files,
        [
            SelectedFileSummary {
                name: "plan.txt".into(),
                size: Some(5)
            },
            SelectedFileSummary {
                name: "plan.txt".into(),
                size: Some(3)
            },
        ]
    );
    let session = account(view, rid).unwrap();
    // Keep the assertion independent of consecutive changes sharing one millisecond.
    with_workspace(&session, ws, |owner| {
        owner
            .state
            .lock()
            .unwrap()
            .drafts
            .get_mut(&draft)
            .unwrap()
            .edited_at = 1;
    })
    .unwrap();
    let before = snapshot(view, rid, ws).unwrap();
    let cancelled = add(
        view,
        rid,
        ws,
        &draft,
        SIZE,
        std::iter::empty::<std::future::Ready<Result<Arc<SelectedDocument>, DocumentUnavailable>>>(
        ),
    )
    .await
    .unwrap();
    assert!(cancelled.is_empty());
    assert_eq!(
        add(
            view,
            rid,
            ws,
            &draft,
            SIZE,
            [ready(Err(DocumentUnavailable))]
        )
        .await
        .unwrap(),
        [AddResult::Unavailable],
    );
    assert_eq!(snapshot(view, rid, ws).unwrap(), before);
    let mut files = result.into_iter().filter_map(|result| match result {
        AddResult::Added(file) => Some(file.id),
        _ => None,
    });
    let lower = edit_time();
    remove(view, rid, ws, &draft, files.next().unwrap()).unwrap();
    let remaining = snapshot(view, rid, ws).unwrap();
    assert!((lower..=edit_time()).contains(&remaining[0].edited_at));
    assert_eq!(remaining[0].files, selected[0].files[1..]);
    remove(view, rid, ws, &draft, files.next().unwrap()).unwrap();
    assert!(snapshot(view, rid, ws).unwrap().is_empty());
}

#[tokio::test]
async fn rejects_bad_metadata_without_consuming_slots_and_serializes_concurrent_additions() {
    let (_app, window, accounts) = fixture();
    let view = window.as_ref();
    let user = "a".repeat(26);
    accounts.activate(SERVER, &user, "fixture").await.unwrap();
    let rid = signed(view, &accounts, SERVER, &user).await;
    let ws = open(view, rid).unwrap();
    let draft = address(None);
    let exact = document("exact", b"12345").await;
    let large = document("large", b"123456").await;
    let empty = document("empty", b"").await;
    let ready_exact = || ready(Ok(exact.clone()));
    let outcome = add(
        view,
        rid,
        ws,
        &draft,
        SIZE,
        std::iter::repeat_with(ready_exact).take(9),
    )
    .await
    .unwrap();
    assert!(
        outcome
            .iter()
            .all(|result| matches!(result, AddResult::Added(_)))
    );
    let outcome = add(
        view,
        rid,
        ws,
        &draft,
        SIZE,
        [
            ready(Err(DocumentUnavailable)),
            ready(Ok(empty.clone())),
            ready(Ok(large.clone())),
            ready_exact(),
            ready_exact(),
        ],
    )
    .await
    .unwrap();
    assert!(matches!(outcome[0], AddResult::Unavailable));
    assert_eq!(outcome[1], AddResult::Empty(empty.info().clone()));
    assert_eq!(outcome[2], AddResult::TooLarge(large.info().clone()));
    assert!(matches!(outcome[3], AddResult::Added(_)));
    assert_eq!(outcome[4], AddResult::LimitReached(exact.info().clone()));
    let list_before = list(view, rid, ws, &draft).unwrap();
    assert_eq!(list_before.len(), 10);
    remove(view, rid, ws, &draft, list_before[0].id).unwrap();

    let (start_a, started_a) = oneshot::channel();
    let (start_b, started_b) = oneshot::channel();
    let (release_a, pending_a) = oneshot::channel();
    let (release_b, pending_b) = oneshot::channel();
    let a = add(
        view,
        rid,
        ws,
        &draft,
        SIZE,
        [async {
            start_a.send(()).unwrap();
            pending_a.await.unwrap();
            Ok(exact.clone())
        }],
    );
    let b = add(
        view,
        rid,
        ws,
        &draft,
        SIZE,
        [async {
            start_b.send(()).unwrap();
            pending_b.await.unwrap();
            Ok(exact.clone())
        }],
    );
    let release = async {
        started_a.await.unwrap();
        started_b.await.unwrap();
        assert_eq!(list(view, rid, ws, &draft).unwrap().len(), 9);
        release_a.send(()).unwrap();
        release_b.send(()).unwrap();
    };
    let (a, b, ()) = tokio::join!(a, b, release);
    let outcomes: Vec<_> = a.unwrap().into_iter().chain(b.unwrap()).collect();
    let accepted = outcomes
        .iter()
        .filter(|r| matches!(r, AddResult::Added(_)))
        .count();
    assert_eq!(accepted, 1);
    assert!(outcomes.contains(&AddResult::LimitReached(exact.info().clone())));
    assert_eq!(list(view, rid, ws, &draft).unwrap().len(), 10);
}

#[cfg(target_os = "macos")]
#[tokio::test]
async fn preparation_releases_the_eleventh_valid_source_before_waiting_for_the_next() {
    use objc2_foundation::NSURL;
    use std::fs;

    let (_app, window, accounts) = fixture();
    let view = window.as_ref();
    let user = "a".repeat(26);
    accounts.activate(SERVER, &user, "fixture").await.unwrap();
    let rid = signed(view, &accounts, SERVER, &user).await;
    let ws = open(view, rid).unwrap();
    let draft = address(None);
    let dir = tempfile::tempdir().unwrap();
    for (name, bytes) in [
        ("empty", b"".as_slice()),
        ("large", b"123456".as_slice()),
        ("exact", b"12345".as_slice()),
        ("extra", b"hello".as_slice()),
        ("waiting", b"world".as_slice()),
    ] {
        fs::write(dir.path().join(name), bytes).unwrap();
    }
    let (send_extra, extra) = oneshot::channel();
    let (send_waiting, waiting) = oneshot::channel();
    let (send_release, release) = oneshot::channel();
    let mut send_extra = Some(send_extra);
    let mut pause = Some((send_waiting, release));
    let paths = ["missing", "empty", "large"]
        .into_iter()
        .chain(std::iter::repeat_n("exact", 10))
        .chain(["extra", "waiting"]);
    let documents = paths.map(|name| {
        let path = dir.path().join(name);
        let report = (name == "extra").then(|| send_extra.take().unwrap());
        let pause = (name == "waiting").then(|| pause.take().unwrap());
        async move {
            if let Some((started, resume)) = pause {
                started.send(()).unwrap();
                resume.await.unwrap();
            }
            let source =
                SelectedDocument::from_panel_url(NSURL::from_file_path(&path).unwrap()).await?;
            if let Some(report) = report {
                report.send(Arc::downgrade(&source)).unwrap();
            }
            Ok(source)
        }
    });
    let adding = add(view, rid, ws, &draft, SIZE, documents);
    let observe = async {
        waiting.await.unwrap();
        assert!(extra.await.unwrap().upgrade().is_none());
        assert!(list(view, rid, ws, &draft).unwrap().is_empty());
        send_release.send(()).unwrap();
    };
    let (result, ()) = tokio::join!(adding, observe);
    let results = result.unwrap();
    assert!(matches!(results[0], AddResult::Unavailable));
    assert!(matches!(results[1], AddResult::Empty(_)));
    assert!(matches!(results[2], AddResult::TooLarge(_)));
    assert_eq!(results.len(), 15);
    assert!(
        results[3..13]
            .iter()
            .all(|r| matches!(r, AddResult::Added(_)))
    );
    assert!(matches!(&results[13], AddResult::LimitReached(info) if info.name == "extra"));
    assert!(matches!(&results[14], AddResult::LimitReached(info) if info.name == "waiting"));
}

#[tokio::test]
async fn closing_the_workspace_window_or_login_prevents_late_additions() {
    let (_app, window, accounts) = fixture();
    let view = window.as_ref();
    let user = "a".repeat(26);
    accounts.activate(SERVER, &user, "current").await.unwrap();
    let draft = address(None);

    for retirement in ["workspace", "window", "connection", "login"] {
        let rid = signed(view, &accounts, SERVER, &user).await;
        let ws = open(view, rid).unwrap();
        let retained = document("retained", b"hello").await;
        let weak = Arc::downgrade(&retained);
        add(view, rid, ws, &draft, SIZE, [ready(Ok(retained))])
            .await
            .unwrap();
        let staged = document("late", b"hello").await;
        let weak_staged = Arc::downgrade(&staged);
        let (start, started) = oneshot::channel();
        let (finish, finishing) = oneshot::channel();
        let metadata = tokio::spawn(async move {
            start.send(()).unwrap();
            finishing.await.unwrap();
            staged
        });
        let delayed = add(
            view,
            rid,
            ws,
            &draft,
            SIZE,
            [async { Ok(metadata.await.unwrap()) }],
        );
        let stop = async {
            started.await.unwrap();
            match retirement {
                "workspace" => close(view, rid, ws).unwrap(),
                "window" => clear_connections(view),
                "connection" => close_rest_connection(view.clone(), rid).unwrap(),
                "login" => accounts
                    .activate(SERVER, &user, "replacement")
                    .await
                    .unwrap(),
                _ => unreachable!(),
            }
            let new_rid = if retirement == "workspace" {
                rid
            } else {
                signed(view, &accounts, SERVER, &user).await
            };
            let reopened = open(view, new_rid).unwrap();
            finish.send(()).unwrap();
            (new_rid, reopened)
        };
        let (result, (new_rid, reopened)) = tokio::join!(delayed, stop);
        assert_eq!(result, Err(DraftFilesError::Cancelled), "{retirement}");
        assert!(list(view, rid, ws, &draft).is_err(), "{retirement}");
        assert!(list(view, new_rid, reopened, &draft).unwrap().is_empty());
        assert!(snapshot(view, rid, ws).is_err(), "{retirement}");
        assert!(snapshot(view, new_rid, reopened).unwrap().is_empty());
        tokio::time::timeout(Duration::from_secs(1), async {
            while weak.upgrade().is_some() || weak_staged.upgrade().is_some() {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap_or_else(|_| panic!("{retirement} retained a document"));
        close_rest_connection(view.clone(), new_rid).unwrap();
    }
}

#[tokio::test]
async fn denial_while_preparing_the_last_image_prevents_publication() {
    let first = document("first.png", b"a").await;
    let last = document("last.png", b"b").await;
    let weak = Arc::downgrade(&last);
    let mut state = WorkspaceState::default();
    let draft = address(None);
    let lifetime = CancellationToken::new();
    let accepted = publish_files(
        &mut state,
        &draft,
        &lifetime,
        None,
        MAX_FILES,
        vec![Ok(first)],
    )
    .unwrap()
    .into_iter()
    .map(added)
    .collect::<Vec<_>>();
    let prepared = prepare_files(
        &lifetime,
        SIZE,
        [async {
            state.channel_denials.insert(
                draft.channel_id.clone(),
                ChannelUploadDenial {
                    revision: Uuid::new_v4(),
                    response: crate::app_error::PublicError {
                        status_code: 403,
                        id: None,
                        message: None,
                        request_id: None,
                    },
                },
            );
            Ok(last)
        }],
    )
    .await
    .unwrap();
    assert_eq!(
        publish_files(&mut state, &draft, &lifetime, None, MAX_FILES - 1, prepared),
        Err(DraftFilesError::PermissionDenied)
    );
    assert_eq!(state.files(&draft), accepted);
    assert!(weak.upgrade().is_none());
}

#[cfg(target_os = "linux")]
#[test]
#[ignore = "owns the clipboard for the installed Linux composer check"]
fn clipboard_owner() {
    gtk::init().unwrap();
    let mut formats = vec![gtk::TargetEntry::new(
        "image/png",
        gtk::TargetFlags::empty(),
        1,
    )];
    let mode = std::env::var("UMMKA_TEST_CLIPBOARD").unwrap();
    if mode == "html-image" || mode == "mixed" {
        formats.push(gtk::TargetEntry::new(
            "text/html",
            gtk::TargetFlags::empty(),
            3,
        ));
    }
    if mode == "mixed" {
        for name in ["UTF8_STRING", "text/plain;charset=utf-8"] {
            formats.push(gtk::TargetEntry::new(name, gtk::TargetFlags::empty(), 2));
        }
    }
    let clipboard = gtk::Clipboard::get(&gtk::gdk::Atom::intern("CLIPBOARD"));
    assert!(clipboard.set_with_data(&formats, |_, data, info| {
        if info == 1 {
            data.set(
                &gtk::gdk::Atom::intern("image/png"),
                8,
                include_bytes!(
                    "../../../../scripts/native-http/fixtures/attachment-images/thumbnail.png"
                ),
            );
        } else if info == 3 {
            data.set(&gtk::gdk::Atom::intern("text/html"), 8, b"<img alt=sample>");
        } else {
            assert!(data.set_text("Caption"));
        }
    }));
    gtk::gdk::Display::default().unwrap().sync();
    println!("Clipboard selection ready");
    // The test driver exits this process after checking the corresponding paste.
    gtk::main();
}
