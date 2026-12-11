use super::{
    super::{
        Entry, SelectedDraftFiles, UploadFailure, close, close_workspace,
        collection::{DraftCollectionEntry, read_collection},
        edit_time, list, open, remove, snapshot,
        working::{change_working_draft, read_working_drafts, write_owned_draft},
    },
    *,
};
use crate::{
    device_document::DocumentInfo,
    history::{AccountHistory, DraftSave, RetryPost, ServerDraftPublication},
    rest::{RestConnection, file_upload::UploadedFile},
    rest_ipc::close_rest_connection,
    sessions::fixture::{TestVault, using},
};
use rusqlite::params;
use std::{future::ready, sync::mpsc, time::Duration};
use tauri::{App, WebviewWindow, WebviewWindowBuilder, test::MockRuntime};
use tokio::sync::oneshot;
use tokio_util::sync::CancellationToken;

const SERVER: &str = "https://stage-draft.example.test";
const USER: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaa";
const CHANNEL: &str = "cccccccccccccccccccccccccc";
const TEAM: &str = "tttttttttttttttttttttttttt";

struct Fixture {
    _app: App<MockRuntime>,
    window: WebviewWindow<MockRuntime>,
    sessions: AccountSessions,
    rid: ResourceId,
    workspace: ResourceId,
    draft: DraftAddress,
    _directory: tempfile::TempDir,
}

async fn connection(
    view: &Webview<MockRuntime>,
    sessions: &AccountSessions,
    server: &str,
    user: &str,
) -> ResourceId {
    let transport = RestConnection::new(server)
        .unwrap()
        .for_account(sessions, user)
        .await
        .unwrap();
    view.resources_table().add(Session::new(transport))
}

impl Fixture {
    async fn new() -> Self {
        let directory = tempfile::tempdir().unwrap();
        let sessions = using(Arc::new(TestVault::with_history(
            directory.path().to_owned(),
        )));
        sessions
            .activate(SERVER, USER, "stage-fixture")
            .await
            .unwrap();
        let app = tauri::test::mock_app();
        app.manage(sessions.clone());
        let window = WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        let view = window.as_ref();
        let rid = connection(view, &sessions, SERVER, USER).await;
        let workspace = open(view, rid).unwrap();
        Self {
            _app: app,
            window,
            sessions,
            rid,
            workspace,
            draft: DraftAddress::new(CHANNEL.into(), None).unwrap(),
            _directory: directory,
        }
    }

    fn view(&self) -> &Webview<MockRuntime> {
        self.window.as_ref()
    }

    fn owner(&self) -> Arc<Session> {
        account(self.view(), self.rid).unwrap()
    }

    async fn reopen(&self) -> AccountHistory {
        let session = self.sessions.restore(SERVER, USER).await.unwrap();
        self.sessions.open_history(session).await.unwrap()
    }

    fn append(&self, state: EntryState) -> Uuid {
        let id = Uuid::new_v4();
        with_workspace(&self.owner(), self.workspace, |owner| {
            let mut state_map = owner.state.lock().unwrap();
            let selection = state_map.drafts.entry(self.draft.clone()).or_default();
            selection.edited_at = edit_time();
            selection.entries.push(Entry {
                lifetime: CancellationToken::new(),
                id,
                document: DocumentInfo {
                    name: "selected.txt".into(),
                    size: Some(5),
                    mime_type: None,
                },
                state,
            });
        })
        .unwrap();
        id
    }

    fn append_ready(&self, letter: &str) -> Uuid {
        self.append(EntryState::Ready(UploadedFile {
            image: Default::default(),
            id: letter.repeat(26),
            name: "accepted.txt".into(),
            size: 9,
        }))
    }

    fn file_ids(&self) -> Vec<Uuid> {
        list(self.view(), self.rid, self.workspace, &self.draft)
            .unwrap()
            .into_iter()
            .map(|file| file.id)
            .collect()
    }

    fn snapshot(&self) -> Vec<SelectedDraftFiles> {
        snapshot(self.view(), self.rid, self.workspace).unwrap()
    }

    async fn collection(&self) -> Vec<DraftCollectionEntry> {
        read_collection(
            &self.owner(),
            &self.sessions,
            TEAM.into(),
            Some(self.workspace),
        )
        .await
        .unwrap()
    }

