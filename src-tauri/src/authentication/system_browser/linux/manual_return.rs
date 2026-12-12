//! Match a clicked private return to issuance in the main HTTP response of this attempt.
use super::{PresentationError, finish};
use crate::authentication::browser::matches_issued_session;
use crate::installation_url::has_credentials;
use gtk::prelude::*;
use reqwest::Url;
use sha2::{Digest, Sha256};
use std::cell::Cell;
use std::rc::Rc;
use uuid::Uuid;
use webkit2gtk::{
    LoadEvent, URIRequest, URIRequestExt, URIResponse, URIResponseExt, WebResourceExt, WebView,
    WebViewExt,
};

type State = [u8; 32];

fn unique_parameter(url: &Url, name: &str) -> Option<String> {
    let mut values = url.query_pairs().filter(|(key, _)| key == name);
    let value = values.next()?.1;
    (!value.is_empty() && values.next().is_none()).then(|| value.into_owned())
}

fn state(url: &Url) -> Option<State> {
    unique_parameter(url, "state").map(|value| Sha256::digest(value.as_bytes()).into())
}

fn issued(start: &Url, complete: &Url, from: &str, status: u32, target: &str) -> Option<State> {
    let url = Url::parse(target).ok()?;
    if status != 302
        || Url::parse(from).ok().as_ref() != Some(start)
        || url.scheme() != "https"
        || has_credentials(&url)
        || unique_parameter(&url, "redirect_uri").as_deref() != Some(complete.as_str())
    {
        return None;
    }
    state(&url)
}

fn completion(complete: &Url, expected: Option<State>, status: u32, address: &str) -> bool {
    status == 200
        && expected.is_some()
        && Url::parse(address).is_ok_and(|url| {
            !has_credentials(&url)
                && url.origin() == complete.origin()
                && url.path() == complete.path()
                && url.fragment().is_none()
                && unique_parameter(&url, "code").is_some()
                && !url.query_pairs().any(|(name, _)| name == "error")
                && state(&url) == expected
        })
}

pub(super) struct ManualReturn {
    issued: Cell<Option<State>>,
    complete: Url,
    base: String,
}

impl ManualReturn {
    pub(super) fn observe(
        web: &WebView,
        id: Uuid,
        start: Url,
        complete: Url,
        notice: gtk::Label,
    ) -> Rc<Self> {
        let base = start.join("../../").expect("fixed GitLab sign-in route");
        let pending = Rc::new(Self {
            issued: Cell::new(None),
            complete: complete.clone(),
            base: base.as_str().trim_end_matches('/').to_owned(),
        });
        let observer = pending.clone();
        let initial = Cell::new(true);
        let destination = complete.clone();
        web.connect_resource_load_started(move |_, resource, request| {
            if !initial.replace(false) || request.uri().as_deref() != Some(start.as_str()) {
                return;
            }
            let start = start.clone();
            let complete = destination.clone();
            let pending = observer.clone();
            // The first sent-request has no redirect response. The typed binding
            // declares that nullable WebKit argument as a mandatory reference.
            resource.connect_local("sent-request", false, move |values| {
                let request = values[1].get::<URIRequest>().ok()?;
                let redirect = values[2].get::<Option<URIResponse>>().ok()??;
                if pending.issued.get().is_none()
                    && let Some(value) = issued(
                        &start,
                        &complete,
                        &redirect.uri()?,
                        redirect.status_code(),
                        &request.uri()?,
                    )
                {
                    pending.issued.set(Some(value));
                }
                None
            });
        });

        let observer = pending.clone();
        let on_completion = Cell::new(false);
        web.connect_load_changed(move |web, event| {
            if event == LoadEvent::Committed {
                notice.hide();
                if on_completion.replace(false) {
                    finish(id, Err(PresentationError::Unavailable));
                    return;
                }
            } else if event != LoadEvent::Finished {
                return;
            }
            if let Some(response) = observer.main_response(web) {
                on_completion.set(true);
                if response
                    .http_headers()
                    .and_then(|headers| headers.one("Token"))
                    .is_some()
                {
                    notice.show();
                }
            }
        });
        pending
    }

    fn main_response(&self, web: &WebView) -> Option<URIResponse> {
        let response = web.main_resource()?.response()?;
        let address = response.uri()?;
        (web.uri().as_deref() == Some(address.as_str())
            && completion(
                &self.complete,
                self.issued.get(),
                response.status_code(),
                &address,
            ))
        .then_some(response)
    }

    pub(super) fn selected(&self, web: &WebView, raw: &str) -> bool {
        let Some(response) = self.main_response(web) else {
            return false;
        };
        // Mattermost DoLogin sets Token only after creating the new session. Use it
        // solely as evidence for the private return the person actually selected.
        response
            .http_headers()
            .and_then(|headers| headers.list("Token"))
            .is_some_and(|issued| matches_issued_session(&self.base, raw, issued.as_bytes()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn completion_matches_the_first_server_redirect_and_its_state() {
        let start = Url::parse("https://chat.example.test/team/oauth/gitlab/mobile_login").unwrap();
        let complete = start.join("../../signup/gitlab/complete").unwrap();
        let mut provider = Url::parse("https://gitlab.example.test/oauth/authorize").unwrap();
        provider
            .query_pairs_mut()
            .append_pair("state", "attempt")
            .append_pair("redirect_uri", complete.as_str());
        let expected = issued(&start, &complete, start.as_str(), 302, provider.as_str()).unwrap();
        let mut returned = complete.clone();
        returned
            .query_pairs_mut()
            .append_pair("code", "test")
            .append_pair("state", "attempt");
        assert!(completion(
            &complete,
            Some(expected),
            200,
            returned.as_str()
        ));
        assert!(!completion(&complete, None, 200, returned.as_str()));
        assert!(issued(&start, &complete, start.as_str(), 200, provider.as_str()).is_none());
        returned
            .query_pairs_mut()
            .append_pair("error", "access_denied");
        assert!(!completion(
            &complete,
            Some(expected),
            200,
            returned.as_str()
        ));
    }
}
