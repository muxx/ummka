//! Read only the opt-in source. Never fall back to stale system lists.
use super::*;
use semver::Version;
use std::{collections::BTreeMap, os::unix::fs::MetadataExt};

mod github;
pub(super) mod install;

use ummka_install_deb::apt::{KEY, Offer, PIN, SOURCE, installed};

fn trusted_file(name: &str) -> Result<(), Failure> {
    for entry in Path::new(name).ancestors() {
        let metadata = fs::symlink_metadata(entry).map_err(|e| match e.kind() {
            io::ErrorKind::NotFound => Failure::Unconfigured,
            io::ErrorKind::PermissionDenied => Failure::UnsafePermissions,
            _ => Failure::Permission,
        })?;
        if metadata.is_symlink() || (entry == Path::new(name) && !metadata.is_file()) {
            return Err(Failure::InvalidPackage);
        }
        if metadata.uid() != 0
            || metadata.mode() & 0o022 != 0
            || (metadata.is_file() && metadata.mode() & 0o004 == 0)
        {
            return Err(Failure::UnsafePermissions);
        }
    }
    Ok(())
}

fn https_host(url: &str) -> Option<&str> {
    let (host, path) = url.strip_prefix("https://")?.split_once('/')?;
    let valid_path = path.split('/').all(|segment| {
        !segment.is_empty()
            && segment != "."
            && segment
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b".-_".contains(&b))
    });
    (!host.is_empty()
        && !host.starts_with('.')
        && !host.ends_with('.')
        && host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".-".contains(&b))
        && valid_path
        && url.ends_with("/apt")
        && !url.contains(".."))
    .then_some(host)
}

fn source(require_checksum: bool) -> Result<(String, String), Failure> {
    for name in [SOURCE, KEY, PIN] {
        trusted_file(name)?;
    }
    // Only the explicit opt-in files are supported. Reject extra stanzas,
    // extra options (including Trusted) and any other signing key path.
    let read = |file: &str| {
        fs::read_to_string(file).map_err(|e| match e.kind() {
            io::ErrorKind::InvalidData => Failure::InvalidPackage,
            io::ErrorKind::PermissionDenied => Failure::UnsafePermissions,
            _ => Failure::from(e),
        })
    };
    let file = read(SOURCE)?;
    let url = file
        .lines()
        .nth(1)
        .and_then(|l| l.strip_prefix("URIs: "))
        .ok_or(Failure::InvalidPackage)?;
    let host = https_host(url);
    #[cfg(test)]
    let host = host.or_else(|| (url == "http://127.0.0.1:17829/apt").then_some("127.0.0.1"));
    let host = host.ok_or(Failure::InvalidPackage)?;
    let expected = format!(
        "Types: deb\nURIs: {url}\nSuites: ummka-stable\nComponents: main\nArchitectures: amd64\nSigned-By: {KEY}\n"
    );
    let pin = format!(
        "Package: ummka:amd64\nPin: origin \"{host}\"\nPin-Priority: 500\n\nPackage: ummka:amd64\nPin: version *\nPin-Priority: -1\n\nPackage: *\nPin: origin \"{host}\"\nPin-Priority: -1\n"
    );
    let extra = file
        .strip_prefix(&expected)
        .ok_or(Failure::InvalidPackage)?;
    if read(PIN)? != pin {
        return Err(Failure::InvalidPackage);
    }
    // Older configurations lack the key checksum. APT still has to verify a fresh index.
    if fs::metadata(KEY)?.len() == 0 {
        return Err(Failure::InvalidSignature);
    }
    if require_checksum && extra.is_empty() {
        return Err(Failure::Unconfigured);
    }
    if !extra.is_empty() {
        let digest = extra
            .strip_prefix("X-Ummka-Key-SHA256: ")
            .and_then(|line| line.strip_suffix('\n'))
            .filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
            .ok_or(Failure::InvalidPackage)?;
        let actual = output(system_command("/usr/bin/sha256sum").arg(KEY))?;
        if actual.split_whitespace().next() != Some(digest) {
            return Err(Failure::InvalidSignature);
        }
    }
    Ok((url.into(), host.into()))
}