    async fn stage(
        &self,
        revision: Option<String>,
        files: Vec<Uuid>,
    ) -> Result<StagePost, DraftFilesError> {
        stage_post(
            self.view(),
            self.rid,
            self.workspace,
            self.draft.clone(),
            revision,
            files,
        )
        .await
    }
}

fn seed_collection(history: &mut AccountHistory) {
    let other_team = "n".repeat(26);
    history.write(|tx| {
        tx.execute("INSERT INTO team_directory(owner,published) VALUES (1,1)", [])?;
        tx.execute(
            "INSERT INTO joined_team(position,team_id,name,display_name)
            VALUES (0,?1,'home','Home'), (1,?2,'other','Other')",
            [TEAM, &other_team],
        )?;
        tx.execute("INSERT INTO sidebar_team(team_id,published) VALUES (?1,1),(?2,1)", [TEAM, &other_team])?;
        for (position, channel, team_id, kind, delete_at) in [
            (0, CHANNEL, TEAM, "P", 0),
            (1, &"o".repeat(26), TEAM, "O", 0),
            (2, &"g".repeat(26), TEAM, "G", 0),
            (3, &"a".repeat(26), TEAM, "O", 20),
            (0, &"d".repeat(26), &other_team, "D", 0),
            (1, &"v".repeat(26), &other_team, "O", 0),
        ] {
            tx.execute(
                "INSERT INTO sidebar_channel(team_id,position,channel_id,kind,name,display_name,header,purpose,delete_at,muted)
                VALUES (?1,?2,?3,?4,'room','Room','','',?5,0)",
                params![team_id, position, channel, kind, delete_at],
            )?;
        }
        Ok(())
    }).unwrap();
}

#[tokio::test]
async fn clipboard_publication_uses_the_receiving_draft_revision() {
    use super::super::{PasteReceiver, with_current_draft};
    let fixture = Fixture::new().await;
    let owner = fixture.owner();
    let mut other = fixture.reopen().await;
    let DraftSave::Saved(latest) = other
        .save_draft(CHANNEL, None, None, "updated draft")
        .unwrap()
    else {
        panic!("initial draft should save");
    };
    for (revision, current) in [(None, false), (latest.revision, true)] {
        let result = with_current_draft(
            &owner,
            &fixture.sessions,
            fixture.workspace,
            fixture.draft.clone(),
            Some(PasteReceiver {
                revision: revision.clone(),
            }),
            |_, _, _, _, _| Ok(()),
        )
        .await;
        let snapshot = crate::rest_ipc::draft_files::bridge::read_draft_files(
            fixture.view().clone(),
            fixture.rid,
            fixture.workspace,
            serde_json::from_value(serde_json::json!({"channelId": CHANNEL, "rootId": null}))
                .unwrap(),
            Some(PasteReceiver { revision }),
        )
        .await;
        assert_eq!(snapshot.is_ok(), current);
        if current {
            result.unwrap();
        } else {
            assert!(matches!(result, Err(DraftFilesError::Cancelled)));
        }
    }
}

