mod delivery;

use super::*;
use crate::authentication::NativeAuthentication;
use crate::history::PostChange;
use crate::models::LoginRequest;
use crate::native_http::NativeHttp;
use crate::sessions::fixture::{TestVault, using};
use reqwest::{Method, Request};
use serde::Deserialize;
use std::path::Path;

type TestResult<T = ()> = Result<T, Box<dyn std::error::Error + Send + Sync>>;

const PLACES: [CardImagePlace; 7] = [
    CardImagePlace {
        card: 1,
        role: CardImageRole::Image,
    },
    CardImagePlace {
        card: 2,
        role: CardImageRole::Image,
    },
    CardImagePlace {
        card: 0,
        role: CardImageRole::Image,
    },
    CardImagePlace {
        card: 1,
        role: CardImageRole::AuthorIcon,
    },
    CardImagePlace {
        card: 1,
        role: CardImageRole::Thumbnail,
    },
    CardImagePlace {
        card: 1,
        role: CardImageRole::FooterIcon,
    },
    CardImagePlace {
        card: 2,
        role: CardImageRole::Thumbnail,
    },
];

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Fixture {
    version: String,
    team_id: String,
    channel_id: String,
    root_id: String,
    root_version: i64,
    reply_id: String,
    reply_version: i64,
    first: String,
    second: String,
    missing: String,
}

#[derive(Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct Counts {
    root: u32,
    reply: u32,
    no_session: u32,
    history: u32,
    image: u32,
    held: u32,
    released: u32,
}

async fn control<T: serde::de::DeserializeOwned>(
    http: &NativeHttp,
    base: &str,
    action: &str,
) -> TestResult<T> {
    let url = format!("{base}/control/{action}").parse()?;
    let response = http.send(Request::new(Method::GET, url)).await?;
    assert_eq!(response.status(), StatusCode::OK, "{action}");
    Ok(serde_json::from_slice(&response.bytes().await?)?)
}

async fn connect(
    base: &str,
    http: &NativeHttp,
    root: &Path,
    username: &str,
    password: &str,
) -> TestResult<(Arc<RestConnection>, AccountSessions, String)> {
    let login: LoginRequest =
        serde_json::from_value(json!({"login_id": username, "password": password}))?;
    let sessions = using(Arc::new(TestVault::with_history(root.to_owned())));
    let user = NativeAuthentication::with_client(base, || Ok(http.clone()))?
        .sign_in(&sessions, login)
        .await?;
    let connection = RestConnection::with_client(base, || Ok(http.clone()))?
        .for_account(&sessions, user.user_id())
        .await?;
    let url = format!("{base}/api/v4/users/me").parse()?;
    let response = connection.send(Request::new(Method::GET, url)).await?;
    assert_eq!(response.status(), StatusCode::OK);
    let identity: Value = serde_json::from_slice(&response.bytes().await?)?;
    assert_eq!(identity["roles"], "system_user");
    assert_eq!(identity["id"], user.user_id());
    Ok((Arc::new(connection), sessions, user.user_id().to_owned()))
}

fn urls(images: &[Option<CardImageSource>]) -> Vec<Option<&str>> {
    images
        .iter()
        .map(|image| image.as_ref().map(|image| image.url.as_str()))
        .collect()
}

#[tokio::test]
async fn cached_versions_and_replaced_observations_stop_before_the_network() -> TestResult {
    let base = "https://chat.example.test/room";
    let root = tempfile::tempdir()?;
    let sessions = using(Arc::new(TestVault::with_history(root.path().to_owned())));
    let user = "XYZ01234567890123456789012";
    sessions.activate(base, user, "synthetic-token").await?;
    let connection = RestConnection::new(base)?
        .for_account(&sessions, user)
        .await?;
    let mut history = connection.open_history(&sessions).await?;
    let connection = Arc::new(connection);
    let change: PostChange = serde_json::from_value(json!({
        "kind": "save", "id": POST, "channelId": CHANNEL, "userId": user,
        "createAt": 1, "updateAt": 50, "editAt": 0, "type": "",
        "message": "Cached text", "hashtags": "", "isPinned": false,
        "cards": [{"fields": [], "image": {"url": "https://stale.example.test/card.png"}}]
    }))?;
    let load = history.begin_channel_load(CHANNEL)?;
    history.apply_channel_page(load, &[change])?;
    let window = connection
        .card_image_window(&sessions, CHANNEL, POST)
        .await?;
    let old = window.observe(49)?;
    assert_eq!(
        old.select(&PLACES[..1]).await.unwrap_err(),
        CardImageError::VersionMismatch
    );
    let same_version = window.observe(50)?;
    let current = window.observe(50)?;
    assert_eq!(
        same_version.select(&PLACES[..1]).await.unwrap_err(),
        CardImageError::Superseded
    );
    window.invalidate();
    assert_eq!(
        current.select(&PLACES[..1]).await.unwrap_err(),
        CardImageError::Superseded
    );
    let proxy =
        format!("{base}/api/v4/image?url=https%3A%2F%2Ffixture.invalid%2Fcard.png").parse()?;
    assert_eq!(
        connection
            .send(Request::new(Method::GET, proxy))
            .await
            .unwrap_err(),
        TransportError::OperationDenied
    );
    Ok(())
}

