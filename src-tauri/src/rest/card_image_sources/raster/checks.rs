use super::*;
use crate::pdf::card_image_pixels;
use crate::{
    authentication::NativeAuthentication,
    models::LoginRequest,
    rest::{RestConnection, card_image_sources::CardImageRole},
    sessions::AccountSessions,
};
use reqwest::{Certificate, Method, Request, StatusCode};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::Digest;

type Check<T> = Result<T, Box<dyn std::error::Error + Send + Sync>>;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Fixture {
    version: String,
    team_id: String,
    channel_id: String,
    reply_id: String,
    reply_version: i64,
}

async fn control<T: serde::de::DeserializeOwned>(
    client: &NativeHttp,
    base: &str,
    action: &str,
) -> Check<T> {
    let url = format!("{base}/control/{action}").parse()?;
    let response = client.send(Request::new(Method::GET, url)).await?;
    assert_eq!(response.status(), StatusCode::OK);
    Ok(serde_json::from_slice(&response.bytes().await?)?)
}

const fn image(card: usize) -> CardImagePlace {
    CardImagePlace {
        card,
        role: CardImageRole::Image,
    }
}

fn pixel(frame: &CardImageRaster, x: u32, y: u32, color: [u8; 4], tolerance: u8) {
    let position = ((y * frame.width + x) * 4) as usize;
    let actual = &frame.rgba[position..position + 4];
    assert!(
        actual
            .iter()
            .zip(color)
            .all(|(actual, want)| actual.abs_diff(want) <= tolerance),
        "pixel ({x}, {y}) is {actual:?}, expected {color:?} ±{tolerance}"
    );
}

fn sizes(frame: &CardImageRaster, source: (u32, u32), output: (u32, u32)) {
    assert_eq!((frame.source_width, frame.source_height), source);
    assert_eq!((frame.width, frame.height), output);
    assert_eq!(frame.rgba.len(), (output.0 * output.1 * 4) as usize);
}

const THUMB: &[u8] =
    include_bytes!("../../../../../scripts/native-http/fixtures/attachment-images/thumbnail.png");
const PREVIEW: &[u8] =
    include_bytes!("../../../../../scripts/native-http/fixtures/attachment-images/preview.jpg");
async fn check_attachment_frames(directory: &Path, cancel: &CancellationToken) -> Check<()> {
    // Both attachment representations keep their former frame header.
    #[cfg(target_os = "android")]
    let readers = pdf::ImageReaders::default();
    for (bytes, width, height) in [(THUMB, 4u8, 2u8), (PREVIEW, 48, 32)] {
        let source = private_descriptor(directory, bytes)?;
        #[cfg(target_os = "android")]
        let reader = readers.acquire();
        #[cfg(target_os = "android")]
        let active = cancel.clone();
        let attachment = pdf::decode_image(cancel.clone(), move || {
            #[cfg(target_os = "android")]
            {
                reader.read(source, 100, 100, &active)
            }
            #[cfg(not(target_os = "android"))]
            pdf::image_pixels(source, 100, 100)
        })
        .await
        .map_err(CardImageRasterError::from)?;
        assert_eq!(&attachment[..8], &[width, 0, 0, 0, height, 0, 0, 0]);
        assert_eq!(
            attachment.len(),
            8 + usize::from(width) * usize::from(height) * 4
        );
    }

    Ok(())
}

#[cfg(target_os = "android")]
async fn check_webp_orientations(directory: &Path, cancel: &CancellationToken) -> Check<()> {
    pdf::webp_check::check_frames(async |input: &[u8], bounds: (i32, i32)| {
        let file = private_descriptor(directory, input).map_err(|_| PdfError::Storage)?;
        pdf::decode_image(cancel.clone(), move || {
            pdf::card_image_pixels(file, bounds.0, bounds.1)
        })
        .await
    })
    .await
    .map_err(CardImageRasterError::from)?;
    Ok(())
}

