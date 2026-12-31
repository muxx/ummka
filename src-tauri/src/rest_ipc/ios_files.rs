//! Simulator-only signed document exercise in a disposable application sandbox.
use crate::{native_http::TransportError, sessions::AccountSessions};
use std::sync::atomic::{AtomicU8, Ordering};
use tauri::{Manager, Runtime, Webview};

const BASE: &str = "https://files.example.test";
const FILE: &str = "ffffffffffffffffffffffffff";
const POST: &str = "pppppppppppppppppppppppppp";
static REQUESTS: AtomicU8 = AtomicU8::new(0);

pub(crate) fn response(request: &reqwest::Request) -> Result<reqwest::Response, TransportError> {
    // The WebView restores the previous sign-in test's installation on launch.
    // Reject its public profile refresh without consuming a signed file step.
    if request.url().host_str() == Some("methods.example.test")
        && !request.headers().contains_key("authorization")
    {
        return Err(TransportError::Network);
    }
    let step = REQUESTS.fetch_add(1, Ordering::SeqCst);
    let unexpected = || {
        REQUESTS.store(100, Ordering::SeqCst);
        TransportError::OperationDenied
    };
    if request.method() != reqwest::Method::GET
        || request
            .headers()
            .get("authorization")
            .and_then(|v| v.to_str().ok())
            != Some("Bearer ios-files")
    {
        return Err(unexpected());
    }
    let url = request.url().as_str();
    let config = "https://files.example.test/api/v4/config/client?format=old";
    let body = match step {
        0 if url == config => r#"{"EnableMobileFileDownload":"false"}"#,
        1 if url == config => r#"{"EnableMobileFileDownload":"true"}"#,
        2 if url == format!("{BASE}/api/v4/files/{FILE}") => "signed text",
        _ => return Err(unexpected()),
    };
    Ok(tauri::http::Response::builder()
        .header("Content-Length", body.len())
        .body(body)
        .unwrap()
        .into())
}

pub(crate) async fn exercise<R: Runtime>(view: Webview<R>) -> Result<(), ()> {
    let accounts = view.state::<AccountSessions>();
    let user = "u".repeat(26);
    accounts
        .activate(BASE, &user, "ios-files")
        .await
        .map_err(|_| ())?;
    let rid = super::open_rest_connection(view.clone(), BASE.to_owned(), Some(user.clone()))
        .await
        .map_err(|_| ())?;
    super::session(&view, rid)
        .map_err(|_| ())?
        .with_history(&accounts, move |history| {
            let channel = "c".repeat(26);
            let post = serde_json::from_value(serde_json::json!({
                "kind":"save","id":POST,"rootId":null,"channelId":channel,"userId":user,
                "createAt":100,"updateAt":101,"editAt":0,"type":"","message":"",
                "hashtags":"","isPinned":false,
                "attachments":{"fileIds":[FILE],"files":[{"id":FILE,"name":"published.txt"}]}
            }))
            .unwrap();
            let load = history.begin_channel_load(&channel)?;
            history.apply_channel_events(load, vec![post], vec![], &[])?;
            Ok(())
        })
        .await
        .map_err(|_| ())?;

    // Each open gets a new operation, including the final offline read.
    view.eval(
        r#"(async () => {
        const invoke = window.__TAURI_INTERNALS__.invoke;
        const rid = __RID__;
        async function read(online) {
            const operation = await invoke('prepare_message_media', {rid});
            try {
                return await invoke('read_message_document', {
                    rid, operation, postId:'__POST__', fileId:'__FILE__', online
                });
            } finally {
                await invoke('close_message_media', {rid, operation});
            }
        }
        try {
            await read(true);
            return false;
        } catch (error) {
            if (error !== 'unavailable') return false;
        }
        return await read(true) === 'signed text' && await read(false) === 'signed text';
    })().then(ok => { window.__filesResult = ok; }, () => { window.__filesResult = false; })"#
            .replace("__RID__", &rid.to_string())
            .replace("__POST__", POST)
            .replace("__FILE__", FILE),
    )
    .map_err(|_| ())?;
    loop {
        let (send, mut receive) = tokio::sync::mpsc::unbounded_channel();
        view.eval_with_callback("[window.__filesResult ?? null]", move |value| {
            let _ = send.send(serde_json::from_str::<[Option<bool>; 1]>(&value));
        })
        .map_err(|_| ())?;
        let [result] = receive.recv().await.ok_or(())?.map_err(|_| ())?;
        if let Some(ok) = result {
            return (ok && REQUESTS.load(Ordering::SeqCst) == 3)
                .then_some(())
                .ok_or(());
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
}
