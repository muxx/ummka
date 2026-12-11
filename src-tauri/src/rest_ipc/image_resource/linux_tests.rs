use super::*;
use crate::{
    device_document::SelectedDocument,
    rest::RestConnection,
    rest_ipc::{draft_files, draft_image::AFTER_ORIGINAL},
    sessions::fixture,
};
use std::time::Duration;

#[tokio::test]
#[ignore = "uses the original image reader installed by the Debian package"]
async fn installed_selected_draft_revokes_active_frame() {
    check_revocation(
        "photo.jpg",
        include_bytes!(
            "../../../../scripts/native-http/fixtures/attachment-images/card-oriented.jpg"
        ),
        (24, 48),
        [5, 30, 210, 255],
    )
    .await;
    check_revocation(
        "photo.webp",
        include_bytes!("../../rest/card_image_sources/raster/fixtures/orientation-6.webp"),
        (24, 48),
        [14, 38, 220, 255],
    )
    .await;
    check_revocation(
        "photo.gif",
        include_bytes!(
            "../../../../scripts/native-http/fixtures/attachment-images/offset-interlaced.gif"
        ),
        (24, 48),
        [0; 4],
    )
    .await;
    check_revocation(
        "photo.heic",
        include_bytes!(
            "../../../../scripts/native-http/fixtures/attachment-images/card-oriented.heic"
        ),
        (24, 48),
        [7, 29, 210, 255],
    )
    .await;
    check_revocation(
        "photo.png",
        include_bytes!(
            "../../../../scripts/native-http/fixtures/attachment-images/apng-separate-poster.png"
        ),
        (48, 24),
        [0, 160, 86, 255],
    )
    .await;
}

async fn check_revocation(name: &str, data: &[u8], size: (u32, u32), expected: [u8; 4]) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(name);
    std::fs::write(&path, data).unwrap();
    let site = "https://draft.example.test";
    let user = "a".repeat(26);
    let sessions = fixture::using(Arc::new(fixture::TestVault::default()));
    sessions.activate(site, &user, "draft-login").await.unwrap();
    let signed = RestConnection::new(site)
        .unwrap()
        .for_account(&sessions, &user)
        .await
        .unwrap();
    let app = tauri::test::mock_builder().build(crate::context()).unwrap();
    let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    let view: &Webview<_> = window.as_ref();
    let rid = view.resources_table().add(Session::new(signed));
    let workspace = draft_files::open(view, rid).unwrap();
    let draft = draft_files::DraftAddress::new("c".repeat(26), None).unwrap();
    let added = draft_files::add(
        view,
        rid,
        workspace,
        &draft,
        16 * 1024 * 1024,
        [SelectedDocument::from_selected_path(path)],
    )
    .await
    .unwrap();
    let [draft_files::AddResult::Added(file)] = added.as_slice() else {
        panic!("missing selected photo")
    };
    let path = grant_image_source(
        view.clone(),
        rid,
        RequestedImage::Raster(RasterSource::Draft {
            workspace,
            file: file.id,
            preview: false,
        }),
    )
    .unwrap();
    let preview = crate::rest_ipc::media::open_draft_preview(view.clone(), rid, workspace, file.id)
        .unwrap()
        .workspace
        .expect("the selected photo is still local");
    let preview = grant_image_source(
        view.clone(),
        rid,
        RequestedImage::Raster(RasterSource::Draft {
            workspace: preview,
            file: file.id,
            preview: true,
        }),
    )
    .unwrap();
    let (owner, preview_grant) = resolve(view, &preview).unwrap();
    let Content::Raster(preview_raster) = &preview_grant.content else {
        panic!("missing preview")
    };
    let (response, _) = preview_raster
        .read(
            app.handle(),
            &owner.http,
            &sessions,
            &preview_grant.lifetime,
        )
        .await
        .unwrap();
    let reader = png::Decoder::new(std::io::Cursor::new(response.body()))
        .read_info()
        .unwrap();
    assert_eq!((reader.info().width, reader.info().height), size);
    let (owner, grant) = resolve(view, &path).unwrap();
    let Content::Raster(raster) = &grant.content else {
        panic!("missing raster grant")
    };
    let request = grant.lifetime.child_token();
    let (pixels, mut ready) = tokio::sync::mpsc::unbounded_channel();
    let read = AFTER_ORIGINAL.scope(
        Arc::new(move |frame| {
            let (resume, wait) = std::sync::mpsc::channel();
            pixels
                .send((frame.width, frame.height, frame.rgba[..4].to_vec(), resume))
                .unwrap();
            wait.recv_timeout(Duration::from_secs(10)).unwrap();
        }),
        raster.read(app.handle(), &owner.http, &sessions, &request),
    );
    tokio::pin!(read);
    let (width, height, pixel, release) = tokio::select! {
        result = &mut read => panic!("read completed before the worker returned pixels: {:?}", result.is_ok()),
        ready = tokio::time::timeout(Duration::from_secs(5), ready.recv()) => ready.unwrap().unwrap(),
    };
    assert_eq!((width, height), size);
    assert_eq!(pixel, expected);
    draft_files::remove(view, rid, workspace, &draft, file.id).unwrap();
    assert!(grant.lifetime.is_cancelled());
    assert!(preview_grant.lifetime.is_cancelled());
    let result = tokio::time::timeout(Duration::from_secs(3), read).await;
    release.send(()).unwrap();
    assert!(
        result
            .expect("the request waited for a revoked frame")
            .is_err()
    );
    assert!(image_source_result(view.clone(), path).is_none());
}