#[tokio::test]
async fn the_collection_combines_only_current_member_drafts_and_keeps_literal_text() {
    let fixture = Fixture::new().await;
    let mut history = fixture.reopen().await;
    seed_collection(&mut history);
    let root = "r".repeat(26);
    let direct = "d".repeat(26);
    let group = "g".repeat(26);
    let other = "v".repeat(26);
    let archived = "a".repeat(26);
    let unknown = "x".repeat(26);
    let undated = "o".repeat(26);
    for (channel, root, message, date) in [
        (CHANNEL, "", "  Exact text\n", Some(40)),
        (CHANNEL, root.as_str(), "reply", Some(30)),
        (group.as_str(), "", " \t", Some(10)),
        (undated.as_str(), "", "legacy", None),
        (undated.as_str(), root.as_str(), " \t", Some(80)),
    ] {
        history
            .write(|tx| {
                tx.execute(
                    "INSERT INTO composer_draft(channel_id,root_id,message,revision,edited_at)
                     VALUES (?1,?2,?3,lower(hex(randomblob(16))),?4)",
                    params![channel, root, message, date],
                )
            })
            .unwrap();
    }
    with_workspace(&fixture.owner(), fixture.workspace, |owner| {
        let mut state = owner.state.lock().unwrap();
        for (channel, date, size, names) in [
            (CHANNEL, 20, Some(5), &["one", "two"][..]),
            (&direct, 30, None, &["unknown-size"][..]),
            (&group, 25, Some(9_007_199_254_740_993), &["large"][..]),
            (&other, 50, Some(2), &["other-team"][..]),
            (&archived, 60, Some(3), &["archived"][..]),
            (&unknown, 70, Some(4), &["unknown"][..]),
        ] {
            let draft = DraftAddress::new(channel.into(), None).unwrap();
            let selection = state.drafts.entry(draft).or_default();
            selection.edited_at = date;
            selection.entries.extend(names.iter().map(|name| Entry {
                lifetime: CancellationToken::new(),
                id: Uuid::new_v4(),
                document: DocumentInfo {
                    name: (*name).into(),
                    size,
                    mime_type: Some("private/mime".into()),
                },
                state: EntryState::Failed(None, UploadFailure::PolicyUnavailable),
            }));
        }
    })
    .unwrap();
    let encoded = serde_json::to_value(fixture.collection().await).unwrap();
    assert_eq!(
        encoded,
        serde_json::json!([
            { "channelId": CHANNEL, "rootId": null, "editedAt": 40, "message": "  Exact text\n",
              "files": [{"name": "one", "size": "5"}, {"name": "two", "size": "5"}] },
            { "channelId": CHANNEL, "rootId": root, "editedAt": 30, "message": "reply", "files": [] },
            { "channelId": direct, "rootId": null, "editedAt": 30, "message": "",
              "files": [{"name": "unknown-size", "size": null}] },
            { "channelId": group, "rootId": null, "editedAt": 25, "message": " \t",
              "files": [{"name": "large", "size": "9007199254740993"}] },
            { "channelId": undated, "rootId": null, "editedAt": null, "message": "legacy", "files": [] },
        ])
    );
    let other_team = read_collection(
        &fixture.owner(),
        &fixture.sessions,
        "n".repeat(26),
        Some(fixture.workspace),
    )
    .await
    .unwrap();
    let other_rows = serde_json::to_value(other_team).unwrap();
    assert_eq!(
        other_rows
            .as_array()
            .unwrap()
            .iter()
            .map(|row| row["channelId"].as_str().unwrap())
            .collect::<Vec<_>>(),
        [&other, &direct, &group]
    );
    let text_only = read_collection(&fixture.owner(), &fixture.sessions, TEAM.into(), None)
        .await
        .unwrap();
    assert_eq!(text_only.len(), 3);
    assert_eq!(fixture.collection().await.len(), 5);
}

