//! Recheck the selected release and install it from a private APT cache.
use super::*;
use std::{
    fs::File,
    io::{BufRead, Read},
    os::unix::fs::{OpenOptionsExt, symlink},
    path::PathBuf,
};
use ummka_install_deb::{apt::setup_stamp, signature::verify};

fn require_clean_dpkg() -> Result<(), Failure> {
    if !output(system_command("/usr/bin/dpkg").arg("--audit"))?.is_empty() {
        return Err(Failure::Interrupted);
    }
    Ok(())
}

fn lock_archives() -> Result<File, Failure> {
    use rustix::fs::{FlockOperation, OFlags, fcntl_lock};
    let dir = ummka_install_deb::apt::lock_paths()?.archives;
    // A minimal Debian system can have an empty /var/cache/apt.
    fs::create_dir_all(&dir)?;
    let file = File::options()
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o640)
        .custom_flags(OFlags::NOFOLLOW.bits() as i32)
        .open(dir.join("lock"))?;
    fcntl_lock(&file, FlockOperation::NonBlockingLockExclusive).map_err(|e| match e {
        rustix::io::Errno::ACCESS | rustix::io::Errno::AGAIN => Failure::Busy,
        _ => Failure::Apt,
    })?;
    Ok(file)
}

fn transaction(host: &str, cache: &Path, mode: &str, local: Option<&Path>) -> Command {
    let mut command = private_cache("/usr/bin/apt-get", &cache.join("lists"));
    // APT omits cached files from --print-uris. Keep the plan complete so
    // we still verify the hashes of dependencies already in the real cache.
    let archives = if mode == "--print-uris" {
        cache.join("plan")
    } else {
        cache.to_owned()
    };
    command.arg("-c").arg(cache.join("dependencies.conf"));
    command.args([
        "-y",
        "--no-remove",
        "--no-install-recommends",
        "--no-install-suggests",
        "--no-allow-downgrades",
        "--no-allow-change-held-packages",
        "--no-allow-unauthenticated",
        "-o",
        "APT::Get::Force-Yes=false",
        "-o",
        "APT::Get::ReInstall=false",
        "-o",
        "APT::Update=false",
        "-o",
        "APT::Get::AutomaticRemove=false",
        "-o",
        "APT::Get::Fix-Policy-Broken=false",
        "-o",
        "APT::Get::Fix-Broken=false",
        "-o",
        "Acquire::Retries=0",
        "-o",
        "DPkg::Use-Pty=0",
        "-o",
        "DPkg::Lock::Timeout=10",
        "-o",
        &format!("Dir::Cache::archives={}", archives.display()),
    ]);
    no_redirects(&mut command, host);
    if mode == "--print-uris" {
        command.args(["-o", "Acquire::ForceHash=SHA256"]);
    }
    if mode == "--no-download" {
        command.args(["-o", CHECK_ARCHIVE]);
    }
    command.args([mode, "install", "--only-upgrade", "--"]);
    // Let APT select the candidate under its own policy for each pass.
    // The URI and dpkg hook still require the exact verified archive.
    command.arg(local.unwrap_or(Path::new("ummka:amd64")));
    command
}

fn protect(
    package: &Package,
    cache: &Path,
    key: &str,
) -> Result<(tempfile::TempDir, PathBuf), Failure> {
    let version = &package.offer.version;
    let archive = cache.join(format!("ummka_{version}_amd64.deb"));
    let metadata = fs::symlink_metadata(&archive)?;
    if !metadata.is_file()
        || metadata.uid() != 0
        || metadata.nlink() != 1
        || metadata.mode() & 0o022 != 0
        || metadata.len() > MAX_DEB
    {
        return Err(Failure::InvalidPackage);
    }
    let private = tempfile::Builder::new()
        .permissions(Permissions::from_mode(0o700))
        .tempdir_in("/var/tmp")?;
    let path = private.path().join("ummka.deb");
    fs::rename(&archive, &path)?;
    fs::set_permissions(&path, Permissions::from_mode(0o600))?;
    let digest = output(system_command("/usr/bin/sha256sum").arg(&path))?;
    if digest.split_whitespace().next() != Some(&package.offer.sha256) {
        return Err(Failure::InvalidSignature);
    }
    verify(&mut File::open(&path)?, key, &package.signature, version)?;
    check_package(&path, version)?;
    symlink(&path, &archive)?;
    Ok((private, path))
}

fn match_offer(actual: &Offer, offered: &Offer) -> Result<(), Failure> {
    if actual.version != offered.version {
        return Err(Failure::Changed);
    }
    if actual.sha256 != offered.sha256 {
        return Err(Failure::InvalidPackage);
    }
    Ok(())
}

