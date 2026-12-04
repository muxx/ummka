//! Fresh remote image responses for one account connection. The caller still
//! confirms the signed post and its local visibility before and after each read.
use http_cache_semantics::{CacheOptions, CachePolicy};
use reqwest::{Request, Response, StatusCode, Url, header};
use std::{
    collections::VecDeque,
    sync::{Arc, Mutex},
    time::{Duration, SystemTime},
};

const MAX_BYTES: usize = 512 * 1024 * 1024;
const MAX_ENTRIES: usize = 512;

struct Entry {
    url: Url,
    policy: CachePolicy,
    body: Arc<Vec<u8>>,
}

#[derive(Default)]
pub(in crate::rest) struct CardImageCache(Mutex<VecDeque<Entry>>);

// http-cache-semantics 3 expects lowercase directive names and measures age
// from the supplied Age header. Normalize the policy input at receipt (RFC 9111
// §§4.2.3, 5.2). The response body and the transport headers stay untouched.
fn policy_response(
    response: &Response,
    delay: Duration,
    now: SystemTime,
) -> Option<tauri::http::Response<()>> {
    let mut input = tauri::http::Response::new(());
    *input.status_mut() = response.status();
    let headers = input.headers_mut();
    headers.clone_from(response.headers());
    for (name, value) in headers.iter_mut() {
        if name == header::CACHE_CONTROL {
            let raw = value.to_str().ok()?;
            // The policy parser splits at commas even inside quoted strings.
            // Decline ambiguous extensions instead of interpreting them as directives.
            let mut quoted = false;
            for c in raw.bytes() {
                match c {
                    b'"' => quoted = !quoted,
                    b',' if quoted => return None,
                    b'\\' if quoted => return None,
                    _ => {}
                }
            }
            if quoted {
                return None;
            }
            *value = raw.to_ascii_lowercase().parse().ok()?;
        }
    }
    let mut age = delay;
    if let Some(value) = headers.get(header::AGE) {
        let seconds = value.to_str().ok()?.parse::<u32>().ok()?;
        age += Duration::from_secs(u64::from(seconds));
    }
    if let Some(value) = headers.get(header::DATE) {
        let date = httpdate::parse_http_date(value.to_str().ok()?).ok()?;
        age = age.max(now.duration_since(date).unwrap_or_default());
    }
    headers.insert(header::AGE, age.as_secs().into());
    Some(input)
}

impl CardImageCache {
    pub(super) fn policy(
        request: &Request,
        response: &Response,
        delay: Duration,
    ) -> Option<CachePolicy> {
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
            &policy_response(response, delay, now)?,
            now,
            CacheOptions {
                shared: false,
                cache_heuristic: 0.0,
                immutable_min_time_to_live: Duration::ZERO,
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
    fn least_recently_used_images_make_room_at_either_limit() {
        let request = |index: usize| {
            Request::new(
                Method::GET,
                Url::parse(&format!("https://chat.example/image/{index}")).unwrap(),
            )
        };
        // Sharing a backing allocation exercises the real byte accounting
        // without allocating hundreds of MiB in the test process.
        for (image_size, capacity) in [(1, 512), (2 * 1024 * 1024, 256)] {
            let cache = CardImageCache::default();
            let bytes = Arc::new(vec![0; image_size]);
            let response = response("max-age=600", "0", "origin");
            let insert = |index| {
                let request = request(index);
                let policy = CardImageCache::policy(&request, &response, Duration::ZERO).unwrap();
                cache.insert(request.url(), policy, bytes.clone());
            };
            for index in 0..capacity {
                insert(index);
            }
            for index in 0..capacity {
                assert!(cache.get(&request(index)).is_some());
            }
            assert!(cache.get(&request(0)).is_some());
            insert(capacity);
            assert!(cache.get(&request(1)).is_none());
            assert!(cache.get(&request(0)).is_some());
            assert!(cache.get(&request(capacity)).is_some());
        }
    }

    #[test]
    fn freshness_accounts_for_origin_date_proxy_age_and_transit() {
        let request = Request::new(
            Method::GET,
            Url::parse("https://chat.example/photo").unwrap(),
        );
        let date = SystemTime::now() - Duration::from_secs(120);
        for control in ["private", "immutable"] {
            for (expiry, age, delay, fresh) in [
                (60, None, 0, false),
                (60, Some("5"), 0, false),
                (300, None, 0, true),
                (300, Some("310"), 0, false),
                (300, Some("295"), 10, false),
            ] {
                let mut builder = tauri::http::Response::builder()
                    .header(header::CACHE_CONTROL, control)
                    .header(header::DATE, httpdate::fmt_http_date(date))
                    .header(
                        header::EXPIRES,
                        httpdate::fmt_http_date(date + Duration::from_secs(expiry)),
                    );
                if let Some(age) = age {
                    builder = builder.header(header::AGE, age);
                }
                let response = builder.body(Vec::new()).unwrap().into();
                assert_eq!(
                    CardImageCache::policy(&request, &response, Duration::from_secs(delay))
                        .is_some(),
                    fresh
                );
            }
        }
    }

    #[test]
    fn only_a_fresh_matching_response_can_replace_the_network_read() {
        let request = Request::new(
            Method::GET,
            Url::parse("https://chat.example/api/v4/image?url=a").unwrap(),
        );
        for (control, age, vary) in [
            ("immutable", "0", "origin"),
            ("no-store, max-age=100", "0", "origin"),
            ("No-Store, MAX-AGE=100", "0", "origin"),
            ("nO-cAcHe, max-age=100", "0", "origin"),
            ("extension=\"a,max-age=600\"", "0", "origin"),
            ("no-cache, max-age=100", "0", "origin"),
            ("max-age=20", "25", "origin"),
            ("max-age=20", "0", "authorization"),
            ("max-age=20", "0", "*"),
        ] {
            assert!(
                CardImageCache::policy(&request, &response(control, age, vary), Duration::ZERO)
                    .is_none()
            );
        }
        let cache = CardImageCache::default();
        let policy = CardImageCache::policy(
            &request,
            &response("private, MAX-AGE=600", "20", "Accept-Encoding"),
            Duration::ZERO,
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
