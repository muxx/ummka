//! Simulator only. The driver receives a result, never a credential or callback.
use tauri::{Manager, Runtime, Webview};
const STAGE: &str = "UMMKA_IOS_SESSION_CHECK";

// The switch test runs in its own process. PasswordForm can turn a failed
// request into a recoverable error, so remember attempts until the final check.
pub(crate) static UNEXPECTED_AUTH: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

pub(crate) type AuthFixture = std::sync::Arc<
    dyn Fn(reqwest::Request) -> Result<reqwest::Response, crate::native_http::TransportError>
        + Send
        + Sync,
>;

// Only the two public installation requests from the methods-screen test.
pub(crate) fn profile(
    request: &reqwest::Request,
) -> Result<reqwest::Response, crate::native_http::TransportError> {
    let body = match request.url().as_str() {
        "https://methods.example.test/api/v4/config/client?format=old" => {
            r#"{"Version":"12.1.0","SiteName":"Winter","EnableSignInWithEmail":"true","EnableSignUpWithGitLab":"true"}"#
        }
        "https://methods.example.test/api/v4/license/client?format=old" => {
            r#"{"IsLicensed":"false"}"#
        }
        _ => return Err(crate::native_http::TransportError::Network),
    };
    Ok(tauri::http::Response::builder()
        .header("Content-Type", "application/json")
        .body(body)
        .unwrap()
        .into())
}

pub(crate) fn report(stage: &str, passed: bool) {
    let directory = std::path::PathBuf::from(std::env::var_os("HOME").unwrap()).join("tmp");
    let target = directory.join(format!("session-{stage}"));
    let pending = target.with_extension("pending");
    std::fs::write(&pending, if passed { "passed" } else { "failed" }).unwrap();
    std::fs::rename(pending, target).unwrap();
}

pub(crate) fn storage() {
    let Ok(stage) = std::env::var(STAGE) else {
        return;
    };
    if matches!(stage.as_str(), "save" | "restore" | "cleanup") {
        std::thread::spawn(move || {
            let result =
                tauri::async_runtime::block_on(crate::credentials::ios::checks::exercise(&stage));
            report(&stage, result.is_ok());
        });
    }
}