#[cfg(target_os = "android")]
async fn check_webp_posters(seen: &CardImageObservation, cancel: &CancellationToken) -> Check<()> {
    let offset = seen
        .raster(image(21), 100, 100, cancel, card_image_pixels)
        .await?
        .unwrap();
    sizes(&offset, (48, 24), (48, 24));
    for (x, y) in [(0, 0), (47, 23), (30, 16)] {
        pixel(&offset, x, y, [0, 0, 0, 0], 0);
    }
    pixel(&offset, 13, 7, [223, 31, 45, 255], 2);
    pixel(&offset, 29, 15, [10, 221, 70, 180], 2);
    assert_eq!(offset.rgba[(15 * 48 + 29) * 4 + 3], 180);
    let scaled = seen
        .raster(image(21), 24, 12, cancel, card_image_pixels)
        .await?
        .unwrap();
    sizes(&scaled, (48, 24), (24, 12));
    pixel(&scaled, 5, 3, [0, 0, 0, 0], 0);
    pixel(&scaled, 7, 4, [223, 31, 45, 255], 2);

    let profile = seen
        .raster(image(22), 100, 100, cancel, card_image_pixels)
        .await?
        .unwrap();
    sizes(&profile, (16, 8), (16, 8));
    for (x, y, color) in [
        (2, 2, [238, 82, 54, 255]),
        (10, 2, [0, 180, 115, 125]),
        (2, 6, [0, 77, 226, 165]),
        (10, 6, [214, 104, 194, 13]),
    ] {
        pixel(&profile, x, y, color, 1);
        assert_eq!(
            profile.rgba[((y * profile.width + x) * 4 + 3) as usize],
            color[3]
        );
    }

    let large = seen
        .raster(image(23), 4096, 4096, cancel, card_image_pixels)
        .await?
        .unwrap();
    sizes(&large, (7680, 4320), (1365, 768));
    pixel(&large, 341, 192, [213, 99, 74, 128], 2);
    assert_eq!(
        large.rgba[((192 * large.width + 341) * 4 + 3) as usize],
        128
    );
    let wide = seen
        .raster(image(24), 4096, 4096, cancel, card_image_pixels)
        .await?
        .unwrap();
    sizes(&wide, (4096, 512), (2896, 362));
    pixel(&wide, 2000, 40, [36, 168, 212, 96], 2);
    assert_eq!(wide.rgba[((40 * wide.width + 2000) * 4 + 3) as usize], 96);
    Ok(())
}

