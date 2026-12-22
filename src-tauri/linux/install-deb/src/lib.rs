//! Shared release verification and Linux APT errors.
use std::io;

pub mod signature;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Failure {
    Install = 1,
    InvalidSignature = 65,
    InvalidPackage = 66,
    Dependencies = 67,
    Conflict = 68,
    Space = 69,
    Network = 70,
    Apt = 71,
    Missing = 72,
    Interrupted = 73,
    Permission = 74,
    Busy = 75,
    Dpkg = 76,
    Unconfigured = 77,
    Held = 78,
    Changed = 79,
    Unknown = 80,
    UnsafePermissions = 81,
}

impl From<io::Error> for Failure {
    fn from(err: io::Error) -> Self {
        eprintln!("Ummka DEB installer I/O error: {err}");
        if err.kind() == io::ErrorKind::StorageFull {
            Self::Space
        } else {
            Self::Install
        }
    }
}
