//! Protocol between the unprivileged application and the installed DEB helper.
use super::{Failure, INVALID_PACKAGE, message};
use semver::Version;
use std::{
    collections::BTreeMap,
    io::{BufRead, BufReader, Write},
    os::unix::fs::MetadataExt,
    path::PathBuf,
    process::{Command, Stdio},
};

pub const CONFIRM_INSTALL: &str = "deb-confirm-install";
const HELPER: &str = "/usr/lib/Ummka/ummka-install-deb";
pub const SOURCE: &str = "/etc/apt/sources.list.d/ummka.sources";
pub const KEY: &str = "/etc/apt/keyrings/ummka.gpg";
pub const PIN: &str = "/etc/apt/preferences.d/ummka.pref";

/// The desktop lock probe and the installer must use the same system configuration.
pub struct LockPaths {
    pub archives: PathBuf,
    pub status: PathBuf,
}

pub fn lock_paths() -> Result<LockPaths, Failure> {
    let mut command = Command::new("/usr/bin/apt-config");
    command
        .env_clear()
        .env("PATH", "/usr/sbin:/usr/bin:/sbin:/bin")
        .env("LC_ALL", "C")
        .current_dir("/")
        .stdin(Stdio::null());
    read_lock_paths(command)
}

fn read_lock_paths(mut command: Command) -> Result<LockPaths, Failure> {
    // A separate archive path for a package manager would bypass our lock.
    let result = command
        .args([
            "shell",
            "ARCHIVES",
            "Dir::Cache::archives/d",
            "STATUS",
            "Dir::State::status/f",
            "OVERRIDE",
            "Binary::apt::Dir::Cache",
            "OVERRIDE",
            "Binary::apt::Dir::Cache::archives",
            "OVERRIDE",
            "Binary::apt-get::Dir::Cache",
            "OVERRIDE",
            "Binary::apt-get::Dir::Cache::archives",
        ])
        .output()?;
    if !result.status.success() || !result.stderr.is_empty() {
        return Err(Failure::Apt);
    }
    let config = String::from_utf8(result.stdout).map_err(|_| Failure::Conflict)?;
    let mut lines = config.lines();
    let mut path = |prefix: &str| {
        lines
            .next()
            .and_then(|line| line.strip_prefix(prefix))
            .and_then(|value| value.strip_suffix('\''))
            .filter(|value| value.starts_with('/') && !value.contains('\''))
            .map(PathBuf::from)
            .ok_or(Failure::Conflict)
    };
    let archives = path("ARCHIVES='")?;
    let status = path("STATUS='")?;
    if status.file_name().is_none() || lines.next().is_some() {
        return Err(Failure::Conflict);
    }
    Ok(LockPaths { archives, status })
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Offer {
    pub version: String,
    pub sha256: String,
}

impl Offer {
    pub fn parse(line: &str) -> Result<Self, Failure> {
        let (version, hash) = line.split_once(' ').ok_or(Failure::InvalidPackage)?;
        if version.len() > 64
            || !version.bytes().all(|b| b.is_ascii_digit() || b == b'.')
            || Version::parse(version).is_err()
            || hash.len() != 64
            || !hash.bytes().all(|b| b.is_ascii_hexdigit())
        {
            return Err(Failure::InvalidPackage);
        }
        Ok(Self {
            version: version.into(),
            sha256: hash.into(),
        })
    }
}

// A missing file, an unreadable path and a dangling symlink are distinct.
// Only three absent paths allow the desktop installer.
#[derive(PartialEq, Eq)]
enum Entry {
    Regular(String),
    Other(String),
    Unavailable(std::io::ErrorKind),
}

#[derive(PartialEq, Eq)]
struct Setup([Entry; 3]);

impl Setup {
    fn read(files: [&str; 3]) -> Self {
        Self(files.map(|file| {
            let m = match std::fs::symlink_metadata(file) {
                Ok(m) => m,
                Err(err) => return Entry::Unavailable(err.kind()),
            };
            let stamp = format!(
                "{:016x}{:016x}{:016x}{:016x}",
                m.dev(),
                m.ino(),
                m.ctime(),
                m.ctime_nsec()
            );
            if m.is_file() {
                Entry::Regular(stamp)
            } else {
                Entry::Other(stamp)
            }
        }))
    }

    fn disconnected(&self) -> bool {
        self.0
            .iter()
            .all(|e| *e == Entry::Unavailable(std::io::ErrorKind::NotFound))
    }

    fn stamp(&self) -> Option<String> {
        self.0
            .iter()
            .map(|entry| match entry {
                Entry::Regular(value) => Some(value.as_str()),
                _ => None,
            })
            .collect()
    }
}

// This only invalidates a previous offer. The helper independently verifies trust.
pub fn setup_stamp() -> Option<String> {
    Setup::read(FILES).stamp()
}

fn installed_status() -> Result<String, Failure> {
    let fields =
        "-f=${db:Status-Want} ${db:Status-Eflag} ${db:Status-Status} ${Architecture} ${Version}";
    let output = Command::new("/usr/bin/dpkg-query")
        .env_clear()
        .env("PATH", "/usr/sbin:/usr/bin:/sbin:/bin")
        .env("LC_ALL", "C")
        .current_dir("/")
        .stdin(Stdio::null())
        .args(["-W", fields, "ummka:amd64"])
        .output()?;
    if !output.status.success() {
        return Err(Failure::Apt);
    }
    String::from_utf8(output.stdout).map_err(|_| Failure::InvalidPackage)
}

pub fn installed() -> Result<Version, Failure> {
    installed_version(&installed_status()?)
}

fn installed_version(info: &str) -> Result<Version, Failure> {
    require_install(info)?;
    configured_version(info)
}

fn require_install(info: &str) -> Result<(), Failure> {
    match info.split_once(' ') {
        Some(("install", _)) => Ok(()),
        Some(("hold", _)) => Err(Failure::Held),
        _ => Err(Failure::Interrupted),
    }
}

// A configured external upgrade can require a restart even on hold.
// Check installation policy separately before offering another update.
fn configured_version(info: &str) -> Result<Version, Failure> {
    let version = info
        .split_once(' ')
        .and_then(|(_, state)| state.strip_prefix("ok installed amd64 "))
        .ok_or(Failure::Interrupted)?;
    Version::parse(version).map_err(|_| Failure::InvalidPackage)
}

// dpkg may already have unpacked a new binary. Preserve the desktop
// handoff until a configured replacement is actually observed.
fn desktop_replaced(info: &str, running: &Version) -> bool {
    configured_version(info).is_ok_and(|version| version > *running)
}

/// The caller owns a single client under the application update lock. Only the
/// version and action ID cross the webview boundary. The digest stays native.
#[derive(Default)]
pub struct Client {
    pending: Option<Pending>,
    fallback: Option<Fallback>,
    // Retiring a button during an outage does not retire the version APT offered.
    last_apt: Option<(String, String)>,
    // A later outage must not turn a rejected package into a GitHub offer.
    trust_error: Option<&'static str>,
    // Only the signed APT index can pin a digest for the session.
    pinned: BTreeMap<String, String>,
}

// Scoped to one failed APT request. The desktop GitHub installer is separate.
enum Fallback {
    Lookup(String),
    Download,
}

enum Pending {
    GitHub(String),
    Apt {
        package: Offer,
        stamp: String,
        id: String,
    },
}

#[derive(Debug, PartialEq, Eq)]
pub struct Available {
    pub version: String,
    pub id: String,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Check {
    GitHub(String),
    Apt(Option<Available>),
}

const FILES: [&str; 3] = [SOURCE, KEY, PIN];

fn next_id() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(1);
    NEXT.fetch_add(1, Ordering::Relaxed).to_string()
}

impl Client {
    /// Called only for DEB builds with APT support enabled. The ordinary
    /// updater continues to handle AppImage and builds without that opt-in.
    pub fn check(&mut self, github: bool) -> Result<Check, &'static str> {
        self.query_with(github, FILES, || check(&mut Command::new(HELPER), github))
    }

    #[cfg(test)]
    fn check_with(
        &mut self,
        files: [&str; 3],
        query: impl FnOnce() -> Result<Option<Offer>, &'static str>,
    ) -> Result<Check, &'static str> {
        self.query_with(false, files, query)
    }

    fn query_with(
        &mut self,
        github: bool,
        files: [&str; 3],
        query: impl FnOnce() -> Result<Option<Offer>, &'static str>,
    ) -> Result<Check, &'static str> {
        let previous = self.pending.take();
        let before = Setup::read(files);
        let fallback = self.fallback.take();
        if github
            && !matches!(&fallback, Some(Fallback::Lookup(expected)) if before.stamp().as_ref() == Some(expected))
        {
            return Err("deb-changed");
        }
        // Never reuse an action across a source change, even for the same digest.
        let previous = previous.filter(|_| fallback.is_none());
        if before.disconnected() {
            // The manifest request can fail offline. Keep the downloaded
            // archive actionable unless a check observed a source change.
            let id = match previous {
                Some(Pending::GitHub(id)) => id,
                _ => next_id(),
            };
            self.pending = Some(Pending::GitHub(id.clone()));
            return Ok(Check::GitHub(id));
        }
        let result = query();
        if before != Setup::read(files) {
            return Err("deb-changed");
        }
        let stamp = before.stamp();
        if !github && result == Err("deb-index-unavailable") {
            if let Some(reason) = self.trust_error {
                return Err(reason);
            }
            self.fallback = Some(Fallback::Lookup(stamp.ok_or("deb-changed")?));
            return Err("deb-index-unavailable");
        }
        if result == Err("deb-network")
            && let Some(Pending::Apt { stamp: old, .. }) = &previous
            && stamp.as_ref() == Some(old)
        {
            self.pending = previous;
            return Err("deb-network");
        }
        if let Err(reason @ (super::INVALID_SIGNATURE | INVALID_PACKAGE)) = result {
            self.trust_error = Some(reason);
        }
        let result = result?;
        let stamp = stamp.ok_or("deb-changed")?;
        let Some(package) = result else {
            if !github {
                self.last_apt = None;
                self.trust_error = None;
            }
            return Ok(Check::Apt(None));
        };
        let version = package.version.clone();
        if github
            && let Some((setup, offered)) = &self.last_apt
            && setup == &stamp
            && offered != &version
        {
            return Err("deb-changed");
        }
        if self
            .pinned
            .get(&version)
            .is_some_and(|digest| *digest != package.sha256)
        {
            self.trust_error = Some(INVALID_PACKAGE);
            return Err(INVALID_PACKAGE);
        }
        if !github {
            self.last_apt = Some((stamp.clone(), version.clone()));
            self.pinned
                .entry(version.clone())
                .or_insert_with(|| package.sha256.clone());
            self.trust_error = None;
        }
        // Preserve the button across identical automatic checks. A different
        // setup must require a new action even for the same package.
        let id = match previous {
            Some(Pending::Apt {
                package: old,
                stamp: setup,
                id,
            }) if old == package && setup == stamp => id,
            _ => next_id(),
        };
        if github {
            self.fallback = Some(Fallback::Download);
        }
        self.pending = Some(Pending::Apt {
            package,
            stamp,
            id: id.clone(),
        });
        Ok(Check::Apt(Some(Available { version, id })))
    }

    /// Check again before downloading from GitHub and before opening the DEB.
    pub fn guard_github(&mut self, id: &str, running: &Version) -> Result<(), &'static str> {
        self.guard_github_with(id, running, FILES, installed_status)
    }

    fn guard_github_with(
        &mut self,
        id: &str,
        running: &Version,
        files: [&str; 3],
        status: impl FnOnce() -> Result<String, Failure>,
    ) -> Result<(), &'static str> {
        self.guard_with(id, files)?;
        let current = status();
        self.guard_with(id, files)?;
        let current = current.map_err(|reason| message(reason as i32))?;
        if desktop_replaced(&current, running) {
            self.pending = None;
            return Err("deb-changed");
        }
        // A hold can be set after download. Lifting it requires a fresh offer.
        if let Err(reason) = require_install(&current) {
            self.pending = None;
            return Err(message(reason as i32));
        }
        Ok(())
    }

    fn guard_with(&mut self, id: &str, files: [&str; 3]) -> Result<(), &'static str> {
        if !matches!(&self.pending, Some(Pending::GitHub(active)) if active == id) {
            return Err("deb-changed");
        }
        if !Setup::read(files).disconnected() {
            self.pending = None;
            return Err("deb-changed");
        }
        Ok(())
    }

    /// Authorization is requested only for the checked offer. The caller must
    /// observe dpkg's installed version before offering a restart.
    pub fn install(
        &mut self,
        action: &Available,
        github: bool,
        progress: impl FnMut(Stage),
    ) -> Result<(), &'static str> {
        self.apply_with(github, action, FILES, installed_status, |package, stamp| {
            let mut command = Command::new("/usr/bin/pkexec");
            command.args(["--disable-internal-agent", HELPER, "--apt"]);
            run(command, package, stamp, github, progress)
        })
    }

    #[cfg(test)]
    fn install_with(
        &mut self,
        action: &Available,
        files: [&str; 3],
        current: impl FnOnce() -> Result<String, Failure>,
        apply: impl FnOnce(&Offer, &str) -> Result<(), &'static str>,
    ) -> Result<(), &'static str> {
        self.apply_with(false, action, files, current, apply)
    }

    fn apply_with(
        &mut self,
        github: bool,
        action: &Available,
        files: [&str; 3],
        current: impl FnOnce() -> Result<String, Failure>,
        apply: impl FnOnce(&Offer, &str) -> Result<(), &'static str>,
    ) -> Result<(), &'static str> {
        let pending = self.pending.take();
        let Some(Pending::Apt { package, stamp, id }) = &pending else {
            self.pending = pending;
            return Err("deb-changed");
        };
        if action.version != package.version
            || action.id != *id
            || github != matches!(self.fallback, Some(Fallback::Download))
        {
            self.pending = pending;
            return Err("deb-changed");
        }
        // A system upgrade can finish after the card appeared. The helper
        // checks again after authorization for changes during the prompt.
        self.fallback = None;
        let current = current();
        if Setup::read(files).stamp().as_ref() != Some(stamp) {
            return Err("deb-changed");
        }
        let current = current.map_err(|reason| message(reason as i32))?;
        let version = configured_version(&current).map_err(|reason| message(reason as i32))?;
        if version >= Version::parse(&package.version).map_err(|_| INVALID_PACKAGE)? {
            return Ok(());
        }
        // A hold consumes the action whether detected here or by the helper.
        let result = require_install(&current)
            .map_err(|reason| message(reason as i32))
            .and_then(|()| apply(package, stamp));
        if !matches!(result, Ok(()) | Err(CONFIRM_INSTALL))
            && Setup::read(files).stamp().as_ref() != Some(stamp)
        {
            return Err("deb-changed");
        }
        if let Err(reason @ (super::INVALID_SIGNATURE | INVALID_PACKAGE)) = result {
            self.trust_error = Some(reason);
        }
        if !github {
            match result {
                Err("deb-archive-offline") => {
                    self.fallback = Some(Fallback::Download);
                    self.pending = pending;
                }
                Err("deb-index-unavailable") => {
                    self.fallback = Some(Fallback::Lookup(stamp.clone()))
                }
                Err(
                    "deb-network" | "deb-cancelled" | "deb-busy" | "deb-authorization"
                    | "deb-space",
                ) => self.pending = pending,
                _ => {}
            }
        }
        result
    }
}