async fn signed_cards(
    base: &str,
    password: &str,
    pem: &[u8],
    sessions: &AccountSessions,
    legacy_android: bool,
) -> Check<String> {
    let certificate = Certificate::from_pem(pem)?;
    let target: std::net::SocketAddr = "127.0.0.1:0".parse()?;
    let fixture_transport = || {
        let certificate = certificate.clone();
        NativeHttp::with_policy(move |builder| {
            builder
                .referer(false)
                .no_proxy()
                .tls_certs_only([certificate.clone()])
                .resolve("image-origin.example.test", target)
        })
    };
    let http = fixture_transport()?;
    let fixture: Fixture = control(&http, base, "fixture").await?;
    assert_eq!(control::<u16>(&http, base, "proxy-local").await?, 200);
    let login: LoginRequest =
        serde_json::from_value(json!({"login_id":"card-reader","password":password}))?;
    let user = NativeAuthentication::with_client(base, fixture_transport)?
        .sign_in(sessions, login)
        .await?;
    let reader = RestConnection::with_client(base, fixture_transport)?
        .for_account(sessions, user.user_id())
        .await?;
    let reader = std::sync::Arc::new(reader);
    let mut store = reader.open_history(sessions).await?;
    let window = reader
        .card_image_window(sessions, &fixture.channel_id, &fixture.reply_id)
        .await?;
    let seen = window.observe(fixture.reply_version)?;
    let cancel = CancellationToken::new();
    assert_eq!(
        seen.raster(image(3), 100, 100, &cancel, card_image_pixels)
            .await?,
        None
    );
    assert_eq!(
        seen.raster(image(0), 0, 100, &cancel, card_image_pixels)
            .await,
        Err(CardImageRasterError::Bounds)
    );
    let first = seen
        .raster(image(0), 100, 100, &cancel, card_image_pixels)
        .await?
        .unwrap();
    let second = seen
        .raster(image(1), 100, 100, &cancel, card_image_pixels)
        .await?
        .unwrap();
    sizes(&first, (4, 3), (4, 3));
    sizes(&second, (1, 1), (1, 1));
    assert_eq!(first.format, CardImageFormat::Png);
    assert_eq!(second.format, CardImageFormat::Png);
    assert_ne!(first.rgba, second.rgba);

    let alpha = seen
        .raster(image(10), 100, 100, &cancel, card_image_pixels)
        .await?
        .unwrap();
    sizes(&alpha, (48, 24), (48, 24));
    assert_eq!(alpha.format, CardImageFormat::Png);
    pixel(&alpha, 4, 4, [223, 31, 45, 255], 1);
    pixel(&alpha, 39, 4, [10, 221, 70, 180], 2);
    let small = seen
        .raster(image(10), 9, 32, &cancel, card_image_pixels)
        .await?
        .unwrap();
    sizes(&small, (48, 24), (9, 4));
    let jpeg = seen
        .raster(image(11), 100, 100, &cancel, card_image_pixels)
        .await
        .map_err(|error| format!("horizontal JPEG: {error}"))?
        .unwrap();
    sizes(&jpeg, (48, 24), (48, 24));
    assert_eq!(jpeg.format, CardImageFormat::Jpeg);
    pixel(&jpeg, 4, 4, [223, 31, 45, 255], 3);

    let a = [200, 20, 40, 255];
    let b = [20, 180, 7, 255];
    let c = [5, 30, 210, 255];
    let d = [235, 230, 100, 255];
    let variations = [
        [a, b, c, d],
        [b, a, d, c],
        [d, c, b, a],
        [c, d, a, b],
        [a, c, b, d],
        [c, a, d, b],
        [d, b, c, a],
        [b, d, a, c],
    ];
    for (slot, colors) in variations.into_iter().enumerate() {
        let frame = seen
            .raster(image(12 + slot), 100, 100, &cancel, card_image_pixels)
            .await
            .map_err(|error| format!("EXIF orientation {}: {error}", slot + 1))?
            .unwrap();
        let resolution = if slot < 4 { (48, 24) } else { (24, 48) };
        sizes(&frame, resolution, resolution);
        let w = resolution.0;
        let h = resolution.1;
        for ((x, y), color) in [
            (w / 4, h / 4),
            (3 * w / 4, h / 4),
            (w / 4, 3 * h / 4),
            (3 * w / 4, 3 * h / 4),
        ]
        .into_iter()
        .zip(colors)
        {
            pixel(&frame, x, y, color, 4);
        }
    }

    for (slot, format) in [
        (4, CardImageFormat::Gif),
        (5, CardImageFormat::Gif),
        (6, CardImageFormat::Webp),
        (7, CardImageFormat::Webp),
        (20, CardImageFormat::Png),
    ] {
        let frame = seen
            .raster(image(slot), 100, 100, &cancel, card_image_pixels)
            .await?
            .unwrap();
        sizes(&frame, (48, 24), (48, 24));
        assert_eq!(frame.format, format);
        pixel(&frame, 4, 4, [223, 31, 45, 255], 4);
    }

    #[cfg(target_os = "android")]
    {
        check_webp_posters(&seen, &cancel).await?;
        check_webp_orientations(store.private_directory(), &cancel).await?;
    }

    check_attachment_frames(store.private_directory(), &cancel).await?;
    let wide = private_descriptor(
        store.private_directory(),
        include_bytes!("../../../../../scripts/native-http/fixtures/attachment-images/wide.png"),
    )?;
    let frame = pdf::decode_image(cancel.clone(), move || {
        pdf::card_image_pixels(wide, 4096, 4096)
    })
    .await
    .map_err(CardImageRasterError::from)?;
    assert_eq!((frame.source_width, frame.source_height), (4096, 512));
    assert_eq!((frame.width, frame.height), (2896, 362));
    let too_many_pixels = private_descriptor(
        store.private_directory(),
        include_bytes!("../../../../../scripts/native-http/fixtures/attachment-images/large.png"),
    )?;
    assert_eq!(
        pdf::decode_image(cancel.clone(), move || pdf::card_image_pixels(
            too_many_pixels,
            50,
            50
        ))
        .await,
        Err(PdfError::RasterBounds)
    );
    let oversized = tempfile::tempfile_in(store.private_directory())?;
    oversized.set_len(16 * 1024 * 1024 + 1)?;
    assert_eq!(
        pdf::decode_image(cancel.clone(), move || pdf::card_image_pixels(
            oversized, 50, 50
        ))
        .await,
        Err(PdfError::RasterBounds)
    );

    // Give the signed proxy a still-fresh, visibly different representation
    // of the first image. The stock fixture also serves its original directly.
    let selected = seen.select(&[image(0)]).await?;
    let mut proxy: reqwest::Url = format!("{base}/api/v4/image").parse()?;
    proxy
        .query_pairs_mut()
        .append_pair("url", &selected[0].as_ref().unwrap().url);
    let response = tauri::http::Response::builder()
        .header("cache-control", "max-age=600")
        .body(Vec::new())?
        .into();
    let policy = crate::rest::card_image_delivery::CardImageCache::policy(
        &Request::new(Method::GET, proxy.clone()),
        &response,
        std::time::Duration::ZERO,
    )
    .expect("fresh proxy fixture");
    let proxy_bytes = seen.deliver(image(1), &cancel).await?.unwrap();
    reader
        .card_image_cache
        .insert(&proxy, policy, std::sync::Arc::new(proxy_bytes));
    assert_eq!(
        seen.raster(image(0), 100, 100, &cancel, card_image_pixels)
            .await?
            .as_ref(),
        Some(&second)
    );

    assert_eq!(control::<u16>(&http, base, "proxy-off").await?, 200);
    let seen = window.observe(fixture.reply_version)?;
    let direct = seen
        .raster_with(
            image(0),
            (100, 100),
            &cancel,
            fixture_transport,
            card_image_pixels,
        )
        .await?
        .unwrap();
    assert_eq!(direct, first);
    let exported = seen
        .deliver_with(image(0), &cancel, fixture_transport)
        .await?
        .unwrap();
    assert_eq!(
        direct.original_digest.as_slice(),
        sha2::Sha256::digest(&exported).as_slice()
    );
    let avif = seen
        .raster_with(
            image(8),
            (100, 100),
            &cancel,
            fixture_transport,
            card_image_pixels,
        )
        .await;
    let avif_support = match avif {
        Ok(Some(frame)) => {
            assert!(!legacy_android, "unexpected new AVIF support at API 24");
            sizes(&frame, (48, 24), (48, 24));
            assert_eq!(frame.format, CardImageFormat::Avif);
            pixel(&frame, 4, 4, [223, 31, 45, 255], 4);
            "RGBA"
        }
        Err(CardImageRasterError::Invalid) if cfg!(target_os = "android") => "unrecognized",
        Err(CardImageRasterError::Unavailable) if cfg!(target_os = "android") => {
            "decoder unavailable"
        }
        other => panic!("unexpected AVIF result: {other:?}"),
    };
    assert_eq!(control::<u16>(&http, base, "proxy-local").await?, 200);

    let (started, held) = tokio::sync::oneshot::channel();
    let (release, wait) = std::sync::mpsc::channel();
    let render = move |file, width, height| {
        let pixels = pdf::card_image_pixels(file, width, height);
        started.send(()).unwrap();
        wait.recv().unwrap();
        pixels
    };
    let lost_access = async {
        held.await?;
        control::<Value>(&http, base, "remove-member").await?;
        store.write(|tx| {
            tx.execute(
                "INSERT INTO channel_membership_change(channel_id, team_id) VALUES(?1, ?2)",
                rusqlite::params![fixture.channel_id, fixture.team_id],
            )
            .map(|_| ())
        })?;
        let ticket = store
            .begin_channel_membership_update(&fixture.team_id, &fixture.channel_id)?
            .unwrap();
        assert!(store.finish_channel_membership_update(&ticket, false)?);
        release.send(())?;
        Ok::<_, Box<dyn std::error::Error + Send + Sync>>(())
    };
    let (late, removed) = tokio::join!(
        seen.raster_with(image(0), (100, 100), &cancel, fixture_transport, render),
        lost_access,
    );
    removed?;
    assert_eq!(
        late,
        Err(CardImageRasterError::Delivery(
            CardImageError::Unavailable.into()
        ))
    );
    control::<Value>(&http, base, "rejoin").await?;
    let ticket = store
        .begin_channel_membership_update(&fixture.team_id, &fixture.channel_id)?
        .unwrap();
    assert!(store.finish_channel_membership_update(&ticket, true)?);
    let seen = window.observe(fixture.reply_version)?;

    let (started, held) = tokio::sync::oneshot::channel();
    let (release, wait) = std::sync::mpsc::channel();
    let request = CancellationToken::new();
    let render = move |file, width, height| {
        let pixels = pdf::card_image_pixels(file, width, height);
        started.send(()).unwrap();
        wait.recv().unwrap();
        pixels
    };
    let abort = async {
        held.await?;
        request.cancel();
        Ok::<_, Box<dyn std::error::Error + Send + Sync>>(())
    };
    let (cancelled, gated) = tokio::join!(
        seen.raster_with(image(7), (100, 100), &request, fixture_transport, render),
        abort,
    );
    gated?;
    assert_eq!(
        cancelled,
        Err(CardImageRasterError::Delivery(
            CardImageDeliveryError::Cancelled
        ))
    );
    release.send(())?;
    assert_eq!(
        seen.raster(image(1), 100, 100, &cancel, card_image_pixels)
            .await?,
        Some(second)
    );
    sessions.forget(base, user.user_id()).await?;
    Ok(format!(
        "Mattermost {} signed card raster, RGBA, orientations, decoder limits, AVIF {avif_support}, queue and access PASS",
        fixture.version
    ))
}