#[tokio::test]
async fn stale_order_failed_upload_and_refused_queue_transaction_keep_the_draft() {
    let fixture = Fixture::new().await;
    let mut history = fixture.reopen().await;
    seed_collection(&mut history);
    let first = fixture.append_ready("a");
    let failed = fixture.append(EntryState::Failed(None, UploadFailure::PolicyUnavailable));
    let DraftSave::Saved(old) = history
        .save_draft(CHANNEL, None, None, "first version")
        .unwrap()
    else {
        panic!("original draft");
    };
    assert_eq!(
        fixture.stage(old.revision.clone(), vec![first]).await,
        Err(DraftFilesError::FilesChanged)
    );
    assert_eq!(
        fixture
            .stage(old.revision.clone(), vec![first, failed])
            .await,
        Err(DraftFilesError::FilesNotReady)
    );
    remove(
        fixture.view(),
        fixture.rid,
        fixture.workspace,
        &fixture.draft,
        failed,
    )
    .unwrap();
    let second = fixture.append_ready("b");
    let DraftSave::Saved(current) = history
        .save_draft(
            CHANNEL,
            None,
            old.revision.as_deref(),
            "edited in another window",
        )
        .unwrap()
    else {
        panic!("replacement draft");
    };
    assert_eq!(
        fixture
            .stage(current.revision.clone(), vec![second, first])
            .await,
        Err(DraftFilesError::FilesChanged)
    );
    let files = vec![first, second];
    let selection = fixture.snapshot();
    let collection = fixture.collection().await;
    assert_eq!(collection.len(), 1);
    let Ok(StagePost::NotStaged { draft: observed }) =
        fixture.stage(old.revision, files.clone()).await
    else {
        panic!("a stale text revision must return the current draft");
    };
    assert_eq!(observed, current);
    assert_eq!(fixture.snapshot(), selection);
    assert_eq!(fixture.collection().await, collection);
    history
        .write(|db| {
            db.execute_batch(
                "CREATE TRIGGER reject_file BEFORE INSERT ON pending_post_file
        WHEN NEW.position=1 BEGIN SELECT RAISE(ABORT, 'fixture rejects second file'); END;",
            )
        })
        .unwrap();
    assert_eq!(
        fixture.stage(current.revision.clone(), files.clone()).await,
        Err(DraftFilesError::HistoryUnavailable)
    );
    assert_eq!(fixture.file_ids(), files);
    assert_eq!(fixture.snapshot(), selection);
    assert_eq!(fixture.collection().await, collection);
    assert_eq!(history.read_draft(CHANNEL, None).unwrap(), current);
    assert!(
        history
            .pending_posts(CHANNEL, None, 0, 10)
            .unwrap()
            .is_empty()
    );
    history
        .write(|db| db.execute_batch("DROP TRIGGER reject_file"))
        .unwrap();
    let Ok(StagePost::Created { post, .. }) = fixture.stage(current.revision, files.clone()).await
    else {
        panic!("same file set should succeed once SQLite accepts the write");
    };
    assert_eq!(post.message, "edited in another window");
    assert!(fixture.snapshot().is_empty());
    assert!(fixture.collection().await.is_empty());
    let next = fixture.append_ready("n");
    assert_eq!(
        fixture.stage(None, files).await,
        Err(DraftFilesError::FilesChanged)
    );
    assert_eq!(fixture.file_ids(), [next]);
    assert_eq!(
        history.pending_posts(CHANNEL, None, 0, 10).unwrap(),
        [*post]
    );
}

#[tokio::test]
async fn another_workspace_account_window_or_departed_channel_cannot_consume_a_file() {
    let fixture = Fixture::new().await;
    let view = fixture.view();
    let file = fixture.append_ready("f");
    let other_workspace = open(view, fixture.rid).unwrap();
    assert_eq!(
        stage_post(
            view,
            fixture.rid,
            other_workspace,
            fixture.draft.clone(),
            None,
            vec![file]
        )
        .await,
        Err(DraftFilesError::FilesChanged)
    );
    let sibling = crate::ipc_test::sibling(view);
    assert_eq!(
        stage_post(
            &sibling,
            fixture.rid,
            fixture.workspace,
            fixture.draft.clone(),
            None,
            vec![file]
        )
        .await,
        Err(DraftFilesError::AccountUnavailable)
    );
    let peer = "https://another-stage.example.test";
    fixture
        .sessions
        .activate(peer, &"b".repeat(26), "peer")
        .await
        .unwrap();
    let rid = connection(view, &fixture.sessions, peer, &"b".repeat(26)).await;
    assert_eq!(
        stage_post(
            view,
            rid,
            fixture.workspace,
            fixture.draft.clone(),
            None,
            vec![file]
        )
        .await,
        Err(DraftFilesError::UnknownWorkspace)
    );
    let mut history = fixture.reopen().await;
    let team = "t".repeat(26);
    history
        .write(|db| {
            db.execute(
                "INSERT INTO channel_membership_change(channel_id,team_id) VALUES (?1,?2)",
                [CHANNEL, &team],
            )
        })
        .unwrap();
    let update = history
        .begin_channel_membership_update(&team, CHANNEL)
        .unwrap()
        .unwrap();
    assert!(
        history
            .finish_channel_membership_update(&update, false)
            .unwrap()
    );
    let draft = history.read_draft(CHANNEL, None).unwrap();
    assert_eq!(
        fixture.stage(draft.revision.clone(), vec![file]).await,
        Err(DraftFilesError::FilesChanged)
    );
    assert!(fixture.file_ids().is_empty());
    assert!(
        history
            .pending_posts(CHANNEL, None, 0, 10)
            .unwrap()
            .is_empty()
    );
}