fn check(command: &mut Command, github: bool) -> Result<Option<Offer>, &'static str> {
    let output = command
        .arg(if github { "--check-github" } else { "--check" })
        .stdin(Stdio::null())
        .output()
        .map_err(|_| "deb-unconfigured")?;
    if !output.status.success() {
        return Err(message(output.status.code().unwrap_or_default()));
    }
    if output.stdout.is_empty() {
        return Ok(None);
    }
    let line = std::str::from_utf8(&output.stdout)
        .ok()
        .and_then(|line| line.strip_suffix('\n'))
        .ok_or(INVALID_PACKAGE)?;
    Offer::parse(line).map(Some).map_err(|_| INVALID_PACKAGE)
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Stage {
    Checking,
    Downloading,
    Installing,
    Verifying,
}

fn run(
    mut command: Command,
    offer: &Offer,
    stamp: &str,
    github: bool,
    mut progress: impl FnMut(Stage),
) -> Result<(), &'static str> {
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|_| "deb-authorization")?;
    let sent = writeln!(
        child.stdin.take().expect("piped stdin"),
        "{}{} {} {stamp}",
        if github { "github " } else { "" },
        offer.version,
        offer.sha256
    );
    let mut archive_unavailable = false;
    let mut applied = false;
    for line in BufReader::new(child.stdout.take().expect("piped stdout")).lines() {
        match line.as_deref() {
            Ok("archive-unavailable") if !github => archive_unavailable = true,
            Ok("checking") => progress(Stage::Checking),
            Ok("downloading") => progress(Stage::Downloading),
            Ok("installing") => progress(Stage::Installing),
            Ok("verifying") => {
                // The helper emits this only after APT reports success.
                applied = true;
                progress(Stage::Verifying);
            }
            Ok(_) => continue,
            Err(_) => break,
        }
    }
    match child.wait() {
        Ok(result) if result.success() && sent.is_ok() => Ok(()),
        _ if applied => Err(CONFIRM_INSTALL),
        Ok(result) => match message(result.code().unwrap_or_default()) {
            "deb-network" | "deb-missing" if archive_unavailable => Err("deb-archive-offline"),
            reason => Err(reason),
        },
        Err(_) => Err("deb-unknown"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::INVALID_SIGNATURE;

    #[test]
    fn archive_configuration_requires_an_unambiguous_system_path() {
        let config = |script: &str| {
            let mut command = Command::new("/bin/sh");
            command.args(["-c", script]);
            read_lock_paths(command)
        };
        let ok = r#"echo "ARCHIVES='/custom archives/'"; echo "STATUS='/alternate/status'""#;
        let paths = config(ok).unwrap();
        assert_eq!(paths.archives, std::path::Path::new("/custom archives"));
        assert_eq!(paths.status, std::path::Path::new("/alternate/status"));
        assert!(config(r#"echo "ARCHIVES='/custom/'""#).is_err());
        for extra in ["exit 1", "echo warning >&2", "echo OVERRIDE=other"] {
            assert!(config(&format!("{ok}; {extra}")).is_err());
        }
    }

    #[test]
    fn unpacking_alone_does_not_block_the_desktop_installer() {
        let running = Version::new(1, 0, 9);
        let pending = "install ok unpacked amd64 1.0.10";
        assert!(!desktop_replaced(pending, &running));
        assert_eq!(installed_version(pending), Err(Failure::Interrupted));
        assert!(desktop_replaced(
            "install ok installed amd64 1.0.10",
            &running
        ));
    }

    #[test]
    fn only_a_configured_amd64_package_permits_installation() {
        assert_eq!(
            installed_version("install ok installed amd64 1.0.9"),
            Ok(Version::new(1, 0, 9))
        );
        assert_eq!(
            installed_version("hold ok installed amd64 1.0.9"),
            Err(Failure::Held)
        );
        for want in ["hold", "deinstall", "purge"] {
            let state = format!("{want} ok installed amd64 1.0.9");
            assert_eq!(configured_version(&state), Ok(Version::new(1, 0, 9)));
            assert!(installed_version(&state).is_err());
        }
        assert_eq!(
            configured_version("hold ok unpacked amd64 1.0.9"),
            Err(Failure::Interrupted)
        );
        for state in [
            "install ok unpacked amd64 1.0.9",
            "install reinstreq installed amd64 1.0.9",
            "install ok installed arm64 1.0.9",
        ] {
            assert_eq!(installed_version(state), Err(Failure::Interrupted));
        }
    }

    #[test]
    fn rolling_back_the_index_cannot_replace_the_original_archive() {
        with_setup(|files| {
            let mut client = Client::default();
            client.check_with(files, || Ok(Some(offer()))).unwrap();
            let next = Offer {
                version: "1.0.11".into(),
                sha256: "c".repeat(64),
            };
            client.check_with(files, || Ok(Some(next))).unwrap();
            let replacement = Offer {
                sha256: "b".repeat(64),
                ..offer()
            };
            assert_eq!(
                client.check_with(files, || Ok(Some(replacement))),
                Err(INVALID_PACKAGE)
            );
            assert!(client.pending.is_none());
            select(&mut client, files);
        });
    }

    #[test]
    fn removing_sources_during_a_failed_check_requires_reselection() {
        with_setup(|files| {
            let mut client = Client::default();
            assert_eq!(
                client.check_with(files, || {
                    for file in files {
                        std::fs::remove_file(file).unwrap();
                    }
                    Err("deb-apt")
                }),
                Err("deb-changed")
            );
            assert_eq!(client.guard_with("old", files), Err("deb-changed"));
            github(&mut client, files);
        });
    }

    #[test]
    fn an_external_upgrade_consumes_the_offer_without_authorization() {
        with_setup(|files| {
            let mut client = Client::default();
            for (want, patch) in [("install", 10), ("install", 11), ("hold", 10), ("hold", 11)] {
                let action = select(&mut client, files);
                assert_eq!(
                    client.install_with(
                        &action,
                        files,
                        || Ok(format!("{want} ok installed amd64 1.0.{patch}")),
                        |_, _| Err("deb-authorization")
                    ),
                    Ok(())
                );
                assert!(client.pending.is_none());
            }
        });
    }

    fn select(client: &mut Client, files: [&str; 3]) -> Available {
        let Check::Apt(Some(action)) = client.check_with(files, || Ok(Some(offer()))).unwrap()
        else {
            panic!()
        };
        assert_eq!(action.version, "1.0.10");
        action
    }

    #[test]
    fn old_actions_cannot_use_the_new_setup_after_a_recheck() {
        with_setup(|files| {
            let mut client = Client::default();
            let old = select(&mut client, files);
            assert_eq!(select(&mut client, files), old);
            std::fs::rename(files[2], format!("{}.old", files[2])).unwrap();
            std::fs::write(files[2], "replacement").unwrap();
            let new = select(&mut client, files);
            assert_ne!(old.id, new.id);
            assert_eq!(
                client.install_with(&old, files, previous, |_, _| panic!()),
                Err("deb-changed")
            );
            client
                .install_with(&new, files, previous, |_, _| Ok(()))
                .unwrap();
        });
    }

    #[test]
    fn apt_hold_requires_a_new_offer_before_authorization() {
        with_setup(|files| {
            let mut client = Client::default();
            let action = select(&mut client, files);
            assert_eq!(
                client.install_with(
                    &action,
                    files,
                    || Ok("hold ok installed amd64 1.0.9".into()),
                    |_, _| panic!()
                ),
                Err("deb-held")
            );
            let fresh = select(&mut client, files);
            assert_ne!(fresh.id, action.id);
            assert_eq!(
                client.install_with(&action, files, previous, |_, _| panic!()),
                Err("deb-changed")
            );
            client
                .install_with(&fresh, files, previous, |_, _| Ok(()))
                .unwrap();
        });
    }

    #[test]
    fn changed_setup_takes_precedence_over_a_dpkg_error() {
        with_setup(|files| {
            let mut client = Client::default();
            let action = select(&mut client, files);
            std::fs::remove_file(files[2]).unwrap();
            assert_eq!(
                client.install_with(&action, files, || Err(Failure::Held), |_, _| panic!()),
                Err("deb-changed")
            );
            assert!(client.pending.is_none());
        });
    }

    fn github(client: &mut Client, files: [&str; 3]) -> String {
        let Check::GitHub(id) = client.check_with(files, || panic!()).unwrap() else {
            panic!()
        };
        id
    }

    #[test]
    fn github_hold_blocks_an_offer_and_retires_a_downloaded_action() {
        with_setup(|files| {
            for file in files {
                std::fs::remove_file(file).unwrap();
            }
            let running = Version::new(1, 0, 9);
            let held = || Ok("hold ok installed amd64 1.0.9".to_owned());
            let mut client = Client::default();
            let first = github(&mut client, files);
            assert_eq!(
                client.guard_github_with(&first, &running, files, held),
                Err("deb-held")
            );
            let download = github(&mut client, files);
            assert_ne!(first, download);
            client
                .guard_github_with(&download, &running, files, previous)
                .unwrap();
            assert_eq!(
                client.guard_github_with(&download, &running, files, held),
                Err("deb-held")
            );
            assert_eq!(
                client.guard_github_with(&download, &running, files, previous),
                Err("deb-changed")
            );
            let fresh = github(&mut client, files);
            client
                .guard_github_with(&fresh, &running, files, previous)
                .unwrap();
        });
    }

    #[test]
    fn reconnecting_and_removing_apt_cannot_revive_a_github_action() {
        with_setup(|files| {
            let mut client = Client::default();
            for file in files {
                std::fs::remove_file(file).unwrap();
            }
            let old = github(&mut client, files);
            assert_eq!(github(&mut client, files), old);
            client.guard_with(&old, files).unwrap();
            for file in files {
                std::fs::write(file, "connected").unwrap();
            }
            select(&mut client, files);
            for file in files {
                std::fs::remove_file(file).unwrap();
            }
            let new = github(&mut client, files);
            assert_eq!(client.guard_with(&old, files), Err("deb-changed"));
            client.guard_with(&new, files).unwrap();
        });
    }

    #[test]
    fn applied_update_still_needs_confirmation_after_setup_changes() {
        for disconnect in [false, true] {
            with_setup(|files| {
                let mut client = Client::default();
                let action = select(&mut client, files);
                let result = client.install_with(&action, files, previous, |offer, stamp| {
                    if disconnect {
                        std::fs::remove_file(files[2]).unwrap();
                    }
                    let mut command = Command::new("/bin/sh");
                    command.args(["-c", "read -r request; echo verifying; exit 80"]);
                    run(command, offer, stamp, false, |stage| {
                        assert_eq!(stage, Stage::Verifying)
                    })
                });
                assert_eq!(result, Err("deb-confirm-install"));
                assert!(client.pending.is_none());
            });
        }
    }

    #[test]
    fn cancelled_authorization_only_keeps_an_unchanged_offer() {
        with_setup(|files| {
            let mut client = Client::default();
            let action = select(&mut client, files);
            assert_eq!(
                client.install_with(&action, files, previous, |_, _| {
                    std::fs::remove_file(files[2]).unwrap();
                    Err("deb-cancelled")
                }),
                Err("deb-changed")
            );
            assert!(client.pending.is_none());
        });
    }

    #[test]
    fn disconnecting_during_a_terminal_failure_requires_a_new_check() {
        with_setup(|files| {
            let mut client = Client::default();
            let action = select(&mut client, files);
            assert_eq!(
                client.install_with(&action, files, previous, |_, _| Err("deb-unconfigured")),
                Err("deb-unconfigured")
            );
            assert!(client.pending.is_none());
            let action = select(&mut client, files);
            assert_eq!(
                client.install_with(&action, files, previous, |_, _| {
                    for file in files {
                        std::fs::remove_file(file).unwrap();
                    }
                    Err("deb-unconfigured")
                }),
                Err("deb-changed")
            );
            assert!(client.pending.is_none());
            github(&mut client, files);
        });
    }

    fn previous() -> Result<String, Failure> {
        Ok("install ok installed amd64 1.0.9".into())
    }

    fn offer() -> Offer {
        Offer::parse(&format!("1.0.10 {}", "a".repeat(64))).unwrap()
    }

    fn with_setup(test: impl FnOnce([&str; 3])) {
        let dir = tempfile::tempdir().unwrap();
        let files = ["source", "key", "pin"].map(|name| dir.path().join(name));
        for file in &files {
            std::fs::write(file, "original").unwrap();
        }
        test(files.each_ref().map(|file| file.to_str().unwrap()));
    }

    #[test]
    fn only_a_fully_disconnected_machine_can_use_the_desktop_installer() {
        with_setup(|files| {
            let mut client = Client::default();
            assert_eq!(client.guard_with("old", files), Err("deb-changed"));
            let action = select(&mut client, files);
            for file in files {
                std::fs::remove_file(file).unwrap();
            }
            let mut id = github(&mut client, files);
            client.guard_with(&id, files).unwrap();
            assert_eq!(
                client.install_with(&action, files, previous, |_, _| panic!()),
                Err("deb-changed")
            );
            for file in files {
                std::os::unix::fs::symlink("missing", file).unwrap();
                assert_eq!(client.guard_with(&id, files), Err("deb-changed"));
                assert_eq!(
                    client.check_with(files, || Err("deb-unconfigured")),
                    Err("deb-unconfigured")
                );
                assert_eq!(
                    client.check_with(files, || Ok(Some(offer()))),
                    Err("deb-changed")
                );
                std::fs::remove_file(file).unwrap();
                assert_eq!(client.guard_with(&id, files), Err("deb-changed"));
                id = github(&mut client, files);
            }
        });
    }

    #[test]
    fn changed_setup_invalidates_both_the_check_and_the_install() {
        with_setup(|files| {
            let mut client = Client::default();
            for file in files {
                let replace = || {
                    std::fs::rename(file, format!("{file}.old")).unwrap();
                    std::fs::write(file, "replacement").unwrap();
                };
                assert_eq!(
                    client.check_with(files, || {
                        replace();
                        Ok(Some(offer()))
                    }),
                    Err("deb-changed")
                );
                let action = select(&mut client, files);
                replace();
                assert_eq!(
                    client.install_with(&action, files, previous, |_, _| panic!()),
                    Err("deb-changed")
                );
                assert_eq!(client.guard_with("old", files), Err("deb-changed"));
            }
        });
    }

    #[test]
    fn retry_reuses_the_checked_record_but_success_consumes_it() {
        with_setup(|files| {
            let mut client = Client::default();
            let mut action = select(&mut client, files);
            action.version = "1.0.11".into();
            assert_eq!(client.guard_with("old", files), Err("deb-changed"));
            assert_eq!(
                client.install_with(&action, files, previous, |_, _| panic!()),
                Err("deb-changed")
            );
            let action = select(&mut client, files);
            assert_eq!(
                client.install_with(&action, files, previous, |_, _| Err("deb-cancelled")),
                Err("deb-cancelled")
            );
            let offline = || Err("deb-network");
            assert_eq!(
                client.install_with(&action, files, previous, |_, _| offline()),
                offline()
            );
            assert_eq!(
                client.check_with(files, || Err("deb-network")),
                Err("deb-network")
            );
            client
                .install_with(&action, files, previous, |package, stamp| {
                    assert_eq!(package, &offer());
                    assert_eq!(stamp, Setup::read(files).stamp().unwrap());
                    Ok(())
                })
                .unwrap();
            assert_eq!(
                client.install_with(&action, files, previous, |_, _| panic!()),
                Err("deb-changed")
            );
        });
    }

    #[test]
    fn a_failed_check_never_enables_github_or_replaces_a_pinned_digest() {
        with_setup(|files| {
            let mut client = Client::default();
            for error in ["deb-apt", INVALID_SIGNATURE] {
                select(&mut client, files);
                assert_eq!(client.check_with(files, || Err(error)), Err(error));
                assert!(client.pending.is_none());
            }
            let action = select(&mut client, files);
            let changed = Offer {
                sha256: "b".repeat(64),
                ..offer()
            };
            for _ in 0..2 {
                assert_eq!(
                    client.check_with(files, || Ok(Some(changed.clone()))),
                    Err(INVALID_PACKAGE)
                );
                assert_eq!(
                    client.install_with(&action, files, previous, |_, _| panic!()),
                    Err("deb-changed")
                );
                assert_eq!(client.guard_with("old", files), Err("deb-changed"));
            }
            assert_eq!(client.check_with(files, || Ok(None)), Ok(Check::Apt(None)));
            assert_eq!(client.guard_with("old", files), Err("deb-changed"));
        });
    }

    #[test]
    fn only_one_complete_record_from_a_successful_check_is_actionable() {
        let query = |response: &str, code: u8| {
            check(
                Command::new("/bin/sh")
                    .args([
                        "-c",
                        r#"test "$1" = --check || exit 1; printf %s "$response"; exit "$code""#,
                        "helper",
                    ])
                    .env("response", response)
                    .env("code", code.to_string()),
                false,
            )
        };
        let line = format!("1.0.10 {}", offer().sha256);
        assert_eq!(query("", 0), Ok(None));
        assert_eq!(query(&format!("{line}\n"), 0), Ok(Some(offer())));
        assert_eq!(query(&format!("{line}\n"), 78), Err("deb-held"));
        assert_eq!(query(&line, 0), Err(INVALID_PACKAGE));
        assert_eq!(query(&format!("{line}\n{line}\n"), 0), Err(INVALID_PACKAGE));
    }

    #[test]
    fn only_a_stable_version_and_a_digest_can_cross_the_boundary() {
        for version in [
            "1",
            "1.0",
            "1.0.0-rc",
            "01.2.3",
            "-o",
            "1.0.1\n0.0.2",
            "../file",
        ] {
            assert!(Offer::parse(&format!("{version} {}", "a".repeat(64))).is_err());
        }
        for hash in [
            "a".repeat(63),
            "x".repeat(64),
            "../".repeat(22),
            "b".repeat(65),
        ] {
            assert!(Offer::parse(&format!("1.0.0 {hash}")).is_err());
        }
    }

    #[test]
    fn only_a_recorded_archive_failure_allows_one_explicit_retry() {
        for (code, error) in [(70, "deb-network"), (72, "deb-missing"), (78, "deb-held")] {
            for marked in [false, true] {
                with_setup(|files| {
                    let mut client = Client::default();
                    let action = select(&mut client, files);
                    assert_eq!(
                        client.apply_with(true, &action, files, previous, |_, _| panic!()),
                        Err("deb-changed")
                    );
                    let result = client.install_with(&action, files, previous, |package, stamp| {
                        let mut command = Command::new("/bin/sh");
                        let marker = if marked {
                            "echo archive-unavailable;"
                        } else {
                            ""
                        };
                        command.args(["-c", &format!("read -r request; {marker} exit {code}")]);
                        run(command, package, stamp, false, |_| panic!())
                    });
                    if marked && code != 78 {
                        assert_eq!(result, Err("deb-archive-offline"));
                        assert_eq!(
                            client.install_with(&action, files, previous, |_, _| panic!()),
                            Err("deb-changed")
                        );
                        assert_eq!(client.apply_with(true,&action,files,previous,|package,stamp|{
                            assert_eq!(package,&offer());
                            let mut command=Command::new("/bin/sh");
                            command.env("expected",format!("github {} {} {stamp}", package.version,package.sha256))
                                .args(["-c", r#"read -r record; test "$record" = "$expected" || exit 1; exit 126"#]);
                            run(command,package,stamp,true,|_|panic!())
                        }), Err("deb-cancelled"));
                    } else {
                        assert_eq!(result, Err(error));
                    }
                    assert_eq!(
                        client.apply_with(true, &action, files, previous, |_, _| panic!()),
                        Err("deb-changed")
                    );
                });
            }
        }
    }

    #[test]
    fn a_transport_failure_cannot_override_a_signature_error() {
        with_setup(|files| {
            let mut client = Client::default();
            let action = select(&mut client, files);
            let offline = || Err("deb-index-unavailable");
            assert_eq!(
                client.install_with(&action, files, previous, |_, _| Err(INVALID_SIGNATURE)),
                Err(INVALID_SIGNATURE)
            );
            assert_eq!(
                client.check_with(files, || Err("deb-held")),
                Err("deb-held")
            );
            assert_eq!(client.check_with(files, offline), Err(INVALID_SIGNATURE));
            assert_eq!(
                client.query_with(true, files, || panic!()),
                Err("deb-changed")
            );
            select(&mut client, files);
            assert_eq!(
                client.check_with(files, offline),
                Err("deb-index-unavailable")
            );
        });
    }

    #[test]
    fn a_successful_apt_check_without_an_update_clears_the_previous_error() {
        with_setup(|files| {
            let mut client = Client::default();
            let offline = || Err("deb-index-unavailable");
            assert_eq!(
                client.check_with(files, || Err(INVALID_SIGNATURE)),
                Err(INVALID_SIGNATURE)
            );
            assert_eq!(client.check_with(files, offline), Err(INVALID_SIGNATURE));
            assert_eq!(client.check_with(files, || Ok(None)), Ok(Check::Apt(None)));
            assert_eq!(
                client.check_with(files, offline),
                Err("deb-index-unavailable")
            );
            assert_eq!(
                client.query_with(true, files, || Ok(None)),
                Ok(Check::Apt(None))
            );
        });
    }

    #[test]
    fn only_a_current_apt_offer_limits_the_github_version() {
        with_setup(|files| {
            let old = || {
                Ok(Some(Offer {
                    version: "1.0.9".into(),
                    ..offer()
                }))
            };
            let latest = || Ok(Some(offer()));
            let offline = || Err("deb-index-unavailable");
            let lookup = |client: &mut Client| {
                assert_eq!(
                    client.check_with(files, offline),
                    Err("deb-index-unavailable")
                );
                client.query_with(true, files, latest)
            };
            // Cached system lists alone do not constitute an offer from the app.
            let mut client = Client::default();
            assert!(matches!(lookup(&mut client), Ok(Check::Apt(Some(_)))));
            client.check_with(files, old).unwrap();
            for _ in 0..2 {
                assert_eq!(lookup(&mut client), Err("deb-changed"));
                assert!(client.pending.is_none());
            }
            select(&mut client, files);
            assert!(matches!(lookup(&mut client), Ok(Check::Apt(Some(_)))));
            client.check_with(files, old).unwrap();
            client.check_with(files, || Ok(None)).unwrap();
            assert!(matches!(lookup(&mut client), Ok(Check::Apt(Some(_)))));
            client.check_with(files, old).unwrap();
            let replacement = std::path::Path::new(files[0]).with_extension("new");
            std::fs::write(&replacement, "new").unwrap();
            std::fs::rename(replacement, files[0]).unwrap();
            assert!(matches!(lookup(&mut client), Ok(Check::Apt(Some(_)))));
        });
    }

    #[test]
    fn a_corrected_release_can_be_checked_during_the_same_outage() {
        with_setup(|files| {
            let mut client = Client::default();
            select(&mut client, files);
            let offline = || Err("deb-index-unavailable");
            assert_eq!(
                client.check_with(files, offline),
                Err("deb-index-unavailable")
            );
            assert_eq!(
                client.query_with(true, files, || Err("deb-manifest")),
                Err("deb-manifest")
            );
            assert_eq!(
                client.query_with(true, files, || panic!()),
                Err("deb-changed")
            );
            assert_eq!(
                client.check_with(files, offline),
                Err("deb-index-unavailable")
            );
            assert!(matches!(
                client.query_with(true, files, || Ok(Some(offer()))),
                Ok(Check::Apt(Some(_)))
            ));
        });
    }

    #[test]
    fn github_metadata_cannot_pin_the_digest_after_apt_recovers() {
        with_setup(|files| {
            let mut client = Client::default();
            let github = Offer {
                sha256: "b".repeat(64),
                ..offer()
            };
            assert_eq!(
                client.check_with(files, || Err("deb-index-unavailable")),
                Err("deb-index-unavailable")
            );
            let Check::Apt(Some(temporary)) = client
                .query_with(true, files, || Ok(Some(github.clone())))
                .unwrap()
            else {
                panic!()
            };
            assert!(
                matches!(&client.pending, Some(Pending::Apt {package,..}) if package == &github)
            );
            let signed = select(&mut client, files);
            assert_ne!(temporary, signed);
            assert_eq!(
                client.apply_with(true, &temporary, files, previous, |_, _| panic!()),
                Err("deb-changed")
            );
            client
                .install_with(&signed, files, previous, |package, _| {
                    assert_eq!(package, &offer());
                    Ok(())
                })
                .unwrap();
        });
    }

    #[test]
    fn github_lookup_requires_an_unchanged_offline_setup_and_the_same_digest() {
        with_setup(|files| {
            let mut client = Client::default();
            let original = select(&mut client, files);
            let offline = || Err("deb-index-unavailable");
            let lookup = || Ok(Some(offer()));
            assert_eq!(
                client.query_with(true, files, || panic!()),
                Err("deb-changed")
            );
            assert_eq!(
                client.check_with(files, offline),
                Err("deb-index-unavailable")
            );
            // Replace the inode even if both changes share a filesystem clock tick.
            let replacement = std::path::Path::new(files[0]).with_extension("new");
            std::fs::write(&replacement, "new").unwrap();
            std::fs::rename(replacement, files[0]).unwrap();
            assert_eq!(
                client.query_with(true, files, || panic!()),
                Err("deb-changed")
            );
            assert_eq!(
                client.check_with(files, offline),
                Err("deb-index-unavailable")
            );
            assert_eq!(
                client.query_with(true, files, || Ok(Some(Offer {
                    sha256: "b".repeat(64),
                    ..offer()
                }))),
                Err(INVALID_PACKAGE)
            );
            assert_eq!(
                client.query_with(true, files, || panic!()),
                Err("deb-changed")
            );
            assert_eq!(client.check_with(files, offline), Err(INVALID_PACKAGE));
            assert_eq!(
                client.query_with(true, files, || panic!()),
                Err("deb-changed")
            );
            let normal = select(&mut client, files);
            assert_eq!(
                client.install_with(&normal, files, previous, |_, _| Err(
                    "deb-index-unavailable"
                )),
                Err("deb-index-unavailable")
            );
            let Check::Apt(Some(one_shot)) = client.query_with(true, files, lookup).unwrap() else {
                panic!()
            };
            assert_ne!(one_shot, original);
            assert_eq!(
                client.install_with(&one_shot, files, previous, |_, _| panic!()),
                Err("deb-changed")
            );
            let fresh = select(&mut client, files);
            assert_ne!(one_shot, fresh);
            assert_eq!(
                client.apply_with(true, &one_shot, files, previous, |_, _| panic!()),
                Err("deb-changed")
            );
            client
                .install_with(&fresh, files, previous, |_, _| Ok(()))
                .unwrap();
        });
    }

    #[test]
    fn progress_and_failures_are_distinct_from_the_authorization_prompt() {
        let offer = Offer::parse(&format!("1.0.10 {}", "a".repeat(64))).unwrap();
        let mut stages = Vec::new();
        let mut command = Command::new("/bin/sh");
        command.env("expected_hash", &offer.sha256).args([
            "-c",
            r#"read -r v sha stamp
            test "$v" = 1.0.10 && test "$sha" = "$expected_hash" && test "$stamp" = expected || exit 1
            printf '%s\n' checking downloading installing verifying"#,
        ]);
        run(command, &offer, "expected", false, |s| stages.push(s)).unwrap();
        use Stage::*;
        assert_eq!(stages, [Checking, Downloading, Installing, Verifying]);
        for (code, expected) in [
            (126, "deb-cancelled"),
            (127, "deb-authorization"),
            (77, "deb-unconfigured"),
            (78, "deb-held"),
            (79, "deb-changed"),
            (80, "deb-unknown"),
            (82, "deb-index-unavailable"),
        ] {
            let mut command = Command::new("/bin/sh");
            command.args(["-c", &format!("exit {code}")]);
            assert_eq!(
                run(command, &offer, "expected", false, |_| panic!()),
                Err(expected)
            );
        }
    }
}