pub(crate) fn present<R: Runtime>(view: &Webview<R>) {
    let Ok(stage) = std::env::var(STAGE) else {
        return;
    };
    if stage == "files" {
        let view = view.clone();
        tauri::async_runtime::spawn(async move {
            let check = crate::rest_ipc::ios_files::exercise(view);
            let result = tokio::time::timeout(std::time::Duration::from_secs(45), check).await;
            report("files", matches!(result, Ok(Ok(()))));
        });
        return;
    }
    if stage == "keyboard" {
        let probe = crate::rest_ipc::image_resource::probe_image(view);
        // Check multiline input in the installed WebView. External keyboard
        // shortcuts require a device with an attached keyboard.
        view.eval(
            r#"(async () => {
                // Create the keyboard fixture only after WebKit has consumed the
                // denial. No input or visibility callback can bypass this gate.
                const response = await fetch('__IMAGE_URL__');
                if (response.status !== 403 || (await response.arrayBuffer()).byteLength !== 0) return;
                // Use the installed workspace styles and viewport observer without a live account.
                document.getElementById('root').hidden = true;
                document.documentElement.setAttribute('data-channels-workspace', '');
                const frame = document.createElement('section');
                frame.className = 'channels-frame';
                frame.setAttribute('data-mobile', '');
                const box = document.createElement('div');
                box.className = 'draft-box';
                const bar = document.createElement('header');
                bar.className = 'channels-bar';
                const panes = document.createElement('div');
                panes.className = 'channels-panes';
                panes.dataset.page = 'conversation';
                const pane = document.createElement('main');
                pane.className = 'channels-conversation';
                const wrap = document.createElement('div');
                wrap.className = 'draft-wrap';
                wrap.style.marginTop = 'auto';
                const field = document.createElement('textarea');
                field.setAttribute('aria-label', 'Keyboard probe');
                field.style.height = '72px';
                // Inspect line breaks in the DOM, before accessibility formats the value.
                let phase = 'Two lines';
                const exact = () => field.value === '1\n2';
                const label = () => {
                    if (exact() && phase === 'Two lines' && document.activeElement === field && !aligned()) {
                        const v = visualViewport;
                        const rect = frame.getBoundingClientRect();
                        field.setAttribute('aria-label', [
                            'Editor outside the visible area', innerHeight, document.documentElement.clientHeight,
                            v.height, v.offsetTop, v.pageTop, v.scale, rect.top, rect.bottom, end(pane),
                            box.getBoundingClientRect().bottom, end(wrap)
                        ].join(' '));
                    } else if (exact()) field.setAttribute('aria-label', phase);
                };
                field.addEventListener('input', label);
                const button = document.createElement('button');
                button.textContent = 'Dismiss keyboard probe';
                button.style.cssText = 'width:100%;height:44px';
                button.onclick = () => {
                    field.blur();
                    // The hidden sign-in route can release its Back handler during
                    // startup. Give the fixture its own destination for the swipe.
                    document.documentElement.dataset.iosBack = 'back';
                };
                // Track the document, independent of how UIKit dismisses the keyboard.
                // A late input event must not overwrite the visibility result.
                document.addEventListener('visibilitychange', () => {
                    if (document.hidden) {
                        phase = exact() ? 'Hidden two lines' : 'Missing draft';
                    } else if (phase === 'Hidden two lines' && exact()) {
                        phase = 'Resumed two lines';
                    }
                    label();
                });
                box.append(field, button);
                wrap.append(box);
                pane.append(wrap);
                panes.append(pane);
                frame.append(bar, panes);
                const workspace = document.createElement('div');
                workspace.className = 'workspace-window';
                if (!window.__UMMKA_IPAD__) workspace.setAttribute('data-ios-phone', '');
                workspace.append(frame);
                document.body.append(workspace);

                // Check the installed stylesheet in both pane layouts before
                // XCTest focuses the editor. A failure must block the probe.
                const feed = document.createElement('section');
                const post = document.createElement('div');
                post.className = 'published-post';
                post.innerHTML = '<p>Reading <code>example</code></p>' +
                    '<button class="post-code-preview" type="button">' +
                    '<span class="post-code-preview-box"><code></code></span></button>';
                const inline = post.querySelector('p code');
                const block = post.querySelector('.post-code-preview-box code');
                block.textContent = Array(4).fill('example.path.'.repeat(16)).join('\n');
                block.style.minBlockSize = '4lh';
                feed.append(post);
                pane.prepend(feed);
                const rootStyle = document.documentElement.style;
                const originalSize = rootStyle.fontSize;
                for (const page of ['thread', 'conversation']) {
                    panes.dataset.page = page;
                    pane.className = 'channels-' + page;
                    feed.className = page === 'thread' ? 'timeline-scroll thread-feed' : 'timeline-scroll';
                    for (const size of [16, 24]) {
                        rootStyle.fontSize = size + 'px';
                        for (const node of [post, field]) {
                            const style = getComputedStyle(node);
                            if (style.fontSize !== size + 'px' || style.lineHeight !== (size * 1.5) + 'px') {
                                field.setAttribute('aria-label', [
                                    'Incorrect reading size', page, node.className || 'composer',
                                    size, style.fontSize, style.lineHeight
                                ].join(' '));
                                return;
                            }
                        }
                        // A clipped grid can hide an oversized track. Also measure
                        // the rendered four lines to catch WebKit text inflation.
                        const line = parseFloat(getComputedStyle(inline).lineHeight);
                        if (!block.clientWidth || block.clientWidth > block.parentElement.clientWidth ||
                            feed.scrollWidth > feed.clientWidth ||
                            block.scrollWidth <= block.clientWidth ||
                            getComputedStyle(block).fontSize !== getComputedStyle(inline).fontSize ||
                            Math.abs(block.offsetHeight - 4 * line) > 4) {
                            field.setAttribute('aria-label', [
                                'Incorrect code preview', page, size, block.clientWidth,
                                block.scrollWidth, block.offsetHeight, line, feed.scrollWidth, feed.clientWidth
                            ].join(' '));
                            return;
                        }
                    }
                }
                rootStyle.fontSize = originalSize;
                feed.remove();

                // Exercise the same safe-area transition as Threads -> channel.
                const route = document.createElement('div');
                route.className = 'workspace-conversation-route';
                route.innerHTML = '<div class="thread-inbox"><div class="inbox-scroll"></div></div>';
                pane.prepend(route);
                const end = el => parseFloat(getComputedStyle(el).paddingBottom);
                const listEnd = end(route.querySelector('.inbox-scroll'));
                const listFits = end(pane) === 0 && bar.getBoundingClientRect().top === 0;
                route.hidden = true;
                const resting = end(pane);
                const fullHeight = frame.getBoundingClientRect().height;
                if (!listFits || resting !== listEnd) { workspace.remove(); throw Error('Incorrect workspace insets'); }

                // Assert against WebKit's visible bottom including the input
                // accessory, which XCTest may omit from the keyboard frame.
                const aligned = () => {
                    const visible = window.visualViewport;
                    const rect = frame.getBoundingClientRect();
                    // WKWebView reports client rects relative to the visible area
                    // even when offsetTop still includes keyboard panning.
                    return end(pane) === 0 && bar.offsetHeight > 0 && visible.height < fullHeight &&
                        Math.abs(rect.top) <= 1 && Math.abs(rect.bottom - visible.height) <= 1 &&
                        Math.abs(rect.bottom - box.getBoundingClientRect().bottom - end(wrap)) <= 1;
                };
                for (const event of ['scroll', 'resize']) {
                    window.visualViewport.addEventListener(event, label);
                }
                window.addEventListener('ummka-edge-back', () => {
                    button.setAttribute('aria-label', 'Edge returned');
                }, {once: true});
                // Check the system edges independently from the workspace.
                // With the legacy lifecycle both can retain portrait insets.
                if (!window.__UMMKA_IPAD__) {
                    const safe = document.createElement('div');
                    safe.style.cssText = 'position:fixed;left:env(safe-area-inset-left);right:env(safe-area-inset-right);height:0';
                    document.body.append(safe);
                    let rotated = false;
                    const check = () => {
                        const wide = innerWidth > innerHeight;
                        if (!wide && !rotated) return;
                        const expected = safe.getBoundingClientRect();
                        const actual = workspace.getBoundingClientRect();
                        const control = button.getBoundingClientRect();
                        const edges = wide
                            ? expected.left > 0 && expected.right < innerWidth
                            : expected.left === 0 && expected.right === innerWidth;
                        const fits = edges && Math.abs(expected.left - actual.left) < 1 &&
                            Math.abs(expected.right - actual.right) < 1 &&
                            control.width > 0 && control.left >= actual.left && control.right <= actual.right;
                        if (wide && fits) rotated = true;
                        button.setAttribute('aria-label', [
                            wide ? 'Landscape' : 'Portrait', fits ? 'aligned' : 'misaligned',
                            innerWidth, expected.left, expected.right, actual.left, actual.right,
                            control.left, control.right,
                        ].join(' '));
                    };
                    const observer = new ResizeObserver(check);
                    for (const node of [safe, workspace, button]) observer.observe(node);
                    window.addEventListener('resize', check);
                }
            })()"#.replace("__IMAGE_URL__", &probe),
        )
        .unwrap();
        return;
    }
    if stage == "password-method" {
        // Read the same value as the channel header from the installed WebView.
        // The driver knows which simulator it created, independently of UIKit.
        view.eval_with_callback("[window.__UMMKA_IPAD__ === true]", |value| {
            if let Ok([pad]) = serde_json::from_str::<[bool; 1]>(&value) {
                report(if pad { "ipad" } else { "iphone" }, true);
            }
        })
        .unwrap();
        return;
    }
    if !matches!(
        stage.as_str(),
        "browser" | "password" | "password-login" | "password-switch"
    ) {
        return;
    }
    let window = view.get_webview_window("main").unwrap();
    tauri::async_runtime::spawn(async move {
        let passed = if stage != "browser" {
            crate::password_page::check_ios(window, &stage)
                .await
                .is_ok()
        } else {
            crate::authentication::system_browser::check_ios(window)
                .await
                .is_ok()
        };
        report(&stage, passed);
        // XCTest can now stop this process. The driver checks the receipt separately.
        unsafe { notify_post(c"app.ummka.check.finished".as_ptr()) };
    });
}