#[cfg(all(test, target_os = "macos"))]
#[tokio::test]
#[ignore = "requires the pinned signed Mattermost fixture and an app bundle with the XPC reader"]
async fn signed_xpc_card_raster() -> Check<()> {
    use crate::sessions::fixture::{TestVault, using};
    let folder = tempfile::tempdir()?;
    let sessions = using(std::sync::Arc::new(TestVault::with_history(
        folder.path().to_owned(),
    )));
    let evidence = signed_cards(
        &std::env::var("UMMKA_CARD_FIXTURE_BASE")?,
        &std::env::var("UMMKA_CARD_FIXTURE_PASSWORD")?,
        &std::fs::read(std::env::var("UMMKA_CARD_FIXTURE_CA")?)?,
        &sessions,
        false,
    )
    .await?;
    println!("{evidence}");
    Ok(())
}

#[cfg(target_os = "android")]
#[jni::jni_mangle("muxx.ummka.HttpCheckInstrumentation")]
pub fn check_webp_frames<'local>(
    mut env: jni::EnvUnowned<'local>,
    _: jni::objects::JObject<'local>,
    directory: jni::objects::JString<'local>,
) {
    env.with_env(|env| {
        let directory = directory.try_to_string(env)?;
        let result = tauri::async_runtime::block_on(check_webp_orientations(
            Path::new(&directory),
            &CancellationToken::new(),
        ));
        if let Err(error) = result {
            env.throw_new(
                jni::jni_str!("java/lang/AssertionError"),
                jni::strings::JNIString::from(error.to_string()),
            )?;
        }
        Ok::<(), jni::errors::Error>(())
    })
    .resolve::<jni::errors::ThrowRuntimeExAndDefault>();
}

