//! A fresh website session for the selected installation's GitLab flow.
//! The private return address stays inside this window, including on cancellation.
use super::{PRESENTATION, PresentationError, Returned, SystemSignInError};
use crate::authentication::browser::CALLBACK;
use crate::entry_language::Language;
use crate::installation_url::has_credentials;
use gtk::prelude::*;
use reqwest::Url;
use std::cell::RefCell;
use tauri::{AppHandle, Runtime, WebviewWindow};
use tokio::sync::oneshot;
use uuid::Uuid;
use webkit2gtk::{
    LoadEvent, NavigationPolicyDecision, NavigationPolicyDecisionExt, PolicyDecisionExt,
    PolicyDecisionType, URIRequestExt, URIResponseExt, WebContext, WebResourceExt, WebView,
    WebViewExt,
};

thread_local! {
    static WINDOW: RefCell<Option<(Uuid, gtk::Window)>> = const { RefCell::new(None) };
}

pub(super) async fn while_checking(
    mut receive: oneshot::Receiver<Returned>,
    check: impl Future<Output = Result<(), SystemSignInError>>,
) -> Result<oneshot::Receiver<Returned>, SystemSignInError> {
    tokio::select! {
        biased;
        closed = &mut receive => Err(SystemSignInError::Browser(match closed {
            Ok(Err(reason)) => reason,
            _ => PresentationError::Unavailable,
        })),
        checked = check => checked.map(|()| receive),
    }
}

pub(super) async fn open<R: Runtime>(
    window: &WebviewWindow<R>,
    id: Uuid,
    url: Url,
    language: Language,
) -> Result<(), PresentationError> {
    let owner = window.clone();
    let (send, receive) = tokio::sync::oneshot::channel();
    window
        .run_on_main_thread(move || {
            let result = owner
                .gtk_window()
                .map_err(|_| PresentationError::Unavailable)
                .and_then(|parent| present(&parent, id, url, language));
            let _ = send.send(result);
        })
        .map_err(|_| PresentationError::Unavailable)?;
    receive.await.map_err(|_| PresentationError::Unavailable)?
}

fn close(id: Uuid) {
    let window = WINDOW.with(|slot| {
        slot.borrow()
            .as_ref()
            .filter(|(current, _)| *current == id)
            .map(|(_, window)| window.clone())
    });
    if let Some(window) = window {
        window.close();
    }
}

pub(super) fn dismiss<R: Runtime>(app: &AppHandle<R>, id: Uuid) {
    let _ = app.run_on_main_thread(move || close(id));
}

fn finish(id: Uuid, result: super::Returned) {
    PRESENTATION.deliver(id, result);
    gtk::glib::idle_add_local_once(move || close(id));
}

fn issuing_page(expected: &Url, status: u32, address: &str) -> bool {
    status == 200
        && Url::parse(address).is_ok_and(|url| {
            !has_credentials(&url)
                && url.origin() == expected.origin()
                && url.path() == expected.path()
        })
}

