//! A signed byte transfer and every window reading that file share one login's observations.
use serde::Serialize;
use std::{collections::HashMap, sync::Mutex};
use tokio::sync::watch;

#[derive(Clone, Copy, Default, PartialEq, Eq, Debug, Serialize)]
pub(crate) struct FileAccess {
    pub(crate) revision: u64,
    pub(crate) denied: bool,
}

#[derive(Default)]
struct File {
    sequence: u64,
    last_decision: u64,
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

    pub(crate) fn confirm(&self, id: &str, started: u64, denied: bool) -> bool {
        let mut files = self.0.lock().unwrap();
        let file = files.get_mut(id).expect("a signed file transfer has begun");
        let current = *file.state.borrow();
        if started < file.last_decision
            || (!denied && current.denied && started <= current.revision)
        {
            return false;
        }
        file.last_decision = started;
        // A second refusal also invalidates transfers begun before its headers arrived.
        if denied || current.denied {
            file.sequence += 1;
            file.state.send_replace(FileAccess {
                revision: file.sequence,
                denied,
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
        assert!(files.confirm("photo", refused, true));
        assert!(first.borrow_and_update().denied);
        drop(first);
        assert!(second.borrow().denied);
        assert!(files.subscribe("photo").borrow().denied);
        assert!(!files.confirm("photo", overlapping, false));
        let fresh = files.begin("photo");
        assert!(files.confirm("photo", fresh, false));
        assert!(!second.borrow().denied);
        assert!(!files.confirm("photo", refused, true));
        assert_eq!(*other.borrow(), FileAccess::default());
        assert_eq!(
            *FileObservations::default().subscribe("photo").borrow(),
            FileAccess::default()
        );
    }
}
