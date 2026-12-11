use super::*;
use crate::{
    history::{HistoryDatabase, originals::OriginalStart},
    rest::RestConnection,
    rest_ipc::exchange::Session,
    sessions::{Account, fixture},
};
use std::{io::Write, sync::Arc};
use tauri::{
    WebviewWindowBuilder,
    ipc::{InvokeResponseBody, IpcResponse},
};

tokio::task_local! {
    pub(super) static AFTER_DECODE: Box<dyn Fn() + Send + Sync>;
}

#[tokio::test]
#[ignore = "uses the image reader installed by the Debian package"]
async fn installed_account_image_lifetime() {
    let store = tempfile::tempdir().unwrap();
    let sessions = fixture::using(Arc::new(fixture::TestVault::with_history(
        store.path().into(),
    )));
    let site = "https://images.example.test";
    let user = "a".repeat(26);
    sessions
        .activate(site, &user, "image-fixture")
        .await
        .unwrap();
    let signed = RestConnection::new(site)
        .unwrap()
        .for_account(&sessions, &user)
        .await
        .unwrap();
    let mut history = signed.open_history(&sessions).await.unwrap();
    let id = "f".repeat(26);
    let OriginalStart::Write(attempt, mut file) =
        history.start_original(&format!("thumbnail:{id}")).unwrap()
    else {
        panic!("expected an empty thumbnail cache")
    };
    file.write_all(include_bytes!(
        "../../../../scripts/native-http/fixtures/attachment-images/thumbnail.png"
    ))
    .unwrap();
    drop(file);
    history.publish_original(attempt, || Ok(())).unwrap();
    let app = tauri::test::mock_builder()
        .manage(sessions)
        .build(crate::context())
        .unwrap();
    let window = WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    let view: &Webview<_> = window.as_ref();
    let rid = view.resources_table().add(Session::new(signed));
    let prepare = |rid| prepare_attachment_image(view.clone(), rid).unwrap();
    let read_variant = |rid, operation, variant| {
        read_attachment_image(
            view.clone(),
            rid,
            operation,
            ImageRequest {
                file_id: id.clone(),
                access: Access::Cache,
                variant,
                max_width: 8,
                max_height: 8,
            },
            app.state::<AccountSessions>(),
        )
    };

    let read = |rid, operation| read_variant(rid, operation, Variant::Thumbnail);
    // A cached preview uses the thumbnail until a larger rendition is available.
    assert!(
        read_variant(rid, prepare(rid), Variant::Preview)
            .await
            .is_ok()
    );

    // Cancel after the child has returned real bytes, before publishing them.
    let operation = prepare(rid);
    let cancelling = view.clone();
    let cancelled = AFTER_DECODE
        .scope(
            Box::new(move || {
                cancel_attachment_image(cancelling.clone(), rid, operation).unwrap();
            }),
            read(rid, operation),
        )
        .await;
    assert!(matches!(cancelled, Err(ImageError::Closed)));

    // A second window can rotate the durable owner without cancelling this process's token.
    let account = Account::new(site, &user).unwrap();
    let path = store.path().to_owned();
    let stale = AFTER_DECODE
        .scope(
            Box::new(move || {
                HistoryDatabase::retire_existing(&path, &account, true).unwrap();
            }),
            read(rid, prepare(rid)),
        )
        .await;
    assert!(matches!(stale, Err(ImageError::Closed)));
    let sessions = app.state::<AccountSessions>();
    sessions
        .activate(site, &user, "new-image-login")
        .await
        .unwrap();
    let fresh = RestConnection::new(site)
        .unwrap()
        .for_account(&sessions, &user)
        .await
        .unwrap();
    let new_rid = view.resources_table().add(Session::new(fresh));
    let next = read(new_rid, prepare(new_rid))
        .await
        .unwrap()
        .body()
        .unwrap();
    let InvokeResponseBody::Raw(bytes) = next else {
        panic!("expected binary reply")
    };
    assert_eq!(bytes.len(), 8 + 4 * 2 * 4);
    assert_eq!(&bytes[8..16], &[255, 0, 0, 255, 0, 255, 0, 128]);
    let fresh = view.resources_table().get::<Session>(new_rid).unwrap();
    let cache = std::sync::Mutex::new(fresh.http.open_history(&sessions).await.unwrap());
    let thumbnail = format!("thumbnail:{id}");
    let cleared = AFTER_DECODE
        .scope(
            Box::new(move || {
                cache
                    .lock()
                    .unwrap()
                    .withdraw_representations(std::slice::from_ref(&thumbnail))
                    .unwrap();
            }),
            read_variant(new_rid, prepare(new_rid), Variant::Preview),
        )
        .await;
    assert!(matches!(cleared, Err(ImageError::Closed)));
}
