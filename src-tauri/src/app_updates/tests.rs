use std::{
    fs,
    io::{BufRead, BufReader, Write},
    net::TcpListener,
    thread,
};
use tauri_plugin_updater::UpdaterExt;

const ARCHIVE: &[u8] = include_bytes!("fixture/update.tar.gz");
const SIGNATURE: &str = include_str!("fixture/update.tar.gz.sig");
const PUBLIC_KEY: &str = include_str!("fixture/public.key");

#[tokio::test]
async fn verifies_the_signed_version_and_archive_before_replacing_the_bundle() {
    let dir = tempfile::tempdir().unwrap();
    let bundle = dir.path().join("Ummka.app");
    let resources = bundle.join("Contents/Resources");
    fs::create_dir_all(&resources).unwrap();
    let marker = resources.join("version");
    fs::write(&marker, "old release").unwrap();

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let endpoint = format!("{base}/latest.json");
    let server = thread::spawn(move || {
        for (version, damaged) in [("9.0.1", false), ("9.0.0", true), ("9.0.0", false)] {
            let manifest = serde_json::json!({
                "version": version,
                "platforms":{"darwin-aarch64":{"url":format!("{base}/update.tar.gz"),"signature":SIGNATURE.trim()}}
            }).to_string();
            for (path, bytes) in [
                ("/latest.json", manifest.as_bytes()),
                (
                    "/update.tar.gz",
                    if damaged { &ARCHIVE[1..] } else { ARCHIVE },
                ),
            ] {
                let (mut client, _) = listener.accept().unwrap();
                let mut reader = BufReader::new(&client);
                let mut request = String::new();
                reader.read_line(&mut request).unwrap();
                assert!(request.starts_with(&format!("GET {path} ")));
                loop {
                    let mut line = String::new();
                    if reader.read_line(&mut line).unwrap() == 0 || line == "\r\n" {
                        break;
                    }
                }
                write!(
                    client,
                    "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: {}\r\n\r\n",
                    bytes.len()
                )
                .unwrap();
                client.write_all(bytes).unwrap();
            }
        }
    });
    let mut context = tauri::test::mock_context(tauri::test::noop_assets());
    context.config_mut().plugins.0.insert("updater".into(), serde_json::json!({
        "pubkey":PUBLIC_KEY.trim(), "requireSignedVersion":true, "dangerousInsecureTransportProtocol":true, "endpoints":[endpoint]
    }));
    let app = tauri::test::mock_builder()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .build(context)
        .unwrap();
    let updater = app
        .updater_builder()
        .no_proxy()
        .target("darwin-aarch64")
        .timeout(std::time::Duration::from_secs(5))
        .executable_path(bundle.join("Contents/MacOS/ummka"))
        .build()
        .unwrap();
    for succeeds in [false, false, true] {
        let offer = updater.check().await.unwrap().unwrap();
        let result = offer.download_and_install(|_, _| {}, || {}).await;
        assert_eq!(result.is_ok(), succeeds, "{result:?}");
        assert_eq!(
            fs::read_to_string(&marker).unwrap(),
            if succeeds {
                "new release"
            } else {
                "old release"
            }
        );
    }
    server.join().unwrap();
}
