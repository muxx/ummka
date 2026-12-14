use super::*;
use crate::{history::PostChange, native_http::NativeHttp, sessions::Account};
use serde_json::json;

#[cfg(target_os = "macos")]
mod signed;

const CHANNEL: &str = "Abc01234567890123456789012";
const POST: &str = "Def01234567890123456789012";
const NEIGHBOR: &str = "Qrs01234567890123456789012";
const FIRST: &str = "https://images.example.test/Превью.png?x=A+B&y=%2F";
const SECOND: &str = "/workspace/static/second.png";

fn wire() -> Value {
    json!({
        "id": POST,
        "channel_id": CHANNEL,
        "root_id": "Ghi01234567890123456789012",
        "update_at": 400,
        "delete_at": 0,
        "props": {
            "attachments": [
                {"title": "Release details", "image_url": "", "fields": []},
                null,
                {
                    "author_icon": FIRST, "thumb_url": SECOND, "image_url": FIRST,
                    "footer_icon": "/static/footer.png", "fields": [],
                },
                {"title": "Second", "image_url": SECOND, "fields": []},
            ]
        },
        "metadata": {
            "embeds": [{"type": "message_attachment"}],
            "images": {
                FIRST: {"width": 4, "height": 3},
                SECOND: {"width": 4},
                "/static/footer.png": {"width": -1, "height": 3},
            },
        }
    })
}

#[test]
fn signed_reply_keeps_the_projection_order_and_all_four_roles() {
    let bytes = serde_json::to_vec(&wire()).unwrap();
    let cards = post_images(&bytes, CHANNEL, POST, 400).unwrap().cards;
    assert_eq!(cards.len(), 3);
    assert!(cards[0].iter().all(Option::is_none));
    let role = |index: usize, role: CardImageRole| cards[index][role as usize].as_ref();
    for role_name in [CardImageRole::AuthorIcon, CardImageRole::Image] {
        let image = role(1usize, role_name).unwrap();
        assert_eq!(image.url, FIRST);
        assert_eq!(
            image.dimensions,
            Some(CardImageDimensions {
                width: 4,
                height: 3,
            })
        );
    }
    assert_eq!(role(1, CardImageRole::Thumbnail).unwrap().url, SECOND);
    assert_eq!(
        role(1, CardImageRole::FooterIcon).unwrap().url,
        "/static/footer.png"
    );
    assert_eq!(role(2, CardImageRole::Image).unwrap().url, SECOND);
    for (index, role_name) in [
        (1, CardImageRole::Thumbnail),
        (1, CardImageRole::FooterIcon),
        (2, CardImageRole::Image),
    ] {
        assert_eq!(role(index, role_name).unwrap().dimensions, None);
    }
    assert!(role(2, CardImageRole::AuthorIcon).is_none());
}

#[test]
fn rejects_a_wrong_deleted_or_different_version_post() {
    let mut item = wire();
    let check = |post: &Value, channel, id, update_at| {
        post_images(&serde_json::to_vec(post).unwrap(), channel, id, update_at)
            .err()
            .unwrap()
    };
    assert_eq!(
        check(&item, CHANNEL, CHANNEL, 400),
        CardImageError::UnexpectedPost
    );
    assert_eq!(
        check(&item, POST, POST, 400),
        CardImageError::UnexpectedPost
    );
    assert_eq!(
        check(&item, CHANNEL, POST, 401),
        CardImageError::VersionMismatch
    );
    item["delete_at"] = json!(500);
    assert_eq!(
        check(&item, CHANNEL, POST, 400),
        CardImageError::Unavailable
    );
}

#[test]
fn complete_plain_posts_supply_no_image_places() {
    let mut item = wire();
    item["metadata"] = json!({});
    let result = post_images(&serde_json::to_vec(&item).unwrap(), CHANNEL, POST, 400).unwrap();
    assert!(result.cards.is_empty());
    assert!(result.message.is_empty());
}

