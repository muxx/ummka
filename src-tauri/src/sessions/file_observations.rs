//! A signed byte transfer and every window reading that file share one login's observations.
use crate::rest::file_transfer::FileRepresentation;
use serde::Serialize;
use std::{collections::HashMap, sync::Mutex};
use tokio::sync::watch;
use tokio_util::sync::{CancellationToken, DropGuard};

#[derive(Clone, Copy, Default, PartialEq, Eq, Debug, Serialize)]
pub(crate) struct FileAccess {
    pub(crate) revision: u64,
    pub(crate) denied: bool,
    #[serde(skip)]
    pub(crate) ready: Option<FileRepresentation>,
}

#[derive(Default)]
struct File {
    sequence: u64,
    last_decision: u64,
    last_refusal: u64,
    cleanups: Vec<CancellationToken>,
    state: watch::Sender<FileAccess>,
}

#[derive(Default)]
pub(crate) struct FileObservations(Mutex<HashMap<String, File>>);

impl FileObservations {
    pub(crate) fn subscribe(&self, id: &str) -> watch::Receiver<FileAccess> {
        self.0
            .lock()
            .unwrap()
            .entry(id.to_owned())
            .or_default()
            .state
            .subscribe()
    }

    pub(crate) fn begin(&self, id: &str) -> u64 {
        let mut files = self.0.lock().unwrap();
        let file = files.entry(id.to_owned()).or_default();
        file.sequence += 1;
        file.sequence
    }

    pub(crate) async fn after_cleanup(&self, id: &str) {
        let pending = self
            .0
            .lock()
            .unwrap()
            .get(id)
            .map(|file| file.cleanups.clone())
            .unwrap_or_default();
        for cleanup in pending {
            cleanup.cancelled().await;
        }
    }

    pub(crate) fn refuse(&self, id: &str, started: u64) -> Option<DropGuard> {
        let mut files = self.0.lock().unwrap();
        let file = files.get_mut(id).expect("a signed file transfer has begun");
        if started < file.last_decision {
            return None;
        }
        file.last_decision = started;
        file.sequence += 1;
        file.last_refusal = file.sequence;
        let cleanup = CancellationToken::new();
        file.cleanups.retain(|pending| !pending.is_cancelled());
        file.cleanups.push(cleanup.clone());
        file.state.send_replace(FileAccess {
            revision: file.sequence,
            denied: true,
            ready: None,
        });
        Some(cleanup.drop_guard())
    }

    pub(crate) fn publish(
        &self,
        id: &str,
        started: u64,
        ready: Option<FileRepresentation>,
    ) -> bool {
        let mut files = self.0.lock().unwrap();
        let file = files.get_mut(id).expect("a signed file transfer has begun");
        if started <= file.last_refusal {
            return false;
        }
        file.last_decision = file.last_decision.max(started);
        let previous = *file.state.borrow();
        if previous.denied || (previous.revision > 0 && previous.ready.is_none() && ready.is_some())
        {
            file.sequence += 1;
            file.state.send_replace(FileAccess {
                revision: file.sequence,
                denied: false,
                ready,
            });
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn windows_share_file_state_until_a_fresh_transfer_completes() {
        let files = FileObservations::default();
        let mut first = files.subscribe("photo");
        let second = files.subscribe("photo");
        let other = files.subscribe("cover");
        let refused = files.begin("photo");
        let overlapping = files.begin("photo");
        drop(files.refuse("photo", refused).unwrap());
        assert!(first.borrow_and_update().denied);
        drop(first);
        assert!(second.borrow().denied);
        assert!(files.subscribe("photo").borrow().denied);
        assert!(!files.publish("photo", overlapping, None));
        let fresh = files.begin("photo");
        assert!(files.publish("photo", fresh, Some(FileRepresentation::Preview)));
        assert!(!second.borrow().denied);
        assert_eq!(second.borrow().ready, Some(FileRepresentation::Preview));
        assert!(files.refuse("photo", refused).is_none());
        assert_eq!(*other.borrow(), FileAccess::default());
        assert_eq!(
            *FileObservations::default().subscribe("photo").borrow(),
            FileAccess::default()
        );
    }
    #[tokio::test]
    async fn concurrent_successes_keep_both_results_and_new_cache_writers_wait_for_cleanup() {
        let files = FileObservations::default();
        let first = files.begin("photo");
        let second = files.begin("photo");
        assert!(files.publish("photo", second, None));
        assert!(files.publish("photo", first, None));
        let cleanup = files.refuse("photo", files.begin("photo")).unwrap();
        let wait = files.after_cleanup("photo");
        tokio::pin!(wait);
        tokio::select! { biased; _ = &mut wait => panic!("cleanup is pending"), _ = std::future::ready(()) => {} }
        drop(cleanup);
        wait.await;
    }
}
