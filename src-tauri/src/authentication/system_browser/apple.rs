use super::{PRESENTATION, PresentationError};
use crate::authentication::browser::CALLBACK;
use block2::RcBlock;
use objc2::{
    AnyThread, DefinedClass, MainThreadOnly, define_class, msg_send, rc::Retained,
    runtime::ProtocolObject,
};
#[cfg(target_os = "macos")]
use objc2_app_kit::NSWindow as AnchorWindow;
use objc2_authentication_services::{
    ASWebAuthenticationPresentationContextProviding, ASWebAuthenticationSession,
    ASWebAuthenticationSessionErrorCode, ASWebAuthenticationSessionErrorDomain,
};
use objc2_foundation::{MainThreadMarker, NSError, NSObject, NSObjectProtocol, NSString, NSURL};
#[cfg(target_os = "ios")]
use objc2_ui_kit::{UIView, UIWindow as AnchorWindow};
use std::cell::RefCell;
use tauri::{AppHandle, Manager, Runtime, WebviewWindow};
use tokio::sync::oneshot;
use uuid::Uuid;

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = Retained<AnchorWindow>]
    struct UmmkaBrowserAnchor;
    unsafe impl NSObjectProtocol for UmmkaBrowserAnchor {}
    unsafe impl ASWebAuthenticationPresentationContextProviding for UmmkaBrowserAnchor {
        #[unsafe(method_id(presentationAnchorForWebAuthenticationSession:))]
        fn presentation_anchor(&self, _session: &ASWebAuthenticationSession) -> Retained<AnchorWindow> {
            self.ivars().clone()
        }
    }
);

struct Presented {
    id: Uuid,
    session: Retained<ASWebAuthenticationSession>,
    // AuthenticationServices holds its presentation provider weakly.
    _anchor: Retained<UmmkaBrowserAnchor>,
}

thread_local! {
    static DISPLAYED: RefCell<Option<Presented>> = const { RefCell::new(None) };
}

fn remove(id: Uuid) -> Option<Presented> {
    DISPLAYED.with(|slot| slot.borrow_mut().take_if(|displayed| displayed.id == id))
}

pub(super) fn dismiss<R: Runtime>(app: &AppHandle<R>, id: Uuid) {
    let _ = app.run_on_main_thread(move || {
        if let Some(displayed) = remove(id) {
            // This retained session was created on the main thread for this exact request.
            unsafe { displayed.session.cancel() };
        }
    });
}

pub(super) async fn open<R: Runtime>(
    window: &WebviewWindow<R>,
    id: Uuid,
    url: reqwest::Url,
) -> Result<(), PresentationError> {
    let (send, started) = oneshot::channel();
    let owner = window.clone();
    #[cfg(target_os = "macos")]
    window
        .run_on_main_thread(move || {
            let _ =
                send.send(mac_anchor(&owner).and_then(|anchor| start(&owner, id, &url, anchor)));
        })
        .map_err(|_| PresentationError::Unavailable)?;
    #[cfg(target_os = "ios")]
    window
        .with_webview(move |webview| {
            let _ = send.send((|| {
                let _marker = MainThreadMarker::new().ok_or(PresentationError::Unavailable)?;
                // Tauri lends this WKWebView for the duration of with_webview.
                let view = unsafe { webview.inner().cast::<UIView>().as_ref() }
                    .ok_or(PresentationError::Unavailable)?;
                #[cfg(all(target_os = "ios", target_env = "sim", feature = "ios-session-check"))]
                check_windows(view, _marker)?;
                let anchor = ios_anchor(view)?;
                start(
                    &owner,
                    id,
                    &url,
                    anchor,
                    #[cfg(all(
                        target_os = "ios",
                        target_env = "sim",
                        feature = "ios-session-check"
                    ))]
                    view.window().ok_or(PresentationError::Unavailable)?,
                )
            })());
        })
        .map_err(|_| PresentationError::Unavailable)?;
    started.await.map_err(|_| PresentationError::Unavailable)?
}

#[cfg(target_os = "ios")]
fn ios_anchor(view: &UIView) -> Result<Retained<AnchorWindow>, PresentationError> {
    view.window().ok_or(PresentationError::Unavailable)
}

