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
struct Order {
    sequence: u64,
    last_decision: u64,
    last_refusal: u64,
    cleanups: Vec<CancellationToken>,
}

#[derive(Default)]
struct File {
    order: Mutex<Order>,
    state: watch::Sender<FileAccess>,
}

#[derive(Default)]
pub(crate) struct FileObservations(Mutex<HashMap<String, std::sync::Arc<File>>>);

#[derive(Clone)]
pub(crate) struct FileRead {
    pub(crate) id: String,
    file: std::sync::Arc<File>,
    started: u64,
}

impl FileObservations {
    fn file(&self, id: &str) -> std::sync::Arc<File> {
        self.0
            .lock()
            .unwrap()
            .entry(id.to_owned())
            .or_default()
            .clone()
    }

    pub(crate) fn subscribe(&self, id: &str) -> watch::Receiver<FileAccess> {
        self.file(id).state.subscribe()
    }

    pub(crate) async fn begin(&self, id: &str) -> FileRead {
        let file = self.file(id);
        loop {
            let pending = {
                let mut order = file.order.lock().unwrap();
                order.cleanups.retain(|pending| !pending.is_cancelled());
                if order.cleanups.is_empty() {
                    order.sequence += 1;
                    return FileRead {
                        id: id.to_owned(),
                        file: file.clone(),
                        started: order.sequence,
                    };
                }
                order.cleanups.clone()
            };
            for cleanup in pending {
                cleanup.cancelled().await;
            }
        }
    }
}

pub(crate) enum Confirmation {
    Outdated,
    Available,
    NeedsRendition,
}

impl FileRead {
    /// Only the filesystem rename runs under this file's guard. SQLite is already acquired.
    pub(crate) fn publication_guard(&self) -> Option<impl Drop + '_> {
        let order = self.file.order.lock().unwrap();
        (self.started > order.last_refusal).then_some(order)
    }

    pub(crate) fn refuse(&self) -> Option<DropGuard> {
        let mut order = self.file.order.lock().unwrap();
        if self.started < order.last_decision {
            return None;
        }
        order.last_decision = self.started;
        order.sequence += 1;
        order.last_refusal = order.sequence;
        let cleanup = CancellationToken::new();
        order.cleanups.push(cleanup.clone());
        self.file.state.send_replace(FileAccess {
            revision: order.sequence,
            denied: true,
            ready: None,
        });
        Some(cleanup.drop_guard())
    }

    pub(crate) fn needs_rendition(&self) -> bool {
        let state = self.file.state.borrow();
        state.revision > 0 && state.ready.is_none()
    }

    /// Called after acquiring the thumbnail transfer slot. The original proves demand;
    /// the thumbnail HTTP request observes responses in its own start order.
    pub(crate) fn begin_thumbnail(&self) -> Option<Self> {
        let mut order = self.file.order.lock().unwrap();
        if self.started <= order.last_refusal || !self.rendition_is_wanted() {
            return None;
        }
        order.sequence += 1;
        Some(Self {
            started: order.sequence,
            ..self.clone()
        })
    }

    pub(crate) fn rendition_is_wanted(&self) -> bool {
        self.file.state.borrow().denied && self.file.state.receiver_count() > 0
    }

    pub(crate) fn publish(&self, ready: Option<FileRepresentation>) -> bool {
        !matches!(self.confirm(ready), Confirmation::Outdated)
    }

    /// The first confirmation without local bytes refreshes a thumbnail only for live readers.
    pub(crate) fn confirm(&self, ready: Option<FileRepresentation>) -> Confirmation {
        let mut order = self.file.order.lock().unwrap();
        if self.started <= order.last_refusal {
            return Confirmation::Outdated;
        }
        order.last_decision = order.last_decision.max(self.started);
        let previous = *self.file.state.borrow();
        // Wake open views only once a rendition is readable. Until then their existing
        // cache-only image stays hidden and they do not issue competing preview requests.
        if ready.is_none() && self.rendition_is_wanted() {
            return Confirmation::NeedsRendition;
        }
        if previous.denied || (previous.revision > 0 && previous.ready.is_none() && ready.is_some())
        {
            order.sequence += 1;
            self.file.state.send_replace(FileAccess {
                revision: order.sequence,
                denied: false,
                ready,
            });
        }
        Confirmation::Available
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn windows_share_file_state_until_a_fresh_transfer_completes() {
        let files = FileObservations::default();
        let mut first = files.subscribe("photo");
        let second = files.subscribe("photo");
        let other = files.subscribe("cover");
        let refused = files.begin("photo").await;
        let overlapping = files.begin("photo").await;
        drop(refused.refuse().unwrap());
        assert!(first.borrow_and_update().denied);
        drop(first);
        assert!(second.borrow().denied);
        assert!(files.subscribe("photo").borrow().denied);
        assert!(!overlapping.publish(None));
        let fresh = files.begin("photo").await;
        assert!(fresh.publish(Some(FileRepresentation::Preview)));
        assert!(!second.borrow().denied);
        assert_eq!(second.borrow().ready, Some(FileRepresentation::Preview));
        assert!(refused.refuse().is_none());
        assert_eq!(*other.borrow(), FileAccess::default());
        assert_eq!(
            *FileObservations::default().subscribe("photo").borrow(),
            FileAccess::default()
        );
    }
    #[tokio::test]
    async fn concurrent_successes_keep_both_results_and_new_cache_writers_wait_for_cleanup() {
        let files = FileObservations::default();
        let first = files.begin("photo").await;
        let second = files.begin("photo").await;
        assert!(second.publish(None));
        assert!(first.publish(None));
        let cleanup = files.begin("photo").await.refuse().unwrap();
        let wait = files.begin("photo");
        tokio::pin!(wait);
        tokio::select! { biased; _ = &mut wait => panic!("cleanup is pending"), _ = std::future::ready(()) => {} }
        drop(cleanup);
        let fresh = wait.await;
        assert!(fresh.publication_guard().is_some());
        assert!(first.publication_guard().is_none());
    }
}