fn output(command: &mut Command) -> Result<String, Failure> {
    let output = command.output()?;
    if !output.status.success() {
        return Err(Failure::Apt);
    }
    String::from_utf8(output.stdout).map_err(|_| Failure::InvalidPackage)
}

fn private_cache(program: &str, lists: &Path) -> Command {
    let mut command = system_command(program);
    command.args([
        "-o",
        "APT::Cache::Generate=true",
        "-o",
        "Dir::Cache::pkgcache=",
        "-o",
        "Dir::Cache::srcpkgcache=",
        "-o",
        &format!("Dir::State::lists={}", lists.display()),
    ]);
    command
}

fn scoped(program: &str, lists: &Path, parts: &Path) -> Command {
    let mut command = private_cache(program, lists);
    // The distro target only exists in the full cache used for policy below.
    command.args([
        "-o",
        &format!("Dir::Etc::sourcelist={SOURCE}"),
        "-o",
        &format!("Dir::Etc::sourceparts={}", parts.display()),
        "-o",
        "APT::Default-Release=",
        "-o",
        "Acquire::Check-Valid-Until=true",
        "-o",
        "Acquire::Check-Date=true",
        "-o",
        "Acquire::AllowInsecureRepositories=false",
        "-o",
        "Acquire::AllowDowngradeToInsecureRepositories=false",
        "-o",
        "Acquire::Retries=0",
        "-o",
        "Acquire::https::Timeout=30",
    ]);
    command
}

struct Package {
    offer: Offer,
    signature: String,
}

fn read_record(records: &str) -> Result<Package, Failure> {
    let mut records = records
        .split("\n\n")
        .filter(|record| record.lines().any(|l| l.starts_with("Filename: ")));
    let record = records.next().ok_or(Failure::Missing)?;
    if records.next().is_some() {
        return Err(Failure::InvalidPackage);
    }
    let field = |key: &str| {
        let mut values = record.lines().filter_map(|line| line.strip_prefix(key));
        let value = values.next().ok_or(Failure::InvalidPackage)?;
        if values.next().is_some() || value.is_empty() {
            return Err(Failure::InvalidPackage);
        }
        Ok(value)
    };
    let version = field("Version: ")?;
    let filename = field("Filename: ")?;
    if field("Package: ")? != "ummka"
        || field("Architecture: ")? != "amd64"
        || filename != format!("pool/main/ummka_{version}_amd64.deb")
        || !matches!(field("Size: ")?.parse::<u64>(), Ok(1..=MAX_DEB))
    {
        return Err(Failure::InvalidPackage);
    }
    let signature = field("X-Ummka-Signature: ")?;
    if signature.len() > 4096 {
        return Err(Failure::InvalidSignature);
    }
    Ok(Package {
        offer: Offer::parse(&format!("{} {}", version, field("SHA256: ")?))?,
        signature: signature.into(),
    })
}

pub(super) fn check(github: bool) -> Result<Option<Offer>, Failure> {
    let private = tempfile::Builder::new()
        .permissions(Permissions::from_mode(0o700))
        .tempdir_in("/tmp")?;
    let (url, host) = source(false)?;
    match refresh(private.path(), &url, &host, |_| {}) {
        Err(Failure::IndexUnavailable) if github => {
            source(true)?;
            let offer = github::latest(private.path())?;
            if Version::parse(&offer.version).map_err(|_| Failure::InvalidPackage)? <= installed()?
            {
                return Ok(None);
            }
            offline_policy(private.path(), &url, &offer)?;
            Ok(Some(offer))
        }
        Ok(_) if github => Err(Failure::Changed),
        result => result.map(|p| p.map(|p| p.offer)),
    }
}