fn check_package(path: &Path, version: &str) -> Result<(), Failure> {
    let output = system_command("/usr/bin/dpkg-deb")
        .arg("-f")
        .arg(path)
        .args(["Package", "Version", "Architecture"])
        .output()?;
    if !output.status.success()
        || output.stdout
            != format!("Package: ummka\nVersion: {version}\nArchitecture: amd64\n").as_bytes()
    {
        return Err(Failure::InvalidPackage);
    }
    Ok(())
}

// Capture the same device, inode and nanosecond ctime fields as setup_stamp.
// The caller checks the approved stamp again after this snapshot.
fn bind_setup(command: &mut Command, files: [&Path; 3]) -> Result<(), Failure> {
    let snapshot = output(
        system_command("/usr/bin/stat")
            .env("TZ", "UTC0")
            .args(["-c", "%d:%i:%z"])
            .args(files),
    )
    .map_err(|_| Failure::Changed)?;
    command
        .env("UMMKA_SOURCE", files[0])
        .env("UMMKA_KEY", files[1])
        .env("UMMKA_PIN", files[2])
        .env("UMMKA_SETUP", snapshot.trim_end());
    Ok(())
}

// APT passes one filename per line before it invokes dpkg. Check both the
// selected path and its target. Keep all paths out of the shell program.
const CHECK_ARCHIVE: &str = concat!(
    "DPkg::Pre-Install-Pkgs::=",
    // APT now owns the frontend lock. A direct dpkg operation could have
    // left pending packages while we waited for that lock.
    r#"pending=$(/usr/bin/dpkg --audit) && test -z "$pending" || "#,
    r#"{ echo 'Ummka: pending packages' >&2; exit 1; }; "#,
    r#"setup=$(TZ=UTC0 LC_ALL=C /usr/bin/stat -c '%d:%i:%z' "$UMMKA_SOURCE" "$UMMKA_KEY" "$UMMKA_PIN") && "#,
    r#"test "$setup" = "$UMMKA_SETUP" || { echo 'Ummka: setup changed' >&2; exit 1; }; "#,
    r#"test "$UMMKA_ARCHIVE" -ef "$UMMKA_DEB" && "#,
    r#"/usr/bin/grep -Fx -- "$UMMKA_ARCHIVE" >/dev/null || "#,
    r#"{ echo 'Ummka: unexpected DEB' >&2; exit 1; }"#,
);

// APT names cached archives package_version_arch.deb and escapes epoch colons.
fn dependency_selector(name: &str) -> Result<String, Failure> {
    let invalid = Failure::Dependencies;
    let mut fields = name.strip_suffix(".deb").ok_or(invalid)?.split('_');
    let package = fields.next().ok_or(invalid)?;
    let version = fields
        .next()
        .ok_or(invalid)?
        .replace("%3a", ":")
        .replace("%3A", ":");
    let arch = fields.next().ok_or(invalid)?;
    if fields.next().is_some()
        || package == "ummka"
        || !package.starts_with(|c: char| c.is_ascii_alphanumeric())
        || !package
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"+.-".contains(&c))
        || !version.starts_with(|c: char| c.is_ascii_digit())
        || !version
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"+.~-:".contains(&c))
        || arch.is_empty()
        || !arch.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
    {
        return Err(invalid);
    }
    Ok(format!("{package}:{arch}={version}"))
}

// APT may use a file: mirror in place even when the plan named another
// mirror. Ask APT to stage only missing dependencies from the same lists.
fn stage_dependencies(plan: &str, cache: &Path, ummka: &str) -> Result<(), Failure> {
    for line in plan.lines().filter(|l| l.starts_with('\'')) {
        let (uri, fields) = line.rsplit_once("' ").ok_or(Failure::Dependencies)?;
        if uri.strip_prefix('\'') == Some(ummka) {
            continue;
        }
        let mut fields = fields.split_whitespace();
        let name = fields
            .next()
            .filter(|s| !s.contains('/') && s.ends_with(".deb"))
            .ok_or(Failure::Dependencies)?;
        let archive = cache.join(name);
        if !archive.try_exists()? {
            let partial = cache.join("partial");
            let mut download = private_cache("/usr/bin/apt-get", &cache.join("lists"));
            download
                .current_dir(&partial)
                .args([
                    "-o",
                    "APT::Update=false",
                    "--no-allow-unauthenticated",
                    "download",
                    "--",
                ])
                .arg(dependency_selector(name)?);
            run_apt(download, None).map_err(|reason| match reason {
                Failure::Network | Failure::Missing => Failure::Dependencies,
                other => other,
            })?;
            fs::rename(partial.join(name), &archive)?;
        }
        let metadata = fs::symlink_metadata(&archive)?;
        if !metadata.is_file()
            || metadata.nlink() != 1
            || metadata.uid() != 0
            || metadata.mode() & 0o022 != 0
        {
            return Err(Failure::InvalidPackage);
        }
        let hash = fields
            .nth(1)
            .and_then(|s| s.strip_prefix("SHA256:"))
            .ok_or(Failure::InvalidSignature)?;
        let digest = output(system_command("/usr/bin/sha256sum").arg(&archive))?;
        if digest.split_whitespace().next() != Some(hash) {
            return Err(Failure::InvalidSignature);
        }
    }
    Ok(())
}

