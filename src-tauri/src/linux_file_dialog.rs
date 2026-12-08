//! Keep one native file chooser per GTK parent, including replacement confirmation.
#[cfg(test)]
pub(crate) mod checks;

use gtk::{Dialog, Window, prelude::*};
use std::{cell::RefCell, collections::HashSet};

thread_local! {
    static OWNERS: RefCell<HashSet<Window>> = RefCell::new(HashSet::new());
}

pub(crate) struct FileDialogOwner(Window);

impl FileDialogOwner {
    pub(crate) fn reserve(parent: &Window) -> Option<Self> {
        OWNERS.with_borrow_mut(|owners| owners.insert(parent.clone()).then(|| Self(parent.clone())))
    }
}

impl Drop for FileDialogOwner {
    fn drop(&mut self) {
        OWNERS.with_borrow_mut(|owners| owners.remove(&self.0));
    }
}

/// Tear down an owned dialog on the GTK thread before presenting a successor.
/// Callers must finish reading the response and never access the widget again.
pub(crate) fn destroy_dialog(dialog: &impl IsA<Dialog>) {
    // close() queues a delete event that a new modal grab can prevent.
    unsafe { dialog.as_ref().destroy() }
}
