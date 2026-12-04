//! Fresh remote image responses for one account connection. The caller still
//! confirms the signed post and its local visibility before and after each read.
use http_cache_semantics::{CacheOptions, CachePolicy};
use reqwest::{Request, Response, StatusCode, Url, header};
use std::{
    collections::VecDeque,
    sync::{Arc, Mutex},
    time::SystemTime,
};

const MAX_BYTES: usize = 32 * 1024 * 1024;
const MAX_ENTRIES: usize = 64;

struct Entry {
    url: Url,
    policy: CachePolicy,
    body: Arc<Vec<u8>>,
}

#[derive(Default)]
pub(in crate::rest) struct CardImageCache(Mutex<VecDeque<Entry>>);

impl CardImageCache {
    pub(super) fn policy(request: &Request, response: &Response) -> Option<CachePolicy> {
        // Authorization stays in the transport. Don't model variants of request
        // headers that weren't available when constructing this cache request.
        if response.status() != StatusCode::OK
            || response.headers().contains_key(header::SET_COOKIE)
            || response.headers().get_all(header::VARY).iter().any(|vary| {
                vary.to_str().map_or(true, |v| {
                    v.split(',').any(|h| {
                        !["accept-encoding", "origin"]
                            .iter()
                            .any(|fixed| h.trim().eq_ignore_ascii_case(fixed))
                    })
                })
            })
        {
            return None;
        }
        let now = SystemTime::now();
        let policy = CachePolicy::new_options(
            request,
            response,
            now,
            CacheOptions {
                shared: false,
                cache_heuristic: 0.0,
                ..CacheOptions::default()
            },
        );
        (policy.is_storable() && !policy.time_to_live(now).is_zero()).then_some(policy)
    }

    pub(super) fn get(&self, request: &Request) -> Option<Arc<Vec<u8>>> {
        let mut entries = self.0.lock().unwrap();
        let index = entries
            .iter()
            .position(|entry| &entry.url == request.url())?;
        let entry = entries.remove(index)?;
        if !entry
            .policy
            .before_request(request, SystemTime::now())
            .satisfies_without_revalidation()
        {
            return None;
        }
        let body = entry.body.clone();
        entries.push_back(entry);
        Some(body)
    }

    pub(in crate::rest) fn insert(&self, url: &Url, policy: CachePolicy, bytes: Arc<Vec<u8>>) {
        if bytes.len() > MAX_BYTES {
            return;
        }
        let mut entries = self.0.lock().unwrap();
        entries.retain(|entry| &entry.url != url);
        let mut size = entries.iter().map(|entry| entry.body.len()).sum::<usize>() + bytes.len();
        while entries.len() >= MAX_ENTRIES || size > MAX_BYTES {
            let Some(removed) = entries.pop_front() else {
                break;
            };
            size -= removed.body.len();
        }
        entries.push_back(Entry {
            url: url.clone(),
            policy,
            body: bytes,
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use reqwest::Method;

    fn response(control: &str, age: &str, vary: &str) -> Response {
        tauri::http::Response::builder()
            .header(header::CACHE_CONTROL, control)
            .header(header::AGE, age)
            .header(header::VARY, vary)
            .body(Vec::new())
            .unwrap()
            .into()
    }

    #[test]
    fn only_a_fresh_matching_response_can_replace_the_network_read() {
        let request = Request::new(
            Method::GET,
            Url::parse("https://chat.example/api/v4/image?url=a").unwrap(),
        );
        for (control, age, vary) in [
            ("no-store, max-age=100", "0", "origin"),
            ("no-cache, max-age=100", "0", "origin"),
            ("max-age=20", "25", "origin"),
            ("max-age=20", "0", "authorization"),
            ("max-age=20", "0", "*"),
        ] {
            assert!(CardImageCache::policy(&request, &response(control, age, vary)).is_none());
        }
        let cache = CardImageCache::default();
        let policy = CardImageCache::policy(
            &request,
            &response("private, max-age=600", "20", "Accept-Encoding"),
        )
        .unwrap();
        cache.insert(request.url(), policy, Arc::new(b"photo".to_vec()));
        assert_eq!(
            cache.get(&request).as_deref().map(Vec::as_slice),
            Some(b"photo".as_slice())
        );
        let other = Request::new(
            Method::GET,
            Url::parse("https://chat.example/api/v4/image?url=b").unwrap(),
        );
        assert!(cache.get(&other).is_none());
        assert!(CardImageCache::default().get(&request).is_none());
    }
}