#[cfg(target_os = "android")]
#[jni::jni_mangle("muxx.ummka.HttpCheckInstrumentation")]
pub fn run_card_raster<'local>(
    mut env: jni::EnvUnowned<'local>,
    _: jni::objects::JObject<'local>,
    base: jni::objects::JString<'local>,
    password: jni::objects::JString<'local>,
    pem: jni::objects::JString<'local>,
    api: jni::sys::jint,
) -> jni::sys::jstring {
    use jni::errors::ThrowRuntimeExAndDefault;
    env.with_env(|env| {
        let base = base.try_to_string(env)?;
        let password = password.try_to_string(env)?;
        let pem = pem.try_to_string(env)?;
        let sessions = AccountSessions::for_application(String::new());
        let result = tauri::async_runtime::block_on(async {
            tokio::time::timeout(
                std::time::Duration::from_secs(55),
                signed_cards(&base, &password, pem.as_bytes(), &sessions, api == 24),
            )
            .await
        });
        let message = match result {
            Ok(Ok(summary)) => summary,
            Ok(Err(error)) => format!("ERROR {error}"),
            Err(_) => "ERROR fixture timeout".into(),
        };
        env.new_string(message).map(|text| text.into_raw())
    })
    .resolve::<ThrowRuntimeExAndDefault>()
}

#[cfg(target_os = "android")]
#[jni::jni_mangle("muxx.ummka.HttpCheckInstrumentation")]
pub fn check_attachment_queue<'local>(
    mut env: jni::EnvUnowned<'local>,
    _: jni::objects::JObject<'local>,
    directory: jni::objects::JString<'local>,
) {
    env.with_env(|env| {
        let directory = directory.try_to_string(env)?;
        if let Err(error) = tauri::async_runtime::block_on(
            crate::rest_ipc::image_pixels::android_check::check_queue(
                |bytes| private_descriptor(Path::new(&directory), bytes),
                THUMB,
                PREVIEW,
            ),
        ) {
            env.throw_new(
                jni::jni_str!("java/lang/AssertionError"),
                jni::strings::JNIString::from(error.to_string()),
            )?;
        }
        Ok::<(), jni::errors::Error>(())
    })
    .resolve::<jni::errors::ThrowRuntimeExAndDefault>();
}