#[tokio::test]
async fn remove_or_close_before_the_queued_history_work_leaves_no_row() {
    for closes in [false, true] {
        let fixture = Fixture::new().await;
        let file = fixture.append_ready("f");
        let (entered, waiting) = oneshot::channel();
        let (release, blocked) = mpsc::channel();
        let owner = fixture.owner();
        let sessions = fixture.sessions.clone();
        let holder = tokio::spawn(async move {
            owner
                .with_history(&sessions, move |_| {
                    entered.send(()).unwrap();
                    blocked.recv_timeout(Duration::from_secs(8)).unwrap();
                    Ok(())
                })
                .await
                .unwrap();
        });
        waiting.await.unwrap();
        let stage = fixture.stage(None, vec![file]);
        tokio::pin!(stage);
        tokio::select! {
            biased;
            result = &mut stage => panic!("stage escaped its queue: {result:?}"),
            _ = ready(()) => {}
        }
        let error = if closes {
            close(fixture.view(), fixture.rid, fixture.workspace).unwrap();
            DraftFilesError::UnknownWorkspace
        } else {
            remove(
                fixture.view(),
                fixture.rid,
                fixture.workspace,
                &fixture.draft,
                file,
            )
            .unwrap();
            DraftFilesError::FilesChanged
        };
        release.send(()).unwrap();
        holder.await.unwrap();
        assert_eq!(stage.await, Err(error));
        assert!(
            fixture
                .reopen()
                .await
                .pending_posts(CHANNEL, None, 0, 10)
                .unwrap()
                .is_empty()
        );
    }
}

async fn hold_writer(fixture: &Fixture) -> (mpsc::Sender<()>, tokio::task::JoinHandle<()>) {
    let mut writer = fixture.reopen().await;
    let (entered, waiting) = oneshot::channel();
    let (release, blocked) = mpsc::channel();
    let writer = tokio::task::spawn_blocking(move || {
        writer
            .write(|_| {
                entered.send(()).unwrap();
                blocked.recv_timeout(Duration::from_secs(8)).unwrap();
                Ok(())
            })
            .unwrap();
    });
    waiting.await.unwrap();
    (release, writer)
}