pub(crate) fn update(
    input: impl BufRead,
    key: &str,
    progress: impl Fn(&str),
) -> Result<(), Failure> {
    let mut request = String::new();
    // At most 64 version bytes, 64 digest digits and 192 file stamp digits.
    input.take(331).read_line(&mut request)?;
    let (record, stamp) = request
        .strip_suffix('\n')
        .and_then(|line| line.rsplit_once(' '))
        .ok_or(Failure::InvalidPackage)?;
    let github = record.starts_with("github ");
    let offered = Offer::parse(record.strip_prefix("github ").unwrap_or(record))?;
    let unchanged = || {
        if setup_stamp().as_deref() == Some(stamp) {
            Ok(())
        } else {
            Err(Failure::Changed)
        }
    };
    let next = Version::parse(&offered.version).map_err(|_| Failure::InvalidPackage)?;
    let lock = File::options()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .open("/run/ummka-apt.lock")?;
    lock.try_lock().map_err(|_| Failure::Busy)?;
    // Only a failed transfer of this exact package authorizes a retry
    // against a live index. Consume it before checking any new transaction.
    use std::os::unix::fs::FileExt;
    let uid = std::env::var("PKEXEC_UID").unwrap_or_else(|_| "0".into());
    let binding = format!("{uid} {stamp} {next} {}", offered.sha256);
    let mut previous = vec![0; binding.len()];
    let retry = github
        && lock.metadata()?.len() == binding.len() as u64
        && lock.read_exact_at(&mut previous, 0).is_ok()
        && previous == binding.as_bytes();
    lock.set_len(0)?;
    progress("checking");
    if installed()? >= next {
        return Ok(());
    }
    unchanged()?;
    require_clean_dpkg()?;
    let _archives = lock_archives()?;
    // _apt must traverse this directory. No other user can create entries.
    let private = tempfile::Builder::new()
        .permissions(Permissions::from_mode(0o711))
        .tempdir_in("/var/tmp")?;
    let cache = private.path();
    fs::set_permissions(cache, Permissions::from_mode(0o711))?;
    let (url, host) = source(false)?;
    let mut local = false;
    let package = match refresh(cache, &url, &host, &progress) {
        Ok(Some(package)) => {
            match_offer(&package.offer, &offered)?;
            if github && !retry {
                return Err(Failure::Changed);
            }
            package
        }
        Ok(None) if installed()? >= next => return Ok(()),
        Ok(None) => return Err(Failure::Changed),
        Err(Failure::IndexUnavailable) if github => {
            source(true)?;
            local = offline_policy(cache, &url, &offered)?;
            unchanged()?;
            match_offer(&github::latest(cache)?, &offered)?;
            Package {
                signature: github::signature(cache, &offered.version)?,
                offer: offered.clone(),
            }
        }
        Err(reason) => return Err(reason),
    };
    unchanged()?;
    if installed()? >= next {
        return Ok(());
    }
    let archive = cache.join(format!("ummka_{next}_amd64.deb"));
    let protected = if github {
        // No apt-get --download-only pass creates the dependency staging area.
        let partial = cache.join("partial");
        fs::create_dir(&partial)?;
        if !system_command("/usr/bin/chown")
            .arg("_apt")
            .arg(&partial)
            .status()?
            .success()
        {
            return Err(Failure::Permission);
        }
        progress("downloading");
        github::archive(cache, &offered.version)?;
        Some(protect(&package, cache, key)?)
    } else {
        None
    };
    fs::write(
        cache.join("dependencies.conf"),
        "#clear APT::Install-Recommends-Sections;\n",
    )?;
    let command = |mode| transaction(&host, cache, mode, local.then_some(archive.as_path()));
    fs::create_dir(cache.join("plan"))?;
    let uri = if local {
        format!("'file:{}'", archive.canonicalize()?.display())
    } else {
        format!("'{url}/pool/main/ummka_{next}_amd64.deb'")
    };
    let candidate = || {
        if local {
            // Preferences can change while the archive and dependencies transfer.
            if !offline_candidate(cache, &url, &offered)? {
                return Err(Failure::Changed);
            }
            Ok(())
        } else {
            check_candidate(&cache.join("lists"), &url, &offered.version)
        }
    };
    let current_plan = || -> Result<Option<String>, Failure> {
        let plan = command("--print-uris").output()?;
        if installed()? >= next {
            return Ok(None);
        }
        if !plan.status.success() {
            candidate()?;
            return Err(read_apt_errors(plan.stderr.as_slice(), None)?);
        }
        let plan = String::from_utf8(plan.stdout).map_err(|_| Failure::InvalidPackage)?;
        if plan.lines().any(|line| line.starts_with("'cdrom:")) {
            return Err(Failure::Dependencies);
        }
        if !plan
            .lines()
            .any(|l| l.split_whitespace().next() == Some(&uri))
        {
            candidate()?;
            return Err(Failure::InvalidPackage);
        }
        unchanged()?;
        Ok(Some(plan))
    };
    #[cfg(test)]
    progress("planning");
    if current_plan()?.is_none() {
        return Ok(());
    }
    if !github {
        progress("downloading");
        let fetched = run_apt(command("--download-only"), Some(uri.trim_matches('\'')));
        if matches!(fetched, Err(Failure::Network | Failure::Missing)) {
            unchanged()?;
            lock.write_all_at(binding.as_bytes(), 0)?;
            progress("archive-unavailable");
        }
        fetched?;
    }
    // Direct dpkg transactions can satisfy dependencies without taking
    // the APT archive lock. Recompute the plan from the same signed lists.
    let Some(plan) = current_plan()? else {
        return Ok(());
    };
    #[cfg(test)]
    progress("staging");
    stage_dependencies(&plan, cache, uri.trim_matches('\''))?;
    let (_private, path) = match protected {
        Some(verified) => verified,
        None => protect(&package, cache, key)?,
    };
    // Reuse the verified inode and the already acquired dependencies. Refuse a
    // different archive or a second transfer even if the source order changed.
    let candidate = candidate();
    if installed()? >= next {
        return Ok(());
    }
    candidate?;
    let mut apply = command("--no-download");
    bind_setup(&mut apply, [SOURCE, KEY, PIN].map(Path::new))?;
    apply.env("UMMKA_DEB", &path).env("UMMKA_ARCHIVE", &archive);
    require_clean_dpkg()?;
    unchanged()?;
    progress("installing");
    run_apt(apply, None)?;
    progress("verifying");
    if installed().is_ok_and(|v| v >= next) {
        Ok(())
    } else {
        Err(Failure::Unknown)
    }
}

