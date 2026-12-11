use std::collections::HashMap;
use std::sync::{Arc, Mutex, Weak};
use tokio::sync::RwLock;

struct TrackedFile {
    active: Weak<RwLock<bool>>,
    cleanups: usize,
}

/// Only active image reads or outstanding cleanups keep a file lifetime alive.
#[derive(Default)]
pub(crate) struct ImageDeliveries(Mutex<HashMap<String, TrackedFile>>);

#[derive(Clone)]
pub(crate) struct ImageDelivery(Arc<RwLock<bool>>);

impl ImageDeliveries {
    pub(crate) fn observe(&self, file: &str) -> ImageDelivery {
        self.track(file, false)
    }

    fn track(&self, file: &str, cleanup: bool) -> ImageDelivery {
        let mut files = self.0.lock().unwrap();
        if let Some(entry) = files.get_mut(file)
            && let Some(active) = entry.active.upgrade()
        {
            entry.cleanups += usize::from(cleanup);
            return ImageDelivery(active);
        }
        files.retain(|_, entry| entry.active.strong_count() > 0);
        let active = Arc::new(RwLock::new(false));
        files.insert(
            file.to_owned(),
            TrackedFile {
                active: Arc::downgrade(&active),
                cleanups: usize::from(cleanup),
            },
        );
        ImageDelivery(active)
    }

    pub(crate) fn withdraw(&self, file: &str) {
        self.withdraw_with(file, || ());
    }

    /// The window can still deliver other files while a worker finishes this file's cleanup.
    pub(crate) fn withdraw_with<T>(&self, file: &str, cleanup: impl FnOnce() -> T) -> T {
        let active = self.track(file, true);
        let mut withdrawn = active.0.blocking_write();
        *withdrawn = true;
        let result = cleanup();
        let mut files = self.0.lock().unwrap();
        let entry = files
            .get_mut(file)
            .expect("outstanding cleanup owns the entry");
        entry.cleanups -= 1;
        if entry.cleanups == 0 {
            files.remove(file);
        }
        result
    }
}

impl ImageDelivery {
    /// Wry moves the HTTP response through its Android channel and builds the Java response
    /// before dropping it. Extensions travel with that native response and never go on the wire.
    pub(crate) fn hold_response<T>(
        &self,
        response: &mut tauri::http::Response<T>,
    ) -> Option<Arc<tokio::sync::OwnedRwLockReadGuard<bool>>> {
        let guard = self.0.clone().try_read_owned().ok()?;
        if *guard {
            return None;
        }
        let guard = Arc::new(guard);
        response.extensions_mut().insert(guard.clone());
        Some(guard)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn queued_response_owns_the_handoff_after_the_sender_returns() {
        let image = ImageDeliveries::default().observe("photo");
        let mut response = tauri::http::Response::new(Vec::<u8>::new());
        assert!(image.hold_response(&mut response).is_some());
        let (sender, receiver) = std::sync::mpsc::channel();
        sender
            .send(response.map(std::borrow::Cow::<'static, [u8]>::Owned))
            .unwrap();
        assert!(image.0.try_write().is_err());
        let native = receiver.recv().unwrap();
        assert!(image.0.try_write().is_err());
        drop(native);
        assert!(image.0.try_write().is_ok());
    }

    #[test]
    fn caller_owns_the_handoff_after_the_response_head_is_consumed() {
        let image = ImageDeliveries::default().observe("photo");
        let mut response = tauri::http::Response::new(vec![1]);
        let caller = image.hold_response(&mut response).unwrap();
        let body = response.into_body();
        assert_eq!(body, [1]);
        assert!(image.0.try_write().is_err());
        drop(caller);
        assert!(image.0.try_write().is_ok());
    }

    #[test]
    fn observers_join_the_same_file_while_a_handoff_finishes() {
        let files = ImageDeliveries::default();
        let tile = files.observe("photo");
        let mut handing_off = tauri::http::Response::new(());
        assert!(tile.hold_response(&mut handing_off).is_some());
        let observing = Arc::strong_count(&tile.0);
        std::thread::scope(|scope| {
            let withdrawal = scope.spawn(|| files.withdraw("photo"));
            let start = std::time::Instant::now();
            while Arc::strong_count(&tile.0) == observing {
                assert!(start.elapsed() < std::time::Duration::from_secs(5));
                std::thread::yield_now();
            }
            let other_window = files.observe("photo");
            assert!(
                files
                    .observe("another")
                    .hold_response(&mut tauri::http::Response::new(()))
                    .is_some()
            );
            drop(handing_off);
            withdrawal.join().unwrap();
            assert!(
                other_window
                    .hold_response(&mut tauri::http::Response::new(()))
                    .is_none()
            );
            assert!(
                files
                    .observe("photo")
                    .hold_response(&mut tauri::http::Response::new(()))
                    .is_some()
            );
        });
    }

    #[test]
    fn one_file_stays_busy_through_its_cleanup_while_another_remains_available() {
        let files = ImageDeliveries::default();
        files.withdraw_with("photo", || {
            assert!(
                files
                    .observe("photo")
                    .hold_response(&mut tauri::http::Response::new(()))
                    .is_none()
            );
            assert!(
                files
                    .observe("other")
                    .hold_response(&mut tauri::http::Response::new(()))
                    .is_some()
            );
        });
        assert!(
            files
                .observe("photo")
                .hold_response(&mut tauri::http::Response::new(()))
                .is_some()
        );
    }

    #[test]
    fn windows_share_the_file_lifetime_and_other_files_keep_their_own() {
        let files = ImageDeliveries::default();
        let tile = files.observe("photo");
        let preview = files.observe("photo");
        let neighbor = files.observe("another");
        assert!(Arc::ptr_eq(&tile.0, &preview.0));
        let mut handing_off = tauri::http::Response::new(());
        assert!(tile.hold_response(&mut handing_off).is_some());
        assert!(preview.0.try_write().is_err());
        drop(handing_off);
        files.withdraw("photo");
        assert!(*preview.0.try_read().unwrap());
        assert!(
            neighbor
                .hold_response(&mut tauri::http::Response::new(()))
                .is_some()
        );
    }
}