#[tokio::test]
#[ignore = "uses the HEIC reader installed by the Debian package"]
async fn installed_failed_heic_preview_keeps_upload_bytes() {
    use tokio::io::AsyncReadExt;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("incomplete.heic");
    let photo = include_bytes!(
        "../../../../scripts/native-http/fixtures/attachment-images/card-oriented.heic"
    );
    let incomplete = &photo[..32];
    std::fs::write(&path, incomplete).unwrap();
    let selected = SelectedDocument::from_selected_path(path).await.unwrap();
    let result = crate::rest_ipc::draft_image::raster(
        &selected,
        dir.path(),
        &CancellationToken::new(),
        true,
        |file, w, h| {
            crate::pdf::card_image_pixels(std::path::Path::new("/usr/lib/Ummka"), file, w, h)
        },
    )
    .await;
    assert_eq!(result, Err(tauri::http::StatusCode::UNPROCESSABLE_ENTITY));
    let mut upload = Vec::new();
    selected
        .open()
        .await
        .unwrap()
        .read_to_end(&mut upload)
        .await
        .unwrap();
    assert_eq!(upload, incomplete);
}

#[tokio::test]
async fn closing_card_view_cancels_both_registered_renditions() {
    use crate::{rest_ipc::card_image, sessions::AccountSessions};
    use serde_json::json;
    let dir = tempfile::tempdir().unwrap();
    let site = "https://cards.example.test";
    let user = "a".repeat(26);
    let accounts = fixture::using(Arc::new(fixture::TestVault::with_history(
        dir.path().into(),
    )));
    accounts.activate(site, &user, "test-login").await.unwrap();
    let signed = RestConnection::new(site)
        .unwrap()
        .for_account(&accounts, &user)
        .await
        .unwrap();
    let app = tauri::test::mock_app();
    app.manage(accounts);
    let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    let view: &Webview<_> = window.as_ref();
    let rid = view.resources_table().add(Session::new(signed));
    let target =
        serde_json::from_value(json!({"channelId":"c".repeat(26),"postId":"p".repeat(26)}))
            .unwrap();
    let open =
        card_image::open_card_image_view(view.clone(), rid, target, app.state::<AccountSessions>())
            .await
            .unwrap();
    let register = |role| {
        let source = serde_json::from_value(json!({"kind":"card", "view":open, "updateAt":1,
            "card":0,"role":role,"maxWidth":64,"maxHeight":64}))
        .unwrap();
        let path = grant_image_source(view.clone(), rid, source).unwrap();
        let (_, grant) = resolve(view, &path).unwrap();
        assert!(!grant.lifetime.is_cancelled());
        grant.lifetime.child_token()
    };
    let primary = register("image");
    let thumbnail = register("thumbnail");
    card_image::close_card_image_view(view.clone(), rid, open).unwrap();
    assert!(primary.is_cancelled());
    assert!(thumbnail.is_cancelled());
    assert!(!session(view, rid).unwrap().lifetime.is_cancelled());
}
