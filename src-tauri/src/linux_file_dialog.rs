//! Keep one native file chooser per GTK parent, including replacement confirmation.
#[cfg(test)]
pub(crate) mod checks;

use gtk::Window;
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