// Preserve Retry only for unambiguous transport failures. Limit diagnostics
// in memory, drain the rest and never log package URLs.
pub(super) fn refresh_index(mut command: Command) -> Result<(), Failure> {
    let mut child = command
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()?;
    let mut stderr = child.stderr.take().expect("piped stderr");
    let mut bytes = Vec::new();
    let read = stderr.by_ref().take(16384).read_to_end(&mut bytes);
    let rest = io::copy(&mut stderr, &mut io::sink());
    drop(stderr);
    if child.wait()?.success() {
        return Ok(());
    }
    if read.is_err() || rest? != 0 {
        return Err(Failure::Apt);
    }
    let mut space = false;
    let mut network = false;
    let mut unsigned = false;
    let mut fetch_failed = false;
    let mut other = false;
    for line in String::from_utf8_lossy(&bytes).lines() {
        fetch_failed |= line.starts_with("E: Failed to fetch ");
        match apt_reason(line) {
            // APT also appends this summary after a 503 or a rejected
            // redirect. No package action survives a failed refresh.
            Failure::InvalidSignature
                if line.starts_with("E: The repository '")
                    && line.ends_with(" InRelease' is not signed.") =>
            {
                unsigned = true
            }
            Failure::InvalidSignature => return Err(Failure::InvalidSignature),
            Failure::Space => space = true,
            Failure::Network => network = true,
            _ if line.starts_with("E: Some index files failed to download.") => (),
            _ => other = true,
        }
    }
    Err(if space {
        Failure::Space
    } else if network && !other {
        Failure::IndexUnavailable
    } else if unsigned && !fetch_failed {
        Failure::InvalidSignature
    } else {
        Failure::Apt
    })
}

pub(super) fn run_apt(mut command: Command, approved: Option<&str>) -> Result<(), Failure> {
    let mut child = command
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()?;
    let reason = read_apt_errors(
        io::BufReader::new(child.stderr.take().expect("piped stderr")),
        approved,
    );
    if child.wait()?.success() {
        Ok(())
    } else {
        Err(reason?)
    }
}