#[tokio::test]
#[ignore = "requires the isolated signed Mattermost compatibility fixture"]
async fn signed_stock_posts() -> TestResult {
    let base = std::env::var("UMMKA_CARD_FIXTURE_BASE")?;
    let password = std::env::var("UMMKA_CARD_FIXTURE_PASSWORD")?;
    let ca =
        reqwest::Certificate::from_pem(&std::fs::read(std::env::var("UMMKA_CARD_FIXTURE_CA")?)?)?;
    let http = NativeHttp::with_policy(move |builder| builder.tls_certs_merge([ca.clone()]))?;
    let fixture: Fixture = control(&http, &base, "fixture").await?;
    let counts = || control::<Counts>(&http, &base, "counts");
    let temp = tempfile::tempdir()?;
    let (reader, sessions, user_id) = connect(
        &base,
        &http,
        &temp.path().join("reader"),
        "card-reader",
        &password,
    )
    .await?;
    let (outside, outside_sessions, _) = connect(
        &base,
        &http,
        &temp.path().join("outside"),
        "card-outside",
        &password,
    )
    .await?;

    let mut local = reader.open_history(&sessions).await?;
    assert!(local.read_post(&fixture.reply_id)?.is_none());
    let root = reader
        .card_image_window(&sessions, &fixture.channel_id, &fixture.root_id)
        .await?;
    let root_view = root.observe(fixture.root_version)?;
    assert!(root_view.select::<CardImagePlace>(&[]).await?.is_empty());
    assert_eq!(counts().await?.root, 0);
    let images = root_view
        .select(&[CardImagePlace {
            card: 0,
            role: CardImageRole::Image,
        }])
        .await?;
    assert_eq!(urls(&images), [Some(fixture.first.as_str())]);

    let reply = reader
        .card_image_window(&sessions, &fixture.channel_id, &fixture.reply_id)
        .await?;
    let open = reply.observe(fixture.reply_version)?;
    let (one, two) = tokio::try_join!(open.select(&PLACES[..1]), open.select(&PLACES[1..]))?;
    let expected = [
        Some(fixture.first.as_str()),
        Some(fixture.second.as_str()),
        None,
        Some(fixture.second.as_str()),
        Some(fixture.missing.as_str()),
        Some(fixture.first.as_str()),
        None,
    ];
    assert_eq!([urls(&one), urls(&two)].concat(), expected);
    assert_eq!(
        one[0].as_ref().unwrap().dimensions,
        Some(CardImageDimensions {
            width: 4,
            height: 3
        })
    );
    assert!(two[3].as_ref().unwrap().dimensions.is_none());
    assert_eq!(urls(&open.select(&PLACES).await?), expected);
    assert_eq!(counts().await?.reply, 1);

    let denied = outside
        .card_image_window(&outside_sessions, &fixture.channel_id, &fixture.reply_id)
        .await?;
    assert_eq!(
        denied
            .observe(fixture.reply_version)?
            .select(&PLACES)
            .await
            .unwrap_err(),
        CardImageError::Unavailable
    );
    assert_eq!(counts().await?.reply, 2);

    let _: Value = control(&http, &base, "hold-next").await?;
    let old = reply.observe(fixture.reply_version)?;
    assert_eq!(
        open.select(&PLACES).await.unwrap_err(),
        CardImageError::Superseded
    );
    let new = async {
        let _: Value = control(&http, &base, "wait-held").await?;
        let version: i64 = control(&http, &base, "swap").await?;
        assert!(version >= fixture.reply_version);
        let observed = reply.observe(version)?;
        let switched = observed.select(&PLACES[..2]).await?;
        assert_eq!(
            urls(&switched),
            [Some(fixture.second.as_str()), Some(fixture.first.as_str())]
        );
        let _: Value = control(&http, &base, "release").await?;
        Ok::<_, Box<dyn std::error::Error + Send + Sync>>(version)
    };
    let (late, settled) = tokio::join!(old.select(&PLACES[..2]), new);
    assert_eq!(late.unwrap_err(), CardImageError::Superseded);
    let version = settled?;
    assert_eq!(counts().await?.reply, 4);

    // A stale projected address remains useful for layout and cannot authorize a source.
    let stale: PostChange = serde_json::from_value(json!({
        "kind": "save", "id": fixture.reply_id, "channelId": fixture.channel_id,
        "userId": user_id, "rootId": fixture.root_id, "createAt": 1,
        "updateAt": version, "editAt": 0, "type": "", "message": "Stored caption",
        "hashtags": "", "isPinned": false,
        "cards": [{"fields":[],"image":{"url":"https://stale.example.test/old.png",
            "metadata":{"width":4,"height":3}}}]
    }))?;
    let load = local.begin_channel_load(&fixture.channel_id)?;
    local.apply_channel_page(load, &[stale])?;
    let _: Value = control(&http, &base, "offline").await?;
    assert_eq!(
        reply
            .observe(version)?
            .select(&PLACES[..2])
            .await
            .unwrap_err(),
        CardImageError::Transport(TransportError::Network)
    );
    let stored = serde_json::to_value(local.read_post(&fixture.reply_id)?.unwrap())?;
    assert_eq!(stored["message"], "Stored caption");
    assert_eq!(stored["cards"][0]["image"]["metadata"]["width"], 4);
    let _: Value = control(&http, &base, "online").await?;

    let current = reply.observe(version)?;
    let current_images = current.select(&PLACES[..2]).await?;
    assert_eq!(
        urls(&current_images),
        [Some(fixture.second.as_str()), Some(fixture.first.as_str())]
    );
    let _: Value = control(&http, &base, "remove-member").await?;
    local.write(|tx| {
        tx.execute(
            "INSERT INTO channel_membership_change(channel_id, team_id) VALUES(?1, ?2)",
            rusqlite::params![fixture.channel_id, fixture.team_id],
        )
        .map(|_| ())
    })?;
    let membership = local
        .begin_channel_membership_update(&fixture.team_id, &fixture.channel_id)?
        .unwrap();
    assert!(local.finish_channel_membership_update(&membership, false)?);
    assert_eq!(
        current.select(&PLACES).await.unwrap_err(),
        CardImageError::Unavailable
    );
    assert_eq!(
        reply.observe(version)?.select(&PLACES).await.unwrap_err(),
        CardImageError::Unavailable
    );
    let _: Value = control(&http, &base, "rejoin").await?;
    let membership = local
        .begin_channel_membership_update(&fixture.team_id, &fixture.channel_id)?
        .unwrap();
    assert!(local.finish_channel_membership_update(&membership, true)?);
    assert!(local.read_post(&fixture.reply_id)?.is_none());
    let restored = reply.observe(version)?;
    let current_images = restored.select(&PLACES[..2]).await?;
    assert_eq!(
        urls(&current_images),
        [Some(fixture.second.as_str()), Some(fixture.first.as_str())]
    );

    let _: Value = control(&http, &base, "delete").await?;
    let load = local.begin_channel_load(&fixture.channel_id)?;
    local.apply_channel_page(
        load,
        &[PostChange::Remove {
            id: fixture.reply_id.clone(),
            channel_id: fixture.channel_id.clone(),
        }],
    )?;
    assert_eq!(
        restored.select(&PLACES).await.unwrap_err(),
        CardImageError::Superseded
    );
    let deleted = reply.observe(version)?;
    assert_eq!(
        deleted.select(&PLACES).await.unwrap_err(),
        CardImageError::Unavailable
    );
    sessions.forget(&base, &user_id).await?;
    assert_eq!(
        root_view
            .select(&[CardImagePlace {
                card: 0,
                role: CardImageRole::Image
            }])
            .await
            .unwrap_err(),
        CardImageError::Transport(TransportError::SessionUnavailable)
    );
    assert_eq!(
        counts().await?,
        Counts {
            root: 1,
            reply: 9,
            no_session: 0,
            history: 0,
            image: 0,
            held: 1,
            released: 1
        }
    );
    println!(
        "Mattermost {} passed signed root/reply image selection, all four roles, one read across concurrent selections and redraw, account isolation, supersession, offline, access loss/rejoin and deletion",
        fixture.version
    );
    Ok(())
}
