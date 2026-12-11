use std::collections::HashMap;
use std::sync::{Arc, Mutex, RwLock, RwLockReadGuard, Weak};

/// Only active image reads keep an entry alive. All windows of this login share the registry.
#[derive(Default)]
pub(crate) struct ImageDeliveries(Mutex<HashMap<String, Weak<ImageDelivery>>>);

#[derive(Default)]
pub(crate) struct ImageDelivery {
    withdrawn: RwLock<bool>,
}

impl ImageDeliveries {
    pub(crate) fn observe(&self, file: &str) -> Arc<ImageDelivery> {
        let mut files = self.0.lock().unwrap();
        if let Some(active) = files.get(file).and_then(Weak::upgrade) {
            return active;
        }
        files.retain(|_, entry| entry.strong_count() > 0);
        let active = Arc::new(ImageDelivery::default());
        files.insert(file.to_owned(), Arc::downgrade(&active));
        active
    }

    /// Called off the window thread. An already started native handoff finishes first.
    pub(crate) fn withdraw(&self, file: &str) {
        let active = self.0.lock().unwrap().get(file).and_then(Weak::upgrade);
        if let Some(active) = active {
            // New observers share this entry until the previous handoff finishes.
            *active.withdrawn.write().unwrap() = true;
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
    pub(crate) fn hold(&self) -> Option<RwLockReadGuard<'_, bool>> {
        let guard = self.withdrawn.try_read().ok()?;
        (!*guard).then_some(guard)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn observers_join_the_same_file_while_a_handoff_finishes() {
        let files = ImageDeliveries::default();
        let tile = files.observe("photo");
        let handing_off = tile.hold().unwrap();
        std::thread::scope(|scope| {
            let withdrawal = scope.spawn(|| files.withdraw("photo"));
            let start = std::time::Instant::now();
            while Arc::strong_count(&tile) == 1 {
                assert!(start.elapsed() < std::time::Duration::from_secs(5));
                std::thread::yield_now();
            }
            let other_window = files.observe("photo");
            assert!(files.observe("another").hold().is_some());
            drop(handing_off);
            withdrawal.join().unwrap();
            assert!(other_window.hold().is_none());
            assert!(files.observe("photo").hold().is_some());
        });
    }

    #[test]
    fn windows_share_the_file_lifetime_and_other_files_keep_their_own() {
        let files = ImageDeliveries::default();
        let tile = files.observe("photo");
        let preview = files.observe("photo");
        let neighbor = files.observe("another");
        assert!(Arc::ptr_eq(&tile, &preview));
        let handing_off = tile.hold().unwrap();
        assert!(preview.withdrawn.try_write().is_err());
        drop(handing_off);
        files.withdraw("photo");
        assert!(*preview.withdrawn.read().unwrap());
        assert!(neighbor.hold().is_some());
    }
}
