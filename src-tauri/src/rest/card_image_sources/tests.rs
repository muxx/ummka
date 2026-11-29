use super::*;
use serde_json::json;

#[cfg(target_os = "macos")]
mod signed;

const CHANNEL: &str = "Abc01234567890123456789012";
const POST: &str = "Def01234567890123456789012";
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
    let cards = post_images(&bytes, CHANNEL, POST, 400).unwrap().0;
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
    assert_eq!(check(&item, CHANNEL, POST, 401), CardImageError::Superseded);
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
    assert!(result.0.is_empty());
}
