use super::*;
use sha2::{Digest, Sha256};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeliveryFixture {
    version: String,
    team_id: String,
    channel_id: String,
    reply_id: String,
    reply_version: i64,
    root_id: String,
    origin: String,
    camo: String,
}

#[derive(Debug, Deserialize)]
struct ImageWire {
    method: String,
    kind: String,
    authorization: bool,
    cookie: bool,
    referer: bool,
}

async fn image_wire(http: &NativeHttp, target: &str) -> TestResult<Vec<ImageWire>> {
    let url = format!("{target}/fixture-observations").parse()?;
    let response = http.send(Request::new(Method::GET, url)).await?;
    assert_eq!(response.status(), StatusCode::OK);
    Ok(serde_json::from_slice(&response.bytes().await?)?)
}

#[derive(Deserialize, PartialEq, Eq, Debug)]
#[serde(rename_all = "camelCase")]
struct DeliveryCounts {
    reply: u32,
    history: u32,
    no_session: u32,
    image: u32,
    files: u32,
    config: u32,
    held: u32,
    closed: u32,
}

#[derive(Deserialize)]
struct ConfigurationResponse {
    status: u16,
    error: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SameOriginWire {
    requests: Vec<SameOriginRequest>,
    unexpected_hop: usize,
}

#[derive(Debug, Deserialize)]
struct SameOriginRequest {
    mount: String,
    method: String,
    authorization: bool,
    cookie: bool,
    referer: bool,
}

const fn image_at(card: usize) -> CardImagePlace {
    CardImagePlace {
        card,
        role: CardImageRole::Image,
    }
}

// Static and animated GIF/WebP keep all encoded data. AVIF works only when
// the fixture installation confirms direct transport.
const FORMAT_IMAGES: [(usize, &str); 5] = [
    (
        4,
        "c7421c9b823aca6522ba3f9a3c45099df82cfd9ae81975e809a187794f0b894c",
    ),
    (
        5,
        "e3f1147e5008886d6029582905420c95020b4908852e9e3fc1b288a66302eb9b",
    ),
    (
        6,
        "58f9cb3ae3663955833b2e38bb73583b465dc069789aae8bb365a7d1823e504c",
    ),
    (
        7,
        "86ffd815a9dabae06b608057db11a899c52a653c7471e65e27f9b52b2e19e871",
    ),
    (
        8,
        "fe016aa57d26a05d45701abf353a3b547c977e6d61832cb73cb78011b243e1db",
    ),
];

#[tokio::test]
#[ignore = "requires isolated pinned stock Mattermost, two HTTPS inspectors and fixture CA"]
async fn signed_stock_image_delivery() -> TestResult {
    use CardImageDeliveryError as DeliveryError;

    let base = std::env::var("UMMKA_CARD_FIXTURE_BASE")?;
    let password = std::env::var("UMMKA_CARD_FIXTURE_PASSWORD")?;
    let ca =
        reqwest::Certificate::from_pem(&std::fs::read(std::env::var("UMMKA_CARD_FIXTURE_CA")?)?)?;
    let loopback = "127.0.0.1:0".parse()?;
    let fixture_tls = || {
        let ca = ca.clone();
        NativeHttp::with_policy(move |builder| {
            builder
                .no_proxy()
                .referer(false)
                .tls_certs_merge([ca.clone()])
                .resolve("image-origin.example.test", loopback)
                .resolve("image-camo.example.test", loopback)
        })
    };
    let http = fixture_tls()?;
    let fixture: DeliveryFixture = control(&http, &base, "fixture").await?;
    let counts = || control::<DeliveryCounts>(&http, &base, "counts");
    let check = |action: &'static str| control::<Value>(&http, &base, action);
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
    let mut history = reader.open_history(&sessions).await?;
    assert!(history.read_post(&fixture.reply_id)?.is_none());
    let window = reader
        .card_image_window(&sessions, &fixture.channel_id, &fixture.reply_id)
        .await?;
    let outsider = outside
        .card_image_window(&outside_sessions, &fixture.channel_id, &fixture.reply_id)
        .await?;
    let cancel = CancellationToken::new();
    let initial = window.observe(fixture.reply_version)?;
    let before = counts().await?;
    assert_eq!(initial.deliver(image_at(3), &cancel).await?, None);
    let empty = counts().await?;
    assert_eq!(empty.reply, before.reply + 1);
    assert_eq!((empty.config, empty.image, empty.files), (0, 0, 0));
    assert_eq!(
        outsider
            .observe(fixture.reply_version)?
            .deliver(image_at(0), &cancel)
            .await,
        Err(DeliveryError::Selection(CardImageError::Unavailable)),
    );
    assert_eq!(counts().await?.config, 0);

    let before_direct = image_wire(&http, &fixture.origin).await?;
    let first = initial
        .deliver_with(image_at(0), &cancel, fixture_tls)
        .await?
        .unwrap();
    let second = initial
        .deliver_with(image_at(1), &cancel, fixture_tls)
        .await?
        .unwrap();
    let sha = |bytes: &[u8]| -> String {
        Sha256::digest(bytes)
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect()
    };
    assert_eq!(
        sha(&first),
        "b808a522634fd94d5f67a0dd06a64a1ca7a28a3e1956ba996014a314e0f1f2ff"
    );
    assert_eq!(
        sha(&second),
        "9ded554f515a6a0993e7bc9ca8dfb355d61c3a48f9180773f9921caf1e4252f1"
    );
    // Known distinct 4×3 and 1×1 fixtures, exact bytes through all subsequent paths.
    assert_eq!((first.len(), second.len()), (73, 68));
    assert_eq!(&first[16..24], &[0, 0, 0, 4, 0, 0, 0, 3]);
    assert_eq!(&second[16..24], &[0, 0, 0, 1, 0, 0, 0, 1]);
    assert_eq!(counts().await?.image, 0);

    let before_redirect = image_wire(&http, &fixture.origin).await?;
    let direct = &before_redirect[before_direct.len()..];
    assert_eq!(direct.len(), 2);
    assert!(direct.iter().all(|entry| entry.method == "GET"
        && !entry.authorization
        && !entry.cookie
        && !entry.referer));
    assert_eq!(
        initial
            .deliver_with(
                CardImagePlace {
                    card: 0,
                    role: CardImageRole::FooterIcon
                },
                &cancel,
                fixture_tls
            )
            .await,
        Err(DeliveryError::Redirect)
    );
    let after_redirect = image_wire(&http, &fixture.origin).await?;
    assert_eq!(
        after_redirect
            .iter()
            .filter(|entry| entry.method == "GET")
            .count(),
        before_redirect
            .iter()
            .filter(|entry| entry.method == "GET")
            .count()
            + 1,
    );

    for (slot, expected_sha) in FORMAT_IMAGES {
        let bytes = initial
            .deliver_with(image_at(slot), &cancel, fixture_tls)
            .await?
            .unwrap();
        assert_eq!(sha(&bytes), expected_sha);
    }
    assert_eq!(
        initial
            .deliver_with(image_at(9), &cancel, fixture_tls)
            .await,
        Err(DeliveryError::InvalidImage)
    );

    assert_eq!(
        initial.deliver(image_at(2), &cancel).await?,
        Some(first.clone())
    );
    let files_before = counts().await?;
    for role in [CardImageRole::AuthorIcon, CardImageRole::Thumbnail] {
        assert!(
            initial
                .deliver(CardImagePlace { card: 2, role }, &cancel)
                .await?
                .is_some()
        );
    }
    assert_eq!(counts().await?.files, files_before.files + 2);
    assert_eq!(counts().await?.config, files_before.config);
    check("oversize-file").await?;
    assert_eq!(
        tokio::time::timeout(
            std::time::Duration::from_secs(5),
            initial.deliver(image_at(2), &cancel)
        )
        .await?,
        Err(DeliveryError::TooLarge)
    );

    assert_eq!(check("proxy-local").await?, 200);
    assert_eq!(
        initial.deliver(image_at(0), &cancel).await?,
        Some(first.clone())
    );
    assert_eq!(
        initial.deliver(image_at(1), &cancel).await?,
        Some(second.clone())
    );
    assert_eq!(counts().await?.image, 2);
    for (slot, expected_sha) in FORMAT_IMAGES[..4].iter().copied() {
        let bytes = initial.deliver(image_at(slot), &cancel).await?.unwrap();
        assert_eq!(sha(&bytes), expected_sha);
    }
    assert_eq!(
        initial
            .deliver_with(image_at(8), &cancel, || panic!(
                "must keep configured proxy"
            ))
            .await,
        Err(DeliveryError::Status(403))
    );
    check("file-location").await?;
    assert!(initial.deliver(image_at(0), &cancel).await?.is_some());
    check("another-location").await?;
    assert_eq!(
        initial.deliver(image_at(0), &cancel).await,
        Err(DeliveryError::Redirect)
    );

    let supported: ConfigurationResponse = control(&http, &base, "proxy-camo").await?;
    let camo_before = image_wire(&http, &fixture.camo).await?;
    assert!(camo_before.is_empty());
    if fixture.version == "10.10.1" {
        assert_eq!(supported.status, 200);
        assert_eq!(
            initial
                .deliver_with(image_at(0), &cancel, fixture_tls)
                .await?,
            Some(first.clone())
        );
        assert_eq!(
            initial
                .deliver_with(image_at(1), &cancel, fixture_tls)
                .await?,
            Some(second.clone())
        );
        let camo = image_wire(&http, &fixture.camo).await?;
        assert_eq!(camo.len(), 2);
        assert!(camo.iter().all(|entry| entry.method == "GET"
            && !entry.authorization
            && !entry.cookie
            && !entry.referer));

        for mount in ["proxy-camo-edge", "proxy-camo-workspace"] {
            let configured: ConfigurationResponse = control(&http, &base, mount).await?;
            assert_eq!(configured.status, 200);
            assert_eq!(
                initial
                    .deliver_with(image_at(0), &cancel, fixture_tls)
                    .await?,
                Some(first.clone())
            );
        }
        check("camo-redirect").await?;
        assert_eq!(
            initial
                .deliver_with(image_at(0), &cancel, fixture_tls)
                .await,
            Err(DeliveryError::Redirect)
        );
        let same_origin: SameOriginWire = control(&http, &base, "same-origin-wire").await?;
        assert_eq!(same_origin.unexpected_hop, 0);
        assert_eq!(
            same_origin
                .requests
                .iter()
                .map(|entry| entry.mount.as_str())
                .collect::<Vec<_>>(),
            [
                "/edge/camo/pictures",
                "/workspace/camo/pictures",
                "/workspace/camo/pictures"
            ],
        );
        assert!(
            same_origin
                .requests
                .iter()
                .all(|entry| entry.method == "GET"
                    && !entry.authorization
                    && !entry.cookie
                    && !entry.referer)
        );
        println!("Same-origin Camo wire: {same_origin:?}");
    } else {
        assert_eq!(fixture.version, "12.1.0");
        assert_eq!(supported.status, 400);
        assert_eq!(
            supported.error.as_deref(),
            Some("model.config.is_valid.atmos_camo_image_proxy_removed.app_error")
        );
    }
    for target in [fixture.origin.as_str(), fixture.camo.as_str()] {
        let entries = image_wire(&http, target).await?;
        assert!(
            entries
                .iter()
                .all(|entry| !entry.authorization && !entry.cookie),
            "{entries:?}"
        );
        assert!(
            entries
                .iter()
                .filter(|entry| entry.kind == "native")
                .all(|entry| !entry.referer),
            "{entries:?}"
        );
        println!("Independent wire {target}: {entries:?}");
    }
    assert_eq!(check("proxy-local").await?, 200);

    check("hold-next").await?;
    let cancellable = CancellationToken::new();
    let stop = async {
        check("wait-held").await?;
        cancellable.cancel();
        check("wait-closed").await?;
        check("release").await?;
        Ok::<_, Box<dyn std::error::Error + Send + Sync>>(())
    };
    let (aborted, stopped) = tokio::time::timeout(std::time::Duration::from_secs(8), async {
        tokio::join!(initial.deliver(image_at(0), &cancellable), stop)
    })
    .await?;
    stopped?;
    assert_eq!(aborted, Err(DeliveryError::Cancelled));
    assert_eq!(counts().await?.closed, 1);

    check("hold-next").await?;
    let switch = async {
        check("wait-held").await?;
        let version: i64 = control(&http, &base, "swap").await?;
        let changed = window.observe(version)?;
        assert_eq!(
            changed.deliver(image_at(0), &cancel).await?,
            Some(second.clone())
        );
        assert_eq!(
            changed.deliver(image_at(1), &cancel).await?,
            Some(first.clone())
        );
        check("release").await?;
        Ok::<_, Box<dyn std::error::Error + Send + Sync>>(version)
    };
    let (late, version) = tokio::join!(initial.deliver(image_at(0), &cancel), switch);
    assert_eq!(
        late,
        Err(DeliveryError::Selection(CardImageError::Superseded))
    );
    let version = version?;
    let active = window.observe(version)?;

    check("hold-next").await?;
    let lose_access = async {
        check("wait-held").await?;
        check("remove-member").await?;
        history.write(|tx| {
            tx.execute(
                "INSERT INTO channel_membership_change(channel_id, team_id) VALUES(?1, ?2)",
                rusqlite::params![fixture.channel_id, fixture.team_id],
            )
            .map(|_| ())
        })?;
        let membership = history
            .begin_channel_membership_update(&fixture.team_id, &fixture.channel_id)?
            .unwrap();
        assert!(history.finish_channel_membership_update(&membership, false)?);
        check("release").await?;
        Ok::<_, Box<dyn std::error::Error + Send + Sync>>(())
    };
    let (late, removed) = tokio::join!(active.deliver(image_at(0), &cancel), lose_access);
    removed?;
    assert_eq!(
        late,
        Err(DeliveryError::Selection(CardImageError::Unavailable))
    );
    check("rejoin").await?;
    let membership = history
        .begin_channel_membership_update(&fixture.team_id, &fixture.channel_id)?
        .unwrap();
    assert!(history.finish_channel_membership_update(&membership, true)?);
    let active = window.observe(version)?;
    assert_eq!(active.deliver(image_at(0), &cancel).await?, Some(second));

    check("hold-next").await?;
    let delete = async {
        check("wait-held").await?;
        check("delete").await?;
        let load = history.begin_channel_load(&fixture.channel_id)?;
        history.apply_channel_page(
            load,
            &[PostChange::Remove {
                id: fixture.reply_id.clone(),
                channel_id: fixture.channel_id.clone(),
            }],
        )?;
        check("release").await?;
        Ok::<_, Box<dyn std::error::Error + Send + Sync>>(())
    };
    let (late, deleted) = tokio::join!(active.deliver(image_at(0), &cancel), delete);
    deleted?;
    assert_eq!(
        late,
        Err(DeliveryError::Selection(CardImageError::Superseded))
    );
    let blocked = window.observe(version)?;
    assert_eq!(
        blocked.deliver(image_at(0), &cancel).await,
        Err(DeliveryError::Selection(CardImageError::Unavailable))
    );

    // Restart a signed download in the still-visible root and retire its login mid-body.
    let root_window = reader
        .card_image_window(&sessions, &fixture.channel_id, &fixture.root_id)
        .await?;
    let root_version = control(&http, &base, "current-root").await?;
    let root = root_window.observe(root_version)?;
    check("hold-next").await?;
    let retire = async {
        check("wait-held").await?;
        sessions.forget(&base, &user_id).await?;
        check("wait-closed").await?;
        check("release").await?;
        Ok::<_, Box<dyn std::error::Error + Send + Sync>>(())
    };
    let (late, retired) = tokio::time::timeout(std::time::Duration::from_secs(8), async {
        tokio::join!(root.deliver(image_at(0), &cancel), retire)
    })
    .await?;
    retired?;
    assert_eq!(
        late,
        Err(DeliveryError::Selection(CardImageError::Transport(
            TransportError::SessionUnavailable
        )))
    );
    let totals = counts().await?;
    assert_eq!((totals.history, totals.no_session, totals.held), (0, 0, 5));
    assert!(totals.closed >= 2);
    println!(
        "Mattermost {} signed delivery passed ordered bytes, GIF/WebP, direct-only AVIF, routes, Camo, limits, body cancellation and stale ownership ({totals:?})",
        fixture.version
    );
    Ok(())
}