#[cfg(all(target_os = "ios", target_env = "sim", feature = "ios-session-check"))]
fn check_windows(view: &UIView, marker: MainThreadMarker) -> Result<(), PresentationError> {
    // A second view in an invisible non-key window must choose that window
    // even while the initiating WKWebView remains in the foreground scene.
    let other = AnchorWindow::new(marker);
    let second = UIView::new(marker);
    other.addSubview(&second);
    if other.isKeyWindow()
        || Retained::as_ptr(&ios_anchor(&second)?) != Retained::as_ptr(&other)
        || Retained::as_ptr(&ios_anchor(view)?) == Retained::as_ptr(&other)
    {
        return Err(PresentationError::Unavailable);
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn mac_anchor<R: Runtime>(
    window: &WebviewWindow<R>,
) -> Result<Retained<AnchorWindow>, PresentationError> {
    MainThreadMarker::new().ok_or(PresentationError::Unavailable)?;
    let raw = window
        .ns_window()
        .map_err(|_| PresentationError::Unavailable)?;
    // Tauri returns the live NSWindow for this WebviewWindow. Keep it for the system dialog.
    let retained = unsafe { Retained::retain(raw.cast::<AnchorWindow>()) }
        .ok_or(PresentationError::Unavailable)?;
    Ok(retained)
}

fn start<R: Runtime>(
    window: &WebviewWindow<R>,
    id: Uuid,
    url: &reqwest::Url,
    anchor: Retained<AnchorWindow>,
    #[cfg(all(target_os = "ios", target_env = "sim", feature = "ios-session-check"))]
    expected: Retained<AnchorWindow>,
) -> Result<(), PresentationError> {
    if PRESENTATION.waiting() != Some(id) {
        return Err(PresentationError::Cancelled);
    }
    if DISPLAYED.with(|slot| slot.borrow().is_some()) {
        return Err(PresentationError::Busy);
    }
    let prepared = prepare(window, id, url, anchor)?;
    #[cfg(all(target_os = "ios", target_env = "sim", feature = "ios-session-check"))]
    {
        let marker = MainThreadMarker::new().ok_or(PresentationError::Unavailable)?;
        let provider = unsafe { prepared.session.presentationContextProvider(marker) }
            .ok_or(PresentationError::Unavailable)?;
        // objc2 only generates the protocol method on macOS. This is the
        // UIKit selector implemented by UmmkaBrowserAnchor above.
        let actual: Retained<AnchorWindow> = unsafe {
            msg_send![&*provider, presentationAnchorForWebAuthenticationSession: &*prepared.session]
        };
        if Retained::as_ptr(&actual) != Retained::as_ptr(&expected) {
            return Err(PresentationError::Unavailable);
        }
    }
    let session = prepared.session.clone();
    DISPLAYED.with(|slot| slot.replace(Some(prepared)));
    if unsafe { session.start() } {
        Ok(())
    } else {
        remove(id);
        Err(PresentationError::Unavailable)
    }
}

fn prepare<R: Runtime>(
    window: &WebviewWindow<R>,
    id: Uuid,
    url: &reqwest::Url,
    retained: Retained<AnchorWindow>,
) -> Result<Presented, PresentationError> {
    let marker = MainThreadMarker::new().ok_or(PresentationError::Unavailable)?;
    let allocated = marker.alloc::<UmmkaBrowserAnchor>().set_ivars(retained);
    let anchor: Retained<UmmkaBrowserAnchor> = unsafe { msg_send![super(allocated), init] };
    let destination = NSURL::URLWithString(&NSString::from_str(url.as_str()))
        .ok_or(PresentationError::Unavailable)?;
    let scheme = NSString::from_str(
        CALLBACK
            .split_once(':')
            .expect("fixed absolute callback URL")
            .0,
    );
    let app = window.app_handle().clone();
    let completion = RcBlock::new(move |url: *mut NSURL, error: *mut NSError| {
        // Apple owns these optional objects until the completion block returns.
        let (url, error) = unsafe { (url.as_ref(), error.as_ref()) };
        let result = if let Some(error) = error {
            if &*error.domain() == unsafe { ASWebAuthenticationSessionErrorDomain }
                && error.code() == ASWebAuthenticationSessionErrorCode::CanceledLogin.0
            {
                Err(PresentationError::Cancelled)
            } else {
                Err(PresentationError::Unavailable)
            }
        } else {
            url.and_then(|url| url.absoluteString())
                .map(|url| url.to_string())
                .ok_or(PresentationError::Unavailable)
        };
        // Release the main-thread-only objects before a new presentation can be accepted.
        if app
            .run_on_main_thread(move || {
                remove(id);
                PRESENTATION.deliver(id, result);
            })
            .is_err()
        {
            PRESENTATION.deliver(id, Err(PresentationError::Unavailable));
        }
    });
    #[cfg(all(target_os = "ios", target_env = "sim", feature = "ios-session-check"))]
    FIRST.with(|slot| {
        if slot.borrow().is_none() {
            slot.replace(Some(completion.clone()));
        }
    });
    // This initializer is available on macOS 10.15, including releases predating the newer callback object.
    #[cfg(target_os = "macos")]
    #[allow(deprecated)]
    let session = unsafe {
        ASWebAuthenticationSession::initWithURL_callbackURLScheme_completionHandler(
            ASWebAuthenticationSession::alloc(),
            &destination,
            Some(&scheme),
            RcBlock::as_ptr(&completion),
        )
    };
    #[cfg(target_os = "ios")]
    let session = unsafe {
        // iOS 18 supports the callback object. The shared parser validates the
        // complete callback and server before the native session can be saved.
        let callback = objc2_authentication_services::ASWebAuthenticationSessionCallback::callbackWithCustomScheme(&scheme);
        ASWebAuthenticationSession::initWithURL_callback_completionHandler(
            ASWebAuthenticationSession::alloc(),
            &destination,
            &callback,
            RcBlock::as_ptr(&completion),
        )
    };
    // The retained anchor implements the required protocol on the main thread.
    unsafe { session.setPresentationContextProvider(Some(ProtocolObject::from_ref(&*anchor))) };
    Ok(Presented {
        id,
        session,
        _anchor: anchor,
    })
}

#[cfg(all(target_os = "macos", feature = "webview-check"))]
pub(super) fn check_anchor<R: Runtime>(
    window: &WebviewWindow<R>,
    url: &reqwest::Url,
) -> Result<(), PresentationError> {
    let marker = MainThreadMarker::new().ok_or(PresentationError::Unavailable)?;
    let presented = prepare(window, Uuid::new_v4(), url, mac_anchor(window)?)?;
    // Read back the actual protocol provider from AuthenticationServices and ask it for its UI window.
    let provider = unsafe { presented.session.presentationContextProvider(marker) }
        .ok_or(PresentationError::Unavailable)?;
    let anchor =
        unsafe { provider.presentationAnchorForWebAuthenticationSession(&presented.session) };
    let actual = window
        .ns_window()
        .map_err(|_| PresentationError::Unavailable)?;
    if Retained::as_ptr(&anchor).cast_mut().cast() != actual {
        return Err(PresentationError::Unavailable);
    }
    Ok(())
}

#[cfg(all(target_os = "ios", target_env = "sim", feature = "ios-session-check"))]
type Callback = RcBlock<dyn Fn(*mut NSURL, *mut NSError)>;

#[cfg(all(target_os = "ios", target_env = "sim", feature = "ios-session-check"))]
thread_local! {
    static FIRST: RefCell<Option<Callback>> = const { RefCell::new(None) };
}

#[cfg(all(target_os = "ios", target_env = "sim", feature = "ios-session-check"))]
pub(super) async fn replay_first<R: Runtime>(
    window: &WebviewWindow<R>,
    next: Uuid,
) -> Result<(), PresentationError> {
    let (send, receive) = oneshot::channel();
    window
        .run_on_main_thread(move || {
            // Invoke the exact completion block retained from the first session.
            let Some(callback) = FIRST.take() else { return };
            callback.call((std::ptr::null_mut(), std::ptr::null_mut()));
            let _ = send
                .send(DISPLAYED.with(|slot| slot.borrow().as_ref().is_some_and(|s| s.id == next)));
        })
        .map_err(|_| PresentationError::Unavailable)?;
    match receive.await {
        Ok(true) if PRESENTATION.waiting() == Some(next) => Ok(()),
        _ => Err(PresentationError::Unavailable),
    }
}