async fn await_held_workspace(workspace: &super::super::Workspace) {
    tokio::time::timeout(Duration::from_secs(2), async {
        while workspace.state.try_lock().is_ok() {
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("stage never entered the workspace critical section");
}

#[tokio::test]
async fn sqlite_contention_leaves_other_resources_available_and_late_close_keeps_the_row() {
    let fixture = Fixture::new().await;
    seed_collection(&mut fixture.reopen().await);
    let file = fixture.append_ready("f");
    let owner = fixture.owner();
    owner
        .with_history(&fixture.sessions, |_| Ok(()))
        .await
        .unwrap();
    let workspace = with_workspace(&owner, fixture.workspace, Arc::clone).unwrap();
    assert_eq!(fixture.snapshot()[0].files.len(), 1);
    assert_eq!(fixture.collection().await.len(), 1);
    let (release, writer) = hold_writer(&fixture).await;
    let stage = fixture.stage(None, vec![file]);
    tokio::pin!(stage);
    tokio::select! {
        biased;
        result = &mut stage => panic!("stage replied before acknowledgement was paused: {result:?}"),
        _ = ready(()) => {}
    }
    // The writer prevents the stage from committing. Wait until the stage owns
    // the workspace lock before asking the same connection for another resource.
    await_held_workspace(&workspace).await;
    let view = fixture.view().clone();
    let rid = fixture.rid;
    let id = fixture.workspace;
    let (starting, started) = oneshot::channel();
    let reading = tokio::task::spawn_blocking(move || {
        starting.send(()).unwrap();
        snapshot(&view, rid, id)
    });
    started.await.unwrap();
    assert!(!reading.is_finished());
    let collection = fixture.collection();
    tokio::pin!(collection);
    tokio::select! {
        biased;
        rows = &mut collection => panic!("collection escaped its queue: {rows:?}"),
        _ = ready(()) => {}
    }
    let independent = tokio::task::spawn_blocking(move || {
        let pending = owner.prepare(None).unwrap();
        owner.cancel(pending).unwrap();
    });
    let independent = tokio::time::timeout(Duration::from_secs(2), independent).await;
    release.send(()).unwrap();
    writer.await.unwrap();
    independent
        .expect("account resource was blocked behind SQLite")
        .unwrap();
    assert!(reading.await.unwrap().unwrap().is_empty());
    assert!(collection.await.is_empty());
    // Keep the first responder unpolled while a new reader observes the commit.
    let mut observer = fixture.reopen().await;
    let post = tokio::time::timeout(Duration::from_secs(8), async {
        loop {
            if let Some(post) = observer.pending_posts(CHANNEL, None, 0, 10).unwrap().pop() {
                break post;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    assert!(fixture.file_ids().is_empty());
    close_rest_connection(fixture.view().clone(), fixture.rid).unwrap();
    assert_eq!(stage.await, Err(DraftFilesError::Cancelled));
    let mut reopened = fixture.reopen().await;
    assert_eq!(
        reopened.pending_posts(CHANNEL, None, 0, 10).unwrap(),
        [post]
    );
}

#[tokio::test]
async fn closing_the_connection_before_the_sqlite_writer_is_available_does_not_queue() {
    let fixture = Fixture::new().await;
    let file = fixture.append_ready("f");
    let owner = fixture.owner();
    let DraftSave::Saved(draft) = owner
        .with_history(&fixture.sessions, |history| {
            history.save_draft(CHANNEL, None, None, "Keep this text")
        })
        .await
        .unwrap()
    else {
        panic!("text draft");
    };
    let workspace = with_workspace(&owner, fixture.workspace, Arc::clone).unwrap();
    let (release, writer) = hold_writer(&fixture).await;
    let stage = fixture.stage(draft.revision.clone(), vec![file]);
    tokio::pin!(stage);
    tokio::select! {
        biased;
        result = &mut stage => panic!("stage escaped the writer barrier: {result:?}"),
        _ = ready(()) => {}
    }
    await_held_workspace(&workspace).await;
    close_rest_connection(fixture.view().clone(), fixture.rid).unwrap();
    assert_eq!(stage.await, Err(DraftFilesError::Cancelled));
    release.send(()).unwrap();
    writer.await.unwrap();
    // The caller already received cancellation. Join the detached native work
    // by taking the lock it has held since before the writer was released.
    tokio::task::spawn_blocking(move || drop(workspace.state.lock().unwrap()))
        .await
        .unwrap();
    let mut reopened = fixture.reopen().await;
    assert!(
        reopened
            .pending_posts(CHANNEL, None, 0, 10)
            .unwrap()
            .is_empty()
    );
    assert_eq!(reopened.read_draft(CHANNEL, None).unwrap(), draft);
}

#[tokio::test]
async fn closing_an_empty_file_workspace_before_applying_a_working_draft_leaves_sqlite_unchanged() {
    let fixture = Fixture::new().await;
    let mut history = fixture.reopen().await;
    seed_collection(&mut history);
    let DraftSave::Saved(draft) = history
        .save_draft(CHANNEL, None, None, "Keep this text")
        .unwrap()
    else {
        panic!("text draft");
    };
    assert!(fixture.file_ids().is_empty());
    let request = || {
        serde_json::from_value(serde_json::json!({
            "teamId": TEAM,
            "address": { "channelId": CHANNEL, "rootId": null },
            "expectedLocalRevision": draft.revision,
            "selected": [],
            "change": { "kind": "discardLocal" },
        }))
        .unwrap()
    };
    let command = request();
    let account = fixture.owner();
    let connection = account.clone();
    let workspace = fixture.workspace;
    let address = fixture.draft.clone();
    let result = account
        .with_history(&fixture.sessions, move |history| {
            Ok(with_workspace(&connection, workspace, |owner| {
                // The operation looked up its resource, but close wins its state lock.
                close_workspace(&connection, workspace).unwrap();
                write_owned_draft(history, &connection, owner, &address, command)
            }))
        })
        .await
        .unwrap();
    assert!(matches!(result, Err(DraftFilesError::AccountUnavailable)));
    assert_eq!(
        fixture.reopen().await.read_draft(CHANNEL, None).unwrap(),
        draft
    );

    let fresh = open(fixture.view(), fixture.rid).unwrap();
    assert!(matches!(
        change_working_draft(fixture.view().clone(), fixture.rid, fresh, request())
            .await
            .unwrap()
            .change,
        crate::history::working_drafts::WorkingDraftWrite::Cleared { .. }
    ));
}

#[tokio::test]
async fn adopted_server_files_and_editor_uploads_share_one_ordered_limit_and_retry() {
    use crate::history::working_drafts::WorkingDraftWrite;

    let fixture = Fixture::new().await;
    let mut history = fixture.reopen().await;
    seed_collection(&mut history);
    let server_ids: Vec<_> = "abcdefgi"
        .chars()
        .map(|letter| letter.to_string().repeat(26))
        .collect();
    let publish = |history: &mut AccountHistory, message, update_at| {
        let load = history.begin_server_draft_load(TEAM).unwrap().unwrap();
        let source: ServerDraftPublication = serde_json::from_value(serde_json::json!({
            "kind": "available",
            "drafts": [{
                "userId": USER, "channelId": CHANNEL, "rootId": null, "message": message,
                "createAt": 100, "updateAt": update_at, "deleteAt": 0, "fileIds": server_ids,
                "metadata": { "files": [{ "id": "i".repeat(26), "name": "accepted.txt", "size": 37 }] },
                "props": { "saved": [null, 0, false] },
            }],
        }))
        .unwrap();
        assert!(
            history
                .publish_server_drafts(load, source, || false)
                .unwrap()
        );
    };
    publish(&mut history, "Server version A", 100);

    let read = async |address| {
        serde_json::to_value(
            read_working_drafts(
                fixture.view().clone(),
                fixture.rid,
                TEAM.into(),
                address,
                Some(fixture.workspace),
            )
            .await
            .unwrap(),
        )
        .unwrap()
    };
    let address = || {
        Some(crate::rest_ipc::server_drafts::DraftAddress {
            channel_id: CHANNEL.into(),
            root_id: None,
        })
    };
    let detail = read(address()).await;
    assert_eq!(detail["draft"]["serverAdoption"]["kind"], "ready");
    let version = detail["draft"]["serverVersion"].as_str().unwrap();
    let adopt = async |selected: Vec<Uuid>| {
        change_working_draft(
            fixture.view().clone(),
            fixture.rid,
            fixture.workspace,
            serde_json::from_value(serde_json::json!({
                "teamId": TEAM,
                "address": { "channelId": CHANNEL, "rootId": null },
                "expectedLocalRevision": null,
                "selected": selected,
                "change": { "kind": "adoptServer", "serverVersion": version },
            }))
            .unwrap(),
        )
        .await
        .unwrap()
        .change
    };
    let shared = fixture.append_ready("i");
    let distinct = fixture.append_ready("j");
    let awaiting = fixture.append(EntryState::Failed(None, UploadFailure::PolicyUnavailable));
    let excess = fixture.append_ready("k");
    assert_eq!(
        read(address()).await["draft"]["serverAdoption"]["kind"],
        "fileLimit"
    );
    let remove = |id| {
        remove(
            fixture.view(),
            fixture.rid,
            fixture.workspace,
            &fixture.draft,
            id,
        )
    };
    assert!(matches!(
        adopt(vec![shared, distinct, awaiting, excess]).await,
        WorkingDraftWrite::Conflict
    ));
    assert!(
        history
            .read_draft(CHANNEL, None)
            .unwrap()
            .revision
            .is_none()
    );
    remove(excess).unwrap();
    assert_eq!(
        read(address()).await["draft"]["serverAdoption"]["kind"],
        "ready"
    );
    let WorkingDraftWrite::Adopted { draft } = adopt(vec![shared, distinct, awaiting]).await else {
        panic!("the overlap and an unresolved file fit the shared limit of ten");
    };
    let available_slots = async || {
        let snapshot = crate::rest_ipc::draft_files::bridge::read_draft_files(
            fixture.view().clone(),
            fixture.rid,
            fixture.workspace,
            serde_json::from_value(serde_json::json!({"channelId": CHANNEL, "rootId": null}))
                .unwrap(),
            None,
        )
        .await
        .unwrap();
        serde_json::to_value(snapshot).unwrap()["availableSlots"]
            .as_u64()
            .unwrap()
    };
    assert_eq!(available_slots().await, 0);
    #[cfg(any(target_os = "macos", target_os = "android"))]
    for kind in ["gallery", "camera"] {
        let selection = crate::rest_ipc::draft_files::bridge::selection::choose_draft_files(
            fixture.window.clone(),
            fixture.rid,
            fixture.workspace,
            serde_json::from_value(serde_json::json!({"channelId": CHANNEL})).unwrap(),
            serde_json::from_value(serde_json::json!({"kind": "allowed", "maxFileBytes": "1000"}))
                .unwrap(),
            None,
            Some(serde_json::from_value(serde_json::json!({"kind":kind})).unwrap()),
        )
        .await
        .unwrap();
        assert_eq!(
            serde_json::to_value(selection).unwrap(),
            serde_json::json!([{"kind":"full"}])
        );
    }
    let first = read(None).await;
    assert_eq!(first["drafts"][0]["fileCount"], 10);
    assert_eq!(fixture.file_ids(), [shared, distinct, awaiting]);
    assert_eq!(
        fixture
            .stage(draft.revision.clone(), fixture.file_ids())
            .await,
        Err(DraftFilesError::FilesNotReady)
    );

    publish(&mut history, "Server version B", 200);
    let second = read(None).await;
    assert_eq!(second["drafts"][0]["fileCount"], 10);
    assert_eq!(
        second["drafts"][0]["serverAlternative"]["message"],
        "Server version B"
    );
    remove(awaiting).unwrap();
    assert_eq!(available_slots().await, 1);
    let last = fixture.append_ready("k");
    let duplicated = fixture.append_ready("j");
    assert_eq!(
        fixture
            .stage(draft.revision.clone(), fixture.file_ids())
            .await,
        Err(DraftFilesError::InvalidDraft)
    );
    remove(duplicated).unwrap();
    let excess = fixture.append_ready("m");
    assert_eq!(
        fixture
            .stage(draft.revision.clone(), fixture.file_ids())
            .await,
        Err(DraftFilesError::InvalidDraft)
    );
    remove(excess).unwrap();
    assert_eq!(history.read_draft(CHANNEL, None).unwrap(), draft);
    assert!(
        history
            .pending_posts(CHANNEL, None, 0, 10)
            .unwrap()
            .is_empty()
    );

    let StagePost::Created {
        post,
        draft: cleared,
    } = fixture
        .stage(draft.revision, vec![shared, distinct, last])
        .await
        .unwrap()
    else {
        panic!("the complete merged draft must enter the queue");
    };
    let expected_ids = server_ids
        .into_iter()
        .chain(["j".repeat(26), "k".repeat(26)])
        .collect::<Vec<_>>();
    assert_eq!(
        post.files.iter().map(|file| &file.id).collect::<Vec<_>>(),
        expected_ids.iter().collect::<Vec<_>>()
    );
    assert_eq!(post.files[7].name.as_deref(), Some("accepted.txt"));
    assert_eq!(post.files[7].size, Some(37));
    assert_eq!(post.files[8].name, post.files[9].name);
    assert!(fixture.file_ids().is_empty());
    let DraftSave::Saved(other) = history
        .save_draft(
            CHANNEL,
            None,
            cleared.revision.as_deref(),
            "Local version C",
        )
        .unwrap()
    else {
        panic!("the other window can save its next draft");
    };
    drop(history);

    let mut reopened = fixture.reopen().await;
    let retry = reopened
        .retry_post(&post.pending_id, 1, RetryPost::DespiteUnknownDelivery)
        .unwrap()
        .unwrap();
    assert_eq!(retry.attempt, 2);
    assert_eq!(retry.pending_id, post.pending_id);
    assert_eq!(retry.files, post.files);
    assert_eq!(retry.publication, post.publication);
    assert_eq!(reopened.read_draft(CHANNEL, None).unwrap(), other);
    let after = read(None).await;
    assert_eq!(after["drafts"][0]["message"], "Local version C");
    assert_eq!(
        after["drafts"][0]["serverAlternative"]["message"],
        "Server version B"
    );
}

mod retained;