async fn check_deletion(cached: bool, removed: &str, expected: Result<(), CardImageError>) {
    let directory = tempfile::tempdir().unwrap();
    let base = "https://chat.example.test";
    let user = "XYZ01234567890123456789012";
    let account = Account::new(base, user).unwrap();
    let mut writer = AccountHistory::open(directory.path(), &account).unwrap();
    let make_post = |id| {
        serde_json::from_value::<PostChange>(json!({
            "kind": "save", "id": id, "channelId": CHANNEL, "userId": user,
            "createAt": 1, "updateAt": 400, "editAt": 0, "type": "",
            "message": "Synthetic release", "hashtags": "", "isPinned": false,
        }))
        .unwrap()
    };
    let mut initial = vec![make_post(NEIGHBOR)];
    if cached {
        initial.push(make_post(POST));
    }
    let load = writer.begin_channel_load(CHANNEL).unwrap();
    writer.apply_channel_page(load, &initial).unwrap();

    let connection = RestConnection::with_client(base, || {
        NativeHttp::with_policy(move |builder| builder.no_proxy().tls_certs_only([]))
    })
    .unwrap();
    let window = Arc::new(CardImageWindow {
        connection: Arc::new(connection),
        history: Arc::new(AsyncMutex::new(
            AccountHistory::open(directory.path(), &account).unwrap(),
        )),
        channel_id: CHANNEL.into(),
        post_id: POST.into(),
        active: Mutex::default(),
    });
    let observed = window.observe(400).unwrap();
    let before = window.visibility().await.unwrap();
    assert_eq!(before.post_version, cached.then_some(400));
    let deletion_revision = before.deletion_revision;
    let membership_revision = before.membership_revision;
    // Supply a completed signed read. Both visibility reads use the file-backed store.
    let cards = post_images(&serde_json::to_vec(&wire()).unwrap(), CHANNEL, POST, 400).unwrap();
    let confirmation = std::future::ready(Ok(Arc::new(ConfirmedCardImages {
        visibility: before,
        cards,
    })))
    .boxed()
    .shared();
    *observed.confirmation.lock().unwrap() = Some(PendingConfirmation {
        ready: confirmation,
        expired: Default::default(),
    });
    let place = [CardImagePlace {
        card: 1,
        role: CardImageRole::Image,
    }];
    let selected = observed.select(&place).await.unwrap();
    assert_eq!(selected[0].as_ref().unwrap().url, FIRST);

    let load = writer.begin_channel_load(CHANNEL).unwrap();
    writer
        .apply_channel_page(
            load,
            &[PostChange::Remove {
                id: removed.into(),
                channel_id: CHANNEL.into(),
            }],
        )
        .unwrap();
    let current = window.visibility().await.unwrap();
    assert_ne!(deletion_revision, current.deletion_revision);
    assert_eq!(membership_revision, current.membership_revision);
    assert_eq!(
        current.post_version,
        (cached && removed != POST).then_some(400)
    );
    assert_eq!(
        observed
            .select(&place)
            .await
            .map(|images| assert_eq!(images, selected)),
        expected,
    );
}

#[tokio::test]
async fn cached_target_removal_is_definitive() {
    check_deletion(true, POST, Err(CardImageError::Unavailable)).await;
}

#[tokio::test]
async fn cached_target_survives_neighbor_removal() {
    check_deletion(true, NEIGHBOR, Ok(())).await;
}

#[tokio::test]
async fn cold_target_needs_reconfirmation_after_any_channel_removal() {
    check_deletion(false, POST, Err(CardImageError::Superseded)).await;
    check_deletion(false, NEIGHBOR, Err(CardImageError::Superseded)).await;
}

const PROXIED: &str =
    "https://chat.example.test/api/v4/image?url=https%3A%2F%2Fmedia.example.test%2Fcat.gif";

fn message_image(post: &Value, url: &str) -> Option<CardImageSource> {
    let bytes = serde_json::to_vec(post).unwrap();
    let images = post_images(&bytes, CHANNEL, POST, 400).unwrap();
    images.at(&PostImagePlace::message(url.into())?).cloned()
}