fn no_redirects(command: &mut Command, host: &str) {
    // A redirect would leave the source named in ummka.pref.
    for method in ["http", "https"] {
        command.args([
            "-o",
            &format!("Acquire::{method}::{host}::AllowRedirect=false"),
        ]);
    }
}

fn refresh(
    private: &Path,
    url: &str,
    host: &str,
    _progress: impl Fn(&str),
) -> Result<Option<Package>, Failure> {
    installed()?;
    let lists = private.join("lists");
    let parts = private.join("sources");
    fs::create_dir(&lists)?;
    fs::create_dir(&parts)?;
    let lists = lists.as_path();
    let system = policy_lists(lists)?;
    // Clear system hooks and all minimum lifetimes, including per-label
    // overrides that would extend the publisher's signed Valid-Until.
    let config = private.join("check.conf");
    fs::write(
        &config,
        concat!(
            "#clear APT::Update::Pre-Invoke;\n",
            "#clear APT::Update::Post-Invoke;\n",
            "#clear APT::Update::Post-Invoke-Success;\n",
            "#clear APT::Update::Post-Invoke-Stats;\n",
            "#clear Acquire::Min-ValidTime;\n",
        ),
    )?;
    let mut update = scoped("/usr/bin/apt-get", lists, &parts);
    no_redirects(&mut update, host);
    update
        .arg("-c")
        .arg(config)
        .args(["update", "--error-on=any"]);
    install::refresh_index(update)?;
    // APT can accept a signed release with a different suite or codename.
    // Ask it for the authenticated Packages target in these fresh lists.
    let target = output(scoped("/usr/bin/apt-get", lists, &parts).args([
        "indextargets",
        "--format",
        "$(SUITE) $(CODENAME) $(TRUSTED)",
        "Identifier: Packages",
        "Architecture: amd64",
        "Component: main",
    ]))?;
    if target.trim() != "ummka-stable ummka-stable yes" {
        return Err(Failure::InvalidPackage);
    }

    let prefix = release_prefix(lists)?;
    let records = output(scoped("/usr/bin/apt-cache", lists, &parts).args([
        "-o",
        "APT::Cache::Show::Version=1",
        "--all-versions",
        "show",
        "ummka:amd64",
    ]))?;
    let package = read_record(&records)?;
    let offer = &package.offer;
    let next = Version::parse(&offer.version).map_err(|_| Failure::InvalidPackage)?;
    #[cfg(test)]
    _progress("policy");
    // A hold or an external upgrade can arrive while APT builds the
    // combined cache. An installed candidate has a different policy row.
    let policy = link_system(lists, &system, Some(&prefix))
        .and_then(|()| check_candidate(lists, url, &offer.version));
    if next <= installed()? {
        return Ok(None);
    }

    policy?;
    Ok(Some(package))
}