fn present(
    parent: &gtk::ApplicationWindow,
    id: Uuid,
    url: Url,
    language: Language,
) -> Result<(), PresentationError> {
    if PRESENTATION.waiting() != Some(id) {
        return Err(PresentationError::Cancelled);
    }
    let complete = url
        .join("../../signup/gitlab/complete")
        .map_err(|_| PresentationError::Unavailable)?;
    let window = gtk::Window::builder()
        .title("GitLab")
        .transient_for(parent)
        .modal(true)
        .destroy_with_parent(true)
        .default_width(parent.allocated_width().min(720))
        .default_height(parent.allocated_height().min(680))
        .build();
    let context = WebContext::new_ephemeral();
    let web = WebView::with_context(&context);
    if let Some(settings) = WebViewExt::settings(&web) {
        webkit2gtk::SettingsExt::set_enable_fullscreen(&settings, false);
    }
    let origin = gtk::Label::new(Some(&url.origin().ascii_serialization()));
    origin.set_ellipsize(gtk::pango::EllipsizeMode::Middle);
    let cancel = gtk::Button::with_label(language.text("Cancel", "Отмена"));
    cancel.connect_clicked(move |_| finish(id, Err(PresentationError::Cancelled)));
    window.connect_key_press_event(move |_, key| {
        if key.keyval() == gtk::gdk::keys::constants::Escape {
            finish(id, Err(PresentationError::Cancelled));
            gtk::glib::Propagation::Stop
        } else {
            gtk::glib::Propagation::Proceed
        }
    });
    window.connect_delete_event(move |_, _| {
        PRESENTATION.deliver(id, Err(PresentationError::Cancelled));
        gtk::glib::Propagation::Proceed
    });
    let bar = gtk::Box::new(gtk::Orientation::Horizontal, 8);
    bar.set_border_width(6);
    bar.pack_start(&cancel, false, false, 0);
    bar.pack_start(&origin, true, true, 0);
    let body = gtk::Box::new(gtk::Orientation::Vertical, 0);
    body.pack_start(&bar, false, false, 0);
    body.pack_start(&web, true, true, 0);
    window.add(&body);

    web.connect_load_changed(move |web, event| {
        if event == LoadEvent::Committed {
            let site = web
                .uri()
                .and_then(|uri| Url::parse(&uri).ok())
                .filter(|url| url.scheme() == "https")
                .map(|url| url.origin().ascii_serialization());
            origin.set_text(site.as_deref().unwrap_or(""));
            origin.set_tooltip_text(site.as_deref());
        }
    });
    web.connect_decide_policy(move |web, decision, kind| {
        if kind == PolicyDecisionType::NewWindowAction {
            decision.ignore();
            return true;
        }
        if kind != PolicyDecisionType::NavigationAction {
            return false;
        }
        let uri = decision
            .downcast_ref::<NavigationPolicyDecision>()
            .and_then(|action| action.navigation_action())
            .and_then(|action| action.request())
            .and_then(|request| request.uri());
        if let Some(raw) = uri {
            if raw
                .split_once('?')
                .is_some_and(|(address, _)| address == CALLBACK)
            {
                decision.ignore();
                let issued = web
                    .main_resource()
                    .and_then(|resource| resource.response())
                    .is_some_and(|response| {
                        response.uri().is_some_and(|uri| {
                            issuing_page(&complete, response.status_code(), &uri)
                        })
                    });
                finish(
                    id,
                    if issued {
                        Ok(raw.to_string())
                    } else {
                        Err(PresentationError::Unavailable)
                    },
                );
                return true;
            }
            if let Ok(url) = Url::parse(&raw) {
                if url.scheme() == "https" && !has_credentials(&url) {
                    return false;
                }
                if url.scheme() == "http" {
                    decision.ignore();
                    finish(id, Err(PresentationError::InsecureConnection));
                    return true;
                }
            }
        }
        decision.ignore();
        true
    });
    web.connect_load_failed(move |_, _, _, err| {
        if !err.matches(webkit2gtk::NetworkError::Cancelled)
            && !err.matches(webkit2gtk::PolicyError::FrameLoadInterruptedByPolicyChange)
        {
            finish(id, Err(PresentationError::Unavailable));
        }
        true
    });
    web.connect_load_failed_with_tls_errors(move |_, _, _, _| {
        finish(id, Err(PresentationError::InsecureConnection));
        true
    });
    web.connect_web_process_terminated(move |_, _| finish(id, Err(PresentationError::Unavailable)));
    web.connect_close(move |_| finish(id, Err(PresentationError::Cancelled)));
    window.connect_destroy(move |_| {
        WINDOW.with(|slot| {
            slot.borrow_mut().take_if(|(current, _)| *current == id);
        });
        PRESENTATION.deliver(id, Err(PresentationError::Cancelled));
    });
    WINDOW.with(|slot| slot.replace(Some((id, window.clone()))));
    window.show_all();
    web.load_uri(url.as_str());
    window.present();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn cancellation_drops_a_held_config_request_and_allows_an_immediate_retry() {
        let broker = crate::system_presentation::Presentations::new();
        let (id, receive) = broker.reserve().unwrap();
        let (started, ready) = oneshot::channel();
        let (server, held) = oneshot::channel();
        let task = tokio::spawn(while_checking(receive, async {
            started.send(()).unwrap();
            held.await.unwrap()
        }));
        ready.await.unwrap();
        assert!(broker.deliver(id, Err(PresentationError::Cancelled)));
        assert!(matches!(
            task.await.unwrap(),
            Err(SystemSignInError::Browser(PresentationError::Cancelled))
        ));
        assert!(server.send(Ok(())).is_err());
        broker.release(id);
        assert!(broker.reserve().is_ok());
    }

    #[test]
    fn only_a_successful_response_from_the_installations_completion_page_can_return() {
        let start = Url::parse("https://chat.example.test/team/oauth/gitlab/mobile_login").unwrap();
        let page = start.join("../../signup/gitlab/complete").unwrap();
        assert!(issuing_page(
            &page,
            200,
            "https://chat.example.test/team/signup/gitlab/complete?state=example"
        ));
        assert!(!issuing_page(&page, 400, page.as_str()));
        assert!(!issuing_page(
            &page,
            200,
            "https://gitlab.example.test/team/signup/gitlab/complete"
        ));
        assert!(!issuing_page(
            &page,
            200,
            "https://chat.example.test/signup/gitlab/complete"
        ));
    }
}