fn markdown_post() -> Value {
    json!({
        "id": POST,
        "channel_id": CHANNEL,
        "update_at": 400,
        "delete_at": 0,
        "message": format!("![cat]({PROXIED}) ![other](https://media.example.test/dog.png)"),
        "props": {},
        "metadata": {
            "images": {
                PROXIED: {"width": 498, "height": 280, "format": "gif", "frame_count": 12},
            },
        },
    })
}

#[test]
fn message_images_match_only_the_exact_signed_destination() {
    let post = markdown_post();
    let image = message_image(&post, PROXIED).unwrap();
    assert_eq!(image.url, PROXIED);
    assert_eq!(
        image.dimensions,
        Some(CardImageDimensions {
            width: 498,
            height: 280,
        })
    );
    assert_eq!(image.frame_count, Some(12));
    // The signed text shows the proxied destination as a Markdown image.
    assert!(image.may_animate);
    // The message alone cannot name a source. Neither can the unproxied original.
    assert!(message_image(&post, "https://media.example.test/dog.png").is_none());
    assert!(message_image(&post, "https://media.example.test/cat.gif").is_none());
    assert!(message_image(&post, &format!("{PROXIED} ")).is_none());
    assert!(message_image(&post, &PROXIED.to_uppercase()).is_none());
    // Card places remain empty without attachments or an embed.
    let bytes = serde_json::to_vec(&post).unwrap();
    assert!(
        post_images(&bytes, CHANNEL, POST, 400)
            .unwrap()
            .cards
            .is_empty()
    );
}

#[test]
fn message_images_ignore_link_preview_removal_and_include_card_keys() {
    let mut post = wire();
    post["props"]["remove_link_preview"] = json!("true");
    assert_eq!(message_image(&post, FIRST).unwrap().url, FIRST);
    assert_eq!(
        message_image(&post, "/static/footer.png")
            .unwrap()
            .dimensions,
        None
    );
    let mut post = markdown_post();
    post["props"]["remove_link_preview"] = json!("true");
    assert!(message_image(&post, PROXIED).is_some());
}

#[test]
fn message_image_destinations_are_bounded() {
    assert!(PostImagePlace::message(String::new()).is_none());
    let origin = "https://media.example.test/";
    let longest = format!(
        "{origin}{}",
        "a".repeat(MAX_MESSAGE_IMAGE_URL - origin.len())
    );
    assert_eq!(longest.len(), MAX_MESSAGE_IMAGE_URL);
    assert!(PostImagePlace::message(longest.clone()).is_some());
    let longer = format!("{longest}a");
    assert!(PostImagePlace::message(longer.clone()).is_none());
    let mut post = markdown_post();
    post["metadata"]["images"][&longest] = json!({"width": 1, "height": 1});
    post["metadata"]["images"][&longer] = json!({"width": 1, "height": 1});
    let bytes = serde_json::to_vec(&post).unwrap();
    let images = post_images(&bytes, CHANNEL, POST, 400).unwrap();
    assert!(images.message.contains_key(&longest));
    assert!(!images.message.contains_key(&longer));
}

#[test]
fn message_images_belong_to_the_observed_version() {
    let post = markdown_post();
    let bytes = serde_json::to_vec(&post).unwrap();
    assert_eq!(
        post_images(&bytes, CHANNEL, POST, 399).err(),
        Some(CardImageError::VersionMismatch)
    );
    let mut deleted = post;
    deleted["delete_at"] = json!(500);
    let bytes = serde_json::to_vec(&deleted).unwrap();
    assert_eq!(
        post_images(&bytes, CHANNEL, POST, 400).err(),
        Some(CardImageError::Unavailable)
    );
}