use crate::system_presentation::PresentationError;
use std::ffi::{CStr, c_char};

// Darwin notify.h. The system alert covers the app, so XCTest cannot tap
// anything in the app to acknowledge that it has observed the prompt.
unsafe extern "C" {
    fn notify_post(name: *const c_char) -> u32;
    fn notify_register_check(name: *const c_char, token: *mut i32) -> u32;
    fn notify_check(token: i32, changed: *mut i32) -> u32;
    fn notify_cancel(token: i32) -> u32;
}

pub(crate) struct BrowserSignal(i32);

impl BrowserSignal {
    pub(crate) fn new(name: &CStr) -> Result<Self, PresentationError> {
        let mut token = 0;
        if unsafe { notify_register_check(name.as_ptr(), &mut token) } != 0 {
            return Err(PresentationError::Unavailable);
        }
        let signal = Self(token);
        signal.changed()?; // The initial read always reports a change.
        Ok(signal)
    }

    fn changed(&self) -> Result<bool, PresentationError> {
        let mut value = 0;
        if unsafe { notify_check(self.0, &mut value) } != 0 {
            return Err(PresentationError::Unavailable);
        }
        Ok(value != 0)
    }

    pub(crate) async fn wait(self) -> Result<(), PresentationError> {
        // XCTest can spend 60 s finding the login field alone, then must
        // reach the second factor before posting the switch signal. Keep
        // this simulator watchdog outside the individual UI deadlines.
        for _ in 0..1_800 {
            if self.changed()? {
                return Ok(());
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        Err(PresentationError::Unavailable)
    }
}

impl Drop for BrowserSignal {
    fn drop(&mut self) {
        unsafe {
            notify_cancel(self.0);
        }
    }
}