// Drain stderr without printing URLs or package output.
fn read_apt_errors(mut stderr: impl BufRead, approved: Option<&str>) -> io::Result<Failure> {
    let mut line = Vec::new();
    let mut reason = Failure::Apt;
    loop {
        line.clear();
        if stderr.by_ref().take(8192).read_until(b'\n', &mut line)? == 0 {
            return Ok(reason);
        }
        if !line.ends_with(b"\n") {
            stderr.skip_until(b'\n')?;
        }
        let line = String::from_utf8_lossy(&line);
        let mut next = apt_reason(&line);
        if let (Some(uri), Some(fetch)) = (approved, line.strip_prefix("E: Failed to fetch "))
            && fetch.split_whitespace().next() != Some(uri)
            && !matches!(next, Failure::Space | Failure::InvalidSignature)
        {
            next = Failure::Dependencies;
        }
        if next == Failure::Dependencies && matches!(reason, Failure::Network | Failure::Missing) {
            reason = next;
        }
        // APT often ends with a generic summary of an earlier, specific error.
        if reason == Failure::Apt || matches!(next, Failure::Space | Failure::InvalidSignature) {
            reason = next;
        }
    }
}

fn apt_reason(line: &str) -> Failure {
    if line.contains("Hash Sum mismatch")
        || line.contains("File has unexpected size")
        || line.contains("is not valid yet")
        || line.contains("not signed")
        || line.contains("is expired")
        || line.contains("signatures couldn't be verified")
        || line.contains("signature verification failed")
        || line.contains("Clearsigned file isn't valid")
        || line.contains("into data and signature failed")
        || line.contains("At least one invalid signature")
    {
        return Failure::InvalidSignature;
    }
    if line.contains("No space left on device")
        || line.contains("not enough free space")
        || line.contains("don't have enough free space")
    {
        return Failure::Space;
    }
    if line.trim_end() == "Ummka: setup changed" {
        return Failure::Changed;
    }
    if line.trim_end() == "Ummka: pending packages" {
        return Failure::Interrupted;
    }
    if line.trim_end() == "Ummka: unexpected DEB" {
        return Failure::InvalidPackage;
    }
    let Some(error) = line.strip_prefix("E: ") else {
        return Failure::Apt;
    };
    if error.contains("Permission denied") {
        Failure::Permission
    } else if error.starts_with("Could not get lock ")
        || error.starts_with("Unable to acquire the dpkg frontend lock ")
    {
        Failure::Busy
    } else if error.starts_with("dpkg was interrupted") {
        Failure::Interrupted
    } else if error.starts_with("Sub-process /usr/bin/dpkg returned an error code") {
        Failure::Dpkg
    } else if error.starts_with("Unmet dependencies")
        || error.contains("unmet dependencies")
        || error.contains("held broken packages")
        || error.starts_with("Unable to satisfy dependencies")
    {
        Failure::Dependencies
    } else if error.contains("downgraded") || error.contains("remove is disabled") {
        Failure::Conflict
    } else if let Some(fetch) = error.strip_prefix("Failed to fetch ") {
        // The first field is the URL. A failed download can also be a bad hash,
        // a server-side error or a stale package index.
        let detail = fetch.split_once(' ').map_or("", |(_, s)| s.trim_start());
        // A CONNECT refusal describes the proxy, not the package.
        let status = match detail.strip_prefix("Invalid response from proxy: ") {
            Some(response) => {
                let mut fields = response.split_whitespace();
                match fields.next() {
                    Some("HTTP/1.0" | "HTTP/1.1") => fields.next(),
                    _ => None,
                }
            }
            None => detail.split_whitespace().next(),
        };
        if detail.starts_with("404 ") {
            Failure::Missing
        } else if matches!(status, Some("408" | "429" | "500" | "502" | "503" | "504"))
            || [
                "Could not resolve",
                "Temporary failure resolving",
                "Could not connect",
                "Unable to connect",
                "Connection timed out",
                "Connection failed",
                "Error reading from server",
                "Reading from proxy failed",
                "Writing to proxy failed",
                "Could not handshake: The TLS connection was non-properly terminated.",
                "SSL connection failed: error:0A000126:SSL routines::unexpected eof while reading",
                "Network is unreachable",
            ]
            .iter()
            .any(|message| detail.starts_with(message))
        {
            Failure::Network
        } else {
            Failure::Apt
        }
    } else {
        Failure::Apt
    }
}

#[cfg(test)]
mod tests;