#[test]
fn only_message_images_and_an_image_link_preview_may_animate() {
    let gif = "https://media.test/cat.gif";
    let counted = json!({gif: {"width": 480, "height": 270, "format": "gif", "frame_count": 90}});
    let image_place = PostImagePlace::Card(CardImagePlace {
        card: 0,
        role: CardImageRole::Image,
    });
    let post = |metadata: Value, props: Value| {
        json!({
            "id": POST, "channel_id": CHANNEL, "update_at": 400, "delete_at": 0,
            "message": gif, "props": props, "metadata": metadata,
        })
    };
    let read =
        |post: &Value| post_images(&serde_json::to_vec(post).unwrap(), CHANNEL, POST, 400).unwrap();

    let preview = read(&post(
        json!({"embeds": [{"type": "image", "url": gif}], "images": counted}),
        json!({}),
    ));
    let source = preview.at(&image_place).unwrap();
    assert_eq!((source.may_animate, source.frame_count), (true, Some(90)));
    // The same key read as a message image is not a Markdown image of the text.
    assert!(!preview.message[gif].may_animate);

    let opengraph = read(&post(
        json!({
            "embeds": [{"type": "opengraph", "url": "https://media.test/page",
                "data": {"images": [{"secure_url": gif}]}}],
            "images": counted,
        }),
        json!({}),
    ));
    let source = opengraph.at(&image_place).unwrap();
    assert_eq!((source.may_animate, source.frame_count), (false, Some(90)));

    let attachments = read(&post(
        json!({"embeds": [{"type": "message_attachment"}], "images": counted}),
        json!({"attachments": [{
            "image_url": gif, "thumb_url": gif, "author_icon": gif, "footer_icon": gif,
        }]}),
    ));
    for role in CardImageRole::ALL {
        let place = PostImagePlace::Card(CardImagePlace { card: 0, role });
        assert!(!attachments.at(&place).unwrap().may_animate);
    }
}

#[test]
fn card_only_gifs_never_animate_as_message_images() {
    let gif = "https://media.test/cat.gif";
    let counted = json!({gif: {"width": 480, "height": 270, "format": "gif", "frame_count": 90}});
    let read = |message: &str, metadata: Value, props: Value| {
        let post = json!({
            "id": POST, "channel_id": CHANNEL, "update_at": 400, "delete_at": 0,
            "message": message, "props": props, "metadata": metadata,
        });
        post_images(&serde_json::to_vec(&post).unwrap(), CHANNEL, POST, 400).unwrap()
    };
    let message_place = PostImagePlace::Message(gif.into());
    let image_place = PostImagePlace::Card(CardImagePlace {
        card: 0,
        role: CardImageRole::Image,
    });

    // An animated GIF that only an Open Graph page names.
    let opengraph = read(
        "Read https://media.test/page",
        json!({
            "embeds": [{"type": "opengraph", "url": "https://media.test/page",
                "data": {"images": [{"secure_url": gif}]}}],
            "images": counted,
        }),
        json!({}),
    );
    for place in [&message_place, &image_place] {
        let source = opengraph.at(place).unwrap();
        assert_eq!((source.may_animate, source.frame_count), (false, Some(90)));
    }

    // An animated GIF in an attachment's role or in Markdown inside its text.
    let attachment = read(
        "",
        json!({"embeds": [{"type": "message_attachment"}], "images": counted}),
        json!({"attachments": [{"text": format!("![cat]({gif})"), "thumb_url": gif}]}),
    );
    assert!(!attachment.at(&message_place).unwrap().may_animate);
    let thumbnail = PostImagePlace::Card(CardImagePlace {
        card: 0,
        role: CardImageRole::Thumbnail,
    });
    assert!(!attachment.at(&thumbnail).unwrap().may_animate);

    // Text that only quotes the Markdown, or names the link elsewhere, proves nothing.
    for message in [
        format!("`![cat]({gif})`"),
        format!("[cat]({gif})"),
        format!("<{gif}>"),
        format!("    {gif}"),
    ] {
        let images = read(
            &message,
            json!({"embeds": [{"type": "image", "url": gif}], "images": counted}),
            json!({}),
        );
        assert!(!images.at(&message_place).unwrap().may_animate, "{message}");
        assert!(!images.at(&image_place).unwrap().may_animate, "{message}");
    }

    // The message's own Markdown image animates even when a card shares its URL.
    let shared = read(
        &format!("![cat]({gif})"),
        json!({
            "embeds": [{"type": "opengraph", "url": "https://media.test/page",
                "data": {"images": [{"secure_url": gif}]}}],
            "images": counted,
        }),
        json!({}),
    );
    assert!(shared.at(&message_place).unwrap().may_animate);
    assert!(!shared.at(&image_place).unwrap().may_animate);
}