fn readable(file: &Path) -> io::Result<()> {
    if !file.is_file() {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    fs::File::open(file).map(drop)
}

// APT can silently skip a policy file behind an inaccessible parent.
// A missing optional file is normal. A failed access check is not.
fn readable_policy(path: &Path, extensions: &[&str]) -> io::Result<()> {
    if path == Path::new("/dev/null") || !path.try_exists()? {
        return Ok(());
    }
    if extensions.is_empty() {
        return readable(path);
    }
    for entry in fs::read_dir(path)? {
        let file = entry?.path();
        // Match APT's GetListOfFilesInDir before opening policy fragments.
        let name = file.file_name().unwrap_or_default().as_encoded_bytes();
        let valid = |c: &u8| c.is_ascii_alphanumeric() || b"_.-:".contains(c);
        if name.starts_with(b".") || name.ends_with(b".") || !name.iter().all(valid) {
            continue;
        }
        let extension = file.extension().and_then(|s| s.to_str()).unwrap_or("");
        if extensions.contains(&extension) && file.try_exists()? && file.metadata()?.is_file() {
            fs::File::open(file)?;
        }
    }
    Ok(())
}

const POLICY_PATHS: &[(&str, &str)] = &[
    ("MAIN", "Dir::Etc::main/f"),
    ("STATUS", "Dir::State::status/f"),
    ("LISTS", "Dir::State::lists/d"),
    ("PREF", "Dir::Etc::preferences/f"),
    ("PINS", "Dir::Etc::preferencesparts/d"),
    ("SOURCE", "Dir::Etc::sourcelist/f"),
    ("PARTS", "Dir::Etc::sourceparts/d"),
];

fn apt_config(mut command: Command) -> Result<BTreeMap<String, String>, Failure> {
    for &(name, key) in POLICY_PATHS {
        command.args([name, key]);
    }
    let result = command.output()?;
    // Unreadable apt.conf.d fragments can produce a warning and exit zero.
    if !result.status.success() || !result.stderr.is_empty() {
        return Err(Failure::UnsafePermissions);
    }
    let text = String::from_utf8(result.stdout).map_err(|_| Failure::Conflict)?;
    text.lines()
        .map(|line| {
            let (key, quoted) = line.split_once("='").ok_or(Failure::Conflict)?;
            let value = quoted
                .strip_suffix('\'')
                .filter(|v| !v.contains('\''))
                .ok_or(Failure::Conflict)?;
            Ok((key.to_owned(), value.to_owned()))
        })
        .collect()
}

// APT accepts both a comma-separated scalar and an ordered list. A binary
// subtree overrides the scalar and appends its children to the shared list.
const ORDER: &str = "Acquire::CompressionTypes::Order";

fn compression_order(config: &BTreeMap<String, String>, program: &str) -> Result<String, Failure> {
    let key = format!("Binary::{program}::{ORDER}");
    if let Some(value) = config
        .get(&key)
        .or_else(|| config.get(ORDER))
        .filter(|v| !v.is_empty())
    {
        return Ok(value.clone());
    }
    let entries = output(
        system_command("/usr/bin/apt-config").args(["dump", "--format", "%f=%v%n", ORDER, &key]),
    )?;
    let mut types = Vec::new();
    for line in entries.lines() {
        let (name, value) = line.split_once('=').ok_or(Failure::Conflict)?;
        if name.ends_with("::") && !value.is_empty() && !types.contains(&value) {
            types.push(value);
        }
    }
    Ok(types.join(","))
}

fn policy_lists(lists: &Path) -> Result<std::path::PathBuf, Failure> {
    let programs = ["apt", "apt-get", "apt-cache"];
    let keys = || {
        ["Dir", "Dir::State", "Dir::Etc"].into_iter().chain(
            POLICY_PATHS
                .iter()
                .filter_map(|(_, key)| key.split_once('/').map(|(key, _)| key)),
        )
    };
    let mut command = system_command("/usr/bin/apt-config");
    command.arg("shell");
    command.args([ORDER, ORDER]);
    let package_keys = [
        "DefaultEnabled/b",
        "MetaKey",
        "flatMetaKey",
        "Identifier",
        "CompressionTypes",
    ];
    for field in package_keys {
        let key = format!("Acquire::IndexTargets::deb::Packages::{field}");
        command.arg(field).arg(&key);
        for program in programs {
            command
                .arg(format!("{program}:{field}"))
                .arg(format!("Binary::{program}::{key}"));
        }
    }
    for program in programs {
        let key = format!("Binary::{program}::{ORDER}");
        command.arg(&key).arg(&key);
        for key in [
            "RootDir",
            "APT::Default-Release",
            "APT::Get::Phase-Policy",
            "APT::Get::Always-Include-Phased-Updates",
            "APT::Get::Never-Include-Phased-Updates",
            "Update-Manager::Always-Include-Phased-Updates",
            "Update-Manager::Never-Include-Phased-Updates",
            "APT::Machine-ID",
        ] {
            command
                .arg("OVERRIDE")
                .arg(format!("Binary::{program}::{key}"));
        }
        for key in keys() {
            command
                .arg(format!("{program}:{key}"))
                .arg(format!("Binary::{program}::{key}"));
        }
    }
    let config = apt_config(command)?;
    if config.contains_key("OVERRIDE") {
        return Err(Failure::Conflict);
    }
    if programs
        .iter()
        .any(|program| config.contains_key(&format!("Binary::{program}::{ORDER}")))
    {
        // APT fills in missing formats and honors the target's own order.
        // A trailing empty item prevents falling back to apt-get's list
        // when the command being checked has no configured preference.
        let formats = |program| {
            let order = compression_order(&config, program)?;
            output(private_cache("/usr/bin/apt-get", lists).args([
                "-o",
                "APT::Default-Release=",
                "-o",
                &format!("{ORDER}={order},"),
                "indextargets",
                "--no-release-info",
                "--format",
                "$(COMPRESSIONTYPES)",
                "Created-By: Packages",
            ]))
        };
        let expected = formats("apt")?;
        if expected.trim().is_empty()
            || formats("apt-get")? != expected
            || formats("apt-cache")? != expected
        {
            return Err(Failure::Conflict);
        }
    }
    let path = |name: &str| {
        let optional = matches!(name, "MAIN" | "PREF" | "SOURCE");
        config
            .get(name)
            .filter(|v| (optional && v.is_empty()) || v.starts_with('/'))
            .map(Path::new)
            .ok_or(Failure::Conflict)
    };
    // Empty parents can come from unrelated settings. Let APT resolve
    // inherited paths for each command in its working directory (/).
    for program in programs {
        for field in package_keys {
            if let Some(value) = config.get(&format!("{program}:{field}")) {
                // APT enables Packages by default when the setting is absent.
                let default = (field == "DefaultEnabled/b").then_some("true");
                if config.get(field).map(String::as_str).or(default) != Some(value) {
                    return Err(Failure::Conflict);
                }
            }
        }
        let mut query = system_command("/usr/bin/apt-config");
        for key in keys() {
            if let Some(value) = config.get(&format!("{program}:{key}")) {
                query.arg("-o").arg(format!("{key}={value}"));
            }
        }
        if query.get_args().len() == 0 {
            continue;
        }
        query.arg("shell");
        let resolved = apt_config(query)?;
        for &(name, _) in POLICY_PATHS {
            let value = resolved.get(name).ok_or(Failure::Conflict)?;
            let expected = path(name)?;
            if value.is_empty() != expected.as_os_str().is_empty()
                || (!value.is_empty() && Path::new("/").join(value) != expected)
            {
                return Err(Failure::Conflict);
            }
        }
    }
    // APT must read installed versions and holds from the same database
    // as dpkg-query, even if a separate status file has identical versions.
    let dpkg = fs::metadata("/var/lib/dpkg/status")?;
    let apt = fs::metadata(path("STATUS")?).map_err(|_| Failure::Conflict)?;
    if (dpkg.dev(), dpkg.ino()) != (apt.dev(), apt.ino()) {
        return Err(Failure::Conflict);
    }
    for (name, extensions) in [
        ("MAIN", &[][..]),
        ("PREF", &[][..]),
        ("PINS", &["", "pref"][..]),
        ("SOURCE", &[][..]),
        ("PARTS", &["list", "sources"][..]),
    ] {
        readable_policy(path(name)?, extensions).map_err(|_| Failure::UnsafePermissions)?;
    }
    // A readable directory can still omit the files that source() validated.
    for (main, parts, expected) in [("PREF", "PINS", PIN), ("SOURCE", "PARTS", SOURCE)] {
        let expected = Path::new(expected);
        let included = |file: &Path| file.canonicalize().is_ok_and(|p| p == expected);
        let filename = expected.file_name().ok_or(Failure::Conflict)?;
        if !included(path(main)?) && !included(&path(parts)?.join(filename)) {
            return Err(Failure::Conflict);
        }
    }
    Ok(path("LISTS")?.to_owned())
}

// APT checks an expiry only when one is present. Require the publisher's
// seven-day limit in the release APT authenticated in this fresh directory.
fn release_prefix(lists: &Path) -> Result<String, Failure> {
    for entry in fs::read_dir(lists)? {
        let file = entry?;
        let name = file.file_name();
        let Some((base, kind)) = name
            .to_str()
            .and_then(|n| n.rsplit_once("_dists_ummka-stable_"))
        else {
            continue;
        };
        if !matches!(kind, "InRelease" | "Release") {
            continue;
        }
        let release = fs::read_to_string(file.path())?;
        let body = if kind == "InRelease" {
            release.split_once("\n\n").ok_or(Failure::InvalidPackage)?.1
        } else {
            &release
        };
        check_lifetime(body)?;
        return Ok(format!("{base}_dists_ummka-stable_"));
    }
    Err(Failure::Missing)
}

fn check_lifetime(body: &str) -> Result<(), Failure> {
    use time::{Duration, OffsetDateTime, format_description::well_known::Rfc2822};

    let date = |key: &str| {
        let mut fields = body
            .lines()
            .take_while(|line| !line.is_empty() && !line.starts_with("-----"))
            .filter_map(|line| line.split_once(':'))
            .filter(|(name, _)| name.eq_ignore_ascii_case(key));
        let (_, value) = fields.next().ok_or(Failure::InvalidPackage)?;
        if fields.next().is_some() {
            return Err(Failure::InvalidPackage);
        }
        OffsetDateTime::parse(value.trim(), &Rfc2822).map_err(|_| Failure::InvalidPackage)
    };
    let issued = date("Date")?;
    let expires = date("Valid-Until")?;
    let now = OffsetDateTime::now_utc();
    if issued - now > Duration::seconds(10)
        || expires <= now
        || expires <= issued
        || expires - issued > Duration::days(7)
    {
        return Err(Failure::InvalidPackage);
    }
    Ok(())
}

// Only read this combined view after linking the system lists. Never run
// update here again or reuse an old Ummka index in another compression format.
fn link_system(lists: &Path, system: &Path, prefix: Option<&str>) -> Result<(), Failure> {
    // Enumerate configured targets even if APT cannot see a system index
    // through a protected symlink. Ask before adding any system links.
    let targets = output(private_cache("/usr/bin/apt-get", lists).args([
        "-o",
        "APT::Default-Release=",
        "indextargets",
        "--no-release-info",
        "--format",
        "$(CREATED_BY)|$(FILENAME)|$(METAKEY)|$(COMPRESSIONTYPES)",
    ]))?;
    let link = |name: &str| -> Result<bool, Failure> {
        if name.contains('/') {
            return Err(Failure::Conflict);
        }
        let file = system.join(name);
        if !file.is_symlink() && !file.try_exists().map_err(|_| Failure::UnsafePermissions)? {
            return Ok(false);
        }
        let dest = lists.join(name);
        if !dest.is_symlink() {
            readable(&file).map_err(|_| Failure::UnsafePermissions)?;
            std::os::unix::fs::symlink(file, dest)?;
        }
        Ok(true)
    };
    for target in targets.lines() {
        let fields = target.split('|').collect::<Vec<_>>();
        let [kind, path, key, formats] = fields.as_slice() else {
            return Err(Failure::Conflict);
        };
        if !matches!(*kind, "Packages" | "Sources" | "Translations") {
            continue;
        }
        let (_, file) = path.rsplit_once('/').ok_or(Failure::Conflict)?;
        if prefix.is_some_and(|p| file.starts_with(p)) {
            continue;
        }
        // APT escapes literal underscores and replaces each slash with one.
        let (end, _) = file
            .rmatch_indices('_')
            .nth(key.matches('/').count())
            .ok_or(Failure::Conflict)?;
        let base = &file[..end];
        if !link(&format!("{base}_InRelease"))? {
            link(&format!("{base}_Release"))?;
        }
        // IndexFileName checks the plain list before any compressed copy.
        if link(file)? {
            continue;
        }
        for kind in formats.split_whitespace() {
            if link(&format!("{file}.{kind}"))? {
                break;
            }
        }
    }

    Ok(())
}

// Rebuild the policy view without the failed refresh. Cached lists can veto
// a GitHub release, but cannot supply its signature or select another version.
// Return true only if APT needs a local file instead of an indexed candidate.
fn offline_policy(cache: &Path, url: &str, offer: &Offer) -> Result<bool, Failure> {
    let lists = cache.join("lists");
    fs::remove_dir_all(&lists)?;
    fs::create_dir(&lists)?;
    link_system(&lists, &policy_lists(&lists)?, None)?;
    offline_candidate(cache, url, offer)
}

fn offline_candidate(cache: &Path, url: &str, offer: &Offer) -> Result<bool, Failure> {
    let lists = cache.join("lists");
    let query =
        |action| output(private_cache("/usr/bin/apt-cache", &lists).args([action, "ummka:amd64"]));
    let sources = query("madison")?;
    if sources
        .lines()
        .any(|line| line.split('|').nth(1).map(str::trim) == Some(&offer.version))
    {
        check_candidate(&lists, url, &offer.version)?;
        let records = output(
            scoped("/usr/bin/apt-cache", &lists, &cache.join("sources"))
                .args(["show", "ummka:amd64"]),
        )?;
        if read_record(&records)?.offer != *offer {
            return Err(Failure::InvalidPackage);
        }
        return Ok(false);
    }
    let current = installed()?;
    let next = Version::parse(&offer.version).map_err(|_| Failure::InvalidPackage)?;
    // A pin can hide an intermediate release from Candidate, but not madison.
    // Validate it even when the installed version wins or no candidate remains.
    for line in sources.lines() {
        let version = line.split('|').nth(1).ok_or(Failure::Conflict)?.trim();
        if let Ok(v) = Version::parse(version)
            && current < v
            && v < next
        {
            check_candidate(&lists, url, version)?;
        }
    }
    let policy = query("policy")?;
    let candidate = policy
        .lines()
        .find_map(|line| line.trim().strip_prefix("Candidate: "))
        .ok_or(Failure::Conflict)?;
    if candidate != "(none)" && candidate != current.to_string() {
        let version = Version::parse(candidate).map_err(|_| Failure::Conflict)?;
        if version <= current || version >= next {
            return Err(Failure::Conflict);
        }
    }
    check_unlisted(cache, url, &offer.version)?;
    Ok(true)
}

// Ask APT to apply its actual preferences to the proposed version. Keep this
// policy-only record out of the lists used for verification and installation.
fn check_unlisted(cache: &Path, url: &str, version: &str) -> Result<(), Failure> {
    let dir = tempfile::tempdir_in(cache)?;
    let lists = dir.path();
    let target = output(
        scoped("/usr/bin/apt-get", lists, &cache.join("sources")).args([
            "indextargets",
            "--no-release-info",
            "--format",
            "$(FILENAME)",
            "Identifier: Packages",
            "Architecture: amd64",
            "Component: main",
        ]),
    )?;
    let name = Path::new(target.trim())
        .strip_prefix(lists)
        .ok()
        .and_then(|path| path.to_str())
        .filter(|s| !s.contains(['/', '\n']))
        .ok_or(Failure::Conflict)?;
    let prefix = name
        .strip_suffix("main_binary-amd64_Packages")
        .filter(|s| s.ends_with("_dists_ummka-stable_"))
        .ok_or(Failure::Conflict)?;
    fs::write(
        lists.join(name),
        format!("Package: ummka\nVersion: {version}\nArchitecture: amd64\n\n"),
    )?;
    fs::write(
        lists.join(format!("{prefix}Release")),
        "Origin: Ummka\nLabel: Ummka\nSuite: ummka-stable\nCodename: ummka-stable\nArchitectures: amd64\nComponents: main\n",
    )?;
    link_system(lists, &policy_lists(lists)?, Some(prefix))?;
    check_candidate(lists, url, version)
}

fn check_candidate(lists: &Path, url: &str, version: &str) -> Result<(), Failure> {
    // Priority 500 alone is also the default for an unrestricted archive.
    let archives = output(private_cache("/usr/bin/apt-cache", lists).arg("policy"))?;
    if !archives.lines().any(|line| {
        line.split_whitespace()
            .eq(["-1", url, "ummka-stable/main", "amd64", "Packages"])
    }) {
        return Err(Failure::Conflict);
    }
    let cache =
        |action| output(private_cache("/usr/bin/apt-cache", lists).args([action, "ummka:amd64"]));
    let origins = cache("madison")?;
    let mut matching = origins
        .lines()
        .filter(|line| line.split('|').nth(1).map(str::trim) == Some(version));
    if matching
        .next()
        .and_then(|line| line.split('|').nth(2))
        .and_then(|source| source.split_whitespace().next())
        != Some(url)
        || matching.next().is_some()
    {
        return Err(Failure::Conflict);
    }
    let policy = cache("policy")?;
    let candidate = policy
        .lines()
        .find_map(|line| line.trim().strip_prefix("Candidate: "));
    if candidate != Some(version)
        || !policy
            .lines()
            .any(|line| line.split_whitespace().eq([version, "500"]))
    {
        return Err(Failure::Conflict);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn production_sources_require_https_and_the_exact_repository_path() {
        for url in ["https://repo.example/apt", "https://repo.example/ummka/apt"] {
            assert_eq!(https_host(url), Some("repo.example"));
        }
        for url in [
            "http://repo.example/apt",
            "https://apt",
            "https://repo.example/../apt",
            "https://repo.example//apt",
            "https://repo.example/apt?branch=other",
            "https://repo.example@other/apt",
            "https://repo.example/other",
        ] {
            assert_eq!(https_host(url), None);
        }
    }

    #[test]
    fn only_a_single_release_record_with_the_exact_package_identity_is_eligible() {
        let record = format!(
            "Package: ummka\nVersion: 1.0.10\nArchitecture: amd64\nFilename: pool/main/ummka_1.0.10_amd64.deb\nSize: 1024\nSHA256: {}\nX-Ummka-Signature: test\n",
            "a".repeat(64)
        );
        assert_eq!(read_record(&record).unwrap().offer.version, "1.0.10");
        for invalid in [
            format!("{record}\n{record}"),
            format!("{record}Version: 1.0.11\n"),
            record.replace("amd64", "arm64"),
            record.replace("Package: ummka", "Package: elsewhere"),
            record.replace("pool/main", "../pool/main"),
            record.replace("Size: 1024", "Size: 999999999"),
            record.replace("X-Ummka-Signature: test", ""),
            record.replace("Version: 1.0.10", "Version: 1.0.11"),
        ] {
            assert!(read_record(&invalid).is_err());
        }
    }

    #[test]
    #[ignore = "only run in the offline APT containers"]
    fn inside_offline_container() {
        assert!(!rustix::process::geteuid().is_root());
        let mode = std::env::var("UMMKA_APT_PROBE").unwrap();
        let expected = match mode.as_str() {
            "available" | "github" => Ok(Some(Offer {
                version: "1.0.10".into(),
                sha256: std::env::var("UMMKA_APT_DIGEST").unwrap(),
            })),
            "current" => Ok(None),
            "conflict" | "github-pinned" => Err(Failure::Conflict),
            "held" => Err(Failure::Held),
            "unconfigured" => Err(Failure::Unconfigured),
            "invalid" => Err(Failure::InvalidPackage),
            "permissions" => Err(Failure::UnsafePermissions),
            "key" => Err(Failure::InvalidSignature),
            "apt" => Err(Failure::Apt),
            "network" => Err(Failure::IndexUnavailable),
            "github-missing" => Err(Failure::ManifestUnavailable),
            _ => panic!("unknown APT probe"),
        };
        assert_eq!(check(mode.starts_with("github")), expected);
    }
}
