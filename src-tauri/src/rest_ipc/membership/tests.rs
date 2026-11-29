use super::*;
use crate::{
    history::AccountHistory,
    ipc_test::{LOCAL, invoke},
    rest::RestConnection,
    rest_ipc::exchange::Session,
    sessions::Account,
};
use serde_json::json;
use std::sync::Arc;
use tauri::{WebviewWindowBuilder, test::mock_builder};
use tokio::sync::Mutex;

#[test]
fn a_failed_commit_keeps_the_same_receipt_for_a_local_retry() {
    let base = "https://chat.example.test/receipt";
    let user = "u".repeat(26);
    let team = "t".repeat(26);
    let channel = "c".repeat(26);
    let root = tempfile::tempdir().unwrap();
    let account = Account::new(base, &user).unwrap();
    let mut history = AccountHistory::open(root.path(), &account).unwrap();
    history
        .save_draft(&channel, None, None, "preserve on rollback")
        .unwrap();
    let database = std::fs::read_dir(root.path().join("history"))
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .find(|path| path.extension().is_some_and(|ext| ext == "sqlite"))
        .unwrap();
    let inspection = rusqlite::Connection::open(database).unwrap();
    inspection
        .execute(
            "INSERT INTO channel_membership_change(channel_id,team_id) VALUES (?1,?2)",
            [&channel, &team],
        )
        .unwrap();
    inspection
        .execute_batch(
            "CREATE TRIGGER refuse_membership_commit BEFORE DELETE ON composer_draft
         BEGIN SELECT RAISE(ABORT,'fixture refuses deletion'); END;",
        )
        .unwrap();

    let app = mock_builder()
        .manage(AccountSessions::default())
        .invoke_handler(tauri::generate_handler![
            begin_channel_membership_change,
            apply_channel_membership_change,
            release_channel_membership_change
        ])
        .build(crate::context())
        .unwrap();
    let window = WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    let main = window.as_ref();
    let sessions = app.state::<AccountSessions>();
    let session = tauri::async_runtime::block_on(async {
        sessions
            .activate(base, &user, "fixture-token")
            .await
            .unwrap();
        Session::new(
            RestConnection::new(base)
                .unwrap()
                .for_account(&sessions, &user)
                .await
                .unwrap(),
        )
    });
    let history = Arc::new(Mutex::new(history));
    session.history.set(Arc::downgrade(&history)).unwrap();
    let rid = main.resources_table().add(session);
    let receipt: ResourceId = invoke(
        main,
        "begin_channel_membership_change",
        LOCAL,
        json!({"rid":rid,"teamId":team,"channelId":channel,"change":"leave"}),
    )
    .unwrap()
    .deserialize()
    .unwrap();
    let args = json!({"rid":rid,"receipt":receipt});
    let apply = || {
        invoke(main, "apply_channel_membership_change", LOCAL, args.clone())
            .map(|answer| answer.deserialize::<bool>().unwrap())
    };
    let draft = || {
        history
            .blocking_lock()
            .read_draft(&channel, None)
            .unwrap()
            .message
    };
    assert_eq!(apply().unwrap_err(), "history_storage_unavailable");
    assert_eq!(draft(), "preserve on rollback");
    inspection
        .execute_batch("DROP TRIGGER refuse_membership_commit")
        .unwrap();
    assert!(apply().unwrap());
    assert!(draft().is_empty());
    assert!(!apply().unwrap());
    invoke(
        main,
        "release_channel_membership_change",
        LOCAL,
        args.clone(),
    )
    .unwrap();
    assert_eq!(apply().unwrap_err(), "unknown_membership_change");

    let before_rotation: ResourceId = invoke(
        main,
        "begin_channel_membership_change",
        LOCAL,
        json!({"rid":rid,"teamId":team,"channelId":channel,"change":"join"}),
    )
    .unwrap()
    .deserialize()
    .unwrap();
    let successor = tauri::async_runtime::block_on(async {
        sessions
            .activate(base, &user, "successor-token")
            .await
            .unwrap();
        Session::new(
            RestConnection::new(base)
                .unwrap()
                .for_account(&sessions, &user)
                .await
                .unwrap(),
        )
    });
    let successor_rid = main.resources_table().add(successor);
    let old_receipt = |from| {
        invoke(
            main,
            "apply_channel_membership_change",
            LOCAL,
            json!({"rid":from,"receipt":before_rotation}),
        )
        .unwrap_err()
    };
    assert_eq!(old_receipt(rid), "unknown_connection");
    assert_eq!(old_receipt(successor_rid), "unknown_membership_change");
}
