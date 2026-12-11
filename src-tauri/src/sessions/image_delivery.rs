use std::collections::HashMap;
use std::sync::{Arc, Mutex, Weak};
use tokio::sync::RwLock;

/// Only active image reads keep an entry alive. All windows of this login share the registry.
#[derive(Default)]
pub(crate) struct ImageDeliveries(Mutex<HashMap<String, Weak<RwLock<bool>>>>);

pub(crate) struct ImageDelivery(Arc<RwLock<bool>>);

impl ImageDeliveries {
    pub(crate) fn observe(&self, file: &str) -> ImageDelivery {
        let mut files = self.0.lock().unwrap();
        if let Some(active) = files.get(file).and_then(Weak::upgrade) {
            return ImageDelivery(active);
        }
        files.retain(|_, entry| entry.strong_count() > 0);
        let active = Arc::new(RwLock::new(false));
        files.insert(file.to_owned(), Arc::downgrade(&active));
        ImageDelivery(active)
    }

    /// Called off the window thread. An already started native handoff finishes first.
    pub(crate) fn withdraw(&self, file: &str) {
        let active = self.0.lock().unwrap().get(file).and_then(Weak::upgrade);
        if let Some(active) = active {
            // New observers share this entry until the previous handoff finishes.
            *active.blocking_write() = true;
            let mut files = self.0.lock().unwrap();
            if files
                .get(file)
                .is_some_and(|entry| entry.as_ptr() == Arc::as_ptr(&active))
            {
                files.remove(file);
            }
        }
    }
}

impl ImageDelivery {
    /// Wry moves the HTTP response through its Android channel and builds the Java response
    /// before dropping it. Extensions travel with that native response and never go on the wire.
    pub(crate) fn hold_response<T>(&self, response: &mut tauri::http::Response<T>) -> bool {
        let Ok(guard) = self.0.clone().try_read_owned() else {
            return false;
        };
        if *guard {
            return false;
        }
        response.extensions_mut().insert(Arc::new(guard));
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn native_response_owns_the_handoff_through_conversion_and_queueing() {
        let image = ImageDeliveries::default().observe("photo");
        let mut response = tauri::http::Response::new(Vec::<u8>::new());
        assert!(image.hold_response(&mut response));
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
    fn observers_join_the_same_file_while_a_handoff_finishes() {
        let files = ImageDeliveries::default();
        let tile = files.observe("photo");
        let mut handing_off = tauri::http::Response::new(());
        assert!(tile.hold_response(&mut handing_off));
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
            );
            drop(handing_off);
            withdrawal.join().unwrap();
            assert!(!other_window.hold_response(&mut tauri::http::Response::new(())));
            assert!(
                files
                    .observe("photo")
                    .hold_response(&mut tauri::http::Response::new(()))
            );
        });
    }

    #[test]
    fn windows_share_the_file_lifetime_and_other_files_keep_their_own() {
        let files = ImageDeliveries::default();
        let tile = files.observe("photo");
        let preview = files.observe("photo");
        let neighbor = files.observe("another");
        assert!(Arc::ptr_eq(&tile.0, &preview.0));
        let mut handing_off = tauri::http::Response::new(());
        assert!(tile.hold_response(&mut handing_off));
        assert!(preview.0.try_write().is_err());
        drop(handing_off);
        files.withdraw("photo");
        assert!(*preview.0.try_read().unwrap());
        assert!(neighbor.hold_response(&mut tauri::http::Response::new(())));
    }
}
