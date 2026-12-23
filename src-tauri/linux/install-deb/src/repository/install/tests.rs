use super::*;

#[test]
fn checks_debian_name_version_and_architecture() {
    let dir = tempfile::tempdir().unwrap();
    let package = dir.path().join("package");
    fs::create_dir_all(package.join("DEBIAN")).unwrap();
    fs::set_permissions(package.join("DEBIAN"), Permissions::from_mode(0o755)).unwrap();
    let deb = dir.path().join("fixture.deb");
    for (name, arch) in [("other", "amd64"), ("ummka", "arm64"), ("ummka", "amd64")] {
        let control = format!(
            "Package: {name}\nArchitecture: {arch}\nVersion: 1.0.0\n\
             Maintainer: Test <test@example.org>\nDescription: Test\n"
        );
        fs::write(package.join("DEBIAN/control"), control).unwrap();
        assert!(
            Command::new("/usr/bin/dpkg-deb")
                .args(["-b", "--root-owner-group"])
                .arg(&package)
                .arg(&deb)
                .status()
                .unwrap()
                .success()
        );
        assert!(check_package(&deb, "2.0.0").is_err());
        assert_eq!(
            check_package(&deb, "1.0.0").is_ok(),
            name == "ummka" && arch == "amd64"
        );
    }
}

#[test]
fn the_dpkg_list_must_include_the_exact_protected_archive_path() {
    let dir = tempfile::tempdir().unwrap();
    let deb = dir.path().join("protected");
    File::create(&deb).unwrap();
    let archive = dir.path().join("ummka_1.2.3_amd64.deb");
    let other = dir.path().join("other.deb");
    symlink(&deb, &archive).unwrap();
    symlink(&deb, &other).unwrap();
    for (listed, expected) in [(&other, false), (&archive, true)] {
        let input = dir.path().join("packages");
        fs::write(
            &input,
            format!("/path/to/dependency.deb\n{}\n", listed.display()),
        )
        .unwrap();
        let mut shell = system_command("/bin/sh");
        bind_setup(&mut shell, [&deb, &archive, &other]).unwrap();
        let result = shell
            .arg("-c")
            .arg(
                CHECK_ARCHIVE
                    .strip_prefix("DPkg::Pre-Install-Pkgs::=")
                    .unwrap(),
            )
            .env("UMMKA_DEB", &deb)
            .env("UMMKA_ARCHIVE", &archive)
            .stdin(File::open(&input).unwrap())
            .output()
            .unwrap();
        assert_eq!(result.status.success(), expected);
        if !expected {
            assert_eq!(
                read_apt_errors(&result.stderr[..], None).unwrap(),
                Failure::InvalidPackage
            );
        }
    }
}

#[test]
fn distinguishes_dependency_and_package_downloads() {
    let uri = "https://repo.example/ummka.deb";
    let check = |status: &str, reason, refresh| {
        let error = format!("E: Failed to fetch {uri}  {status}\n");
        assert_eq!(
            read_apt_errors(error.as_bytes(), Some(uri)).unwrap(),
            reason
        );
        assert_refresh(error.trim_end(), refresh);
        let both = format!("{error}E: Failed to fetch {uri}.dep  {status}\n");
        assert_eq!(
            read_apt_errors(both.as_bytes(), Some(uri)).unwrap(),
            Failure::Dependencies
        );
    };
    check("404 Not Found", Failure::Missing, Failure::Apt);
    for status in [
        "Could not handshake: The TLS connection was non-properly terminated. [IP: 127.0.0.1 443]",
        "408 Request Timeout",
        "Reading from proxy failed - select (115: Operation now in progress)",
        "Reading from proxy failed - read (104: Connection reset by peer)",
        "Writing to proxy failed - write (32: Broken pipe)",
        "Error reading from server - read (104: Connection reset by peer)",
        "Invalid response from proxy: HTTP/1.1 408 Request Timeout",
        "Invalid response from proxy: HTTP/1.0 429 Too Many Requests",
        "Invalid response from proxy: HTTP/1.1 503 Service Unavailable",
        "429 Too Many Requests",
        "503 Unavailable",
        "Writing to proxy failed - write (104: Connection reset by peer)",
    ] {
        check(status, Failure::Network, Failure::IndexUnavailable);
    }
    for status in [
        "Certificate verification failed: The certificate is NOT trusted. Could not handshake: Error in the certificate verification.",
        "SSL connection failed: error:0A000086:SSL routines::certificate verify failed",
        "Invalid response from proxy: HTTP/1.1 407 Proxy Authentication Required",
        "Invalid response from proxy: HTTP/1.1 404 Not Found",
        "Invalid response from proxy: HTTP/1.1 403 Forbidden 503",
    ] {
        check(status, Failure::Apt, Failure::Apt);
    }
}

#[test]
fn distinguishes_lock_contention_from_other_apt_errors() {
    assert_eq!(
        apt_reason("E: Could not get lock /var/lib/dpkg/lock-frontend. It is held by process 1"),
        Failure::Busy
    );
    assert_eq!(
        apt_reason("E: Unable to acquire the dpkg frontend lock (/var/lib/dpkg/lock-frontend)"),
        Failure::Busy
    );
    assert_eq!(
        apt_reason("E: Unable to correct problems, you have held broken packages."),
        Failure::Dependencies
    );
    assert_eq!(
        apt_reason("E: Could not open lock file /var/lib/dpkg/lock-frontend"),
        Failure::Apt
    );
}

#[test]
fn reports_only_actionable_apt_reasons() {
    for (stderr, reason) in [
        (
            "E: You don't have enough free space in /var/cache/apt/archives/.",
            Failure::Space,
        ),
        (
            "E: Failed to fetch file ... No space left on device",
            Failure::Space,
        ),
        (
            "E: Packages need to be removed but remove is disabled.",
            Failure::Conflict,
        ),
        (
            "E: Packages were downgraded and -y was used without --allow-downgrades.",
            Failure::Conflict,
        ),
        (
            "E: Unmet dependencies. Try 'apt --fix-broken install'",
            Failure::Dependencies,
        ),
        (
            "E: Failed to fetch https://example.test/pkg  Temporary failure resolving host",
            Failure::Network,
        ),
        (
            "E: Sub-process /usr/bin/dpkg returned an error code (1)",
            Failure::Dpkg,
        ),
        (
            "E: Could not open lock file /var/lib/dpkg/lock (13: Permission denied)",
            Failure::Permission,
        ),
        (
            "E: Failed to fetch https://example.test/pkg  404  Not Found [IP: 127.0.0.1 80]",
            Failure::Missing,
        ),
        (
            "E: Failed to fetch https://example.test/404  Hash Sum mismatch",
            Failure::InvalidSignature,
        ),
        (
            "E: dpkg was interrupted, you must manually run 'sudo dpkg --configure -a' to correct the problem.",
            Failure::Interrupted,
        ),
        ("W: a package was removed", Failure::Apt),
    ] {
        assert_eq!(apt_reason(stderr), reason);
    }
    assert_eq!(
        Failure::from(io::Error::from(io::ErrorKind::StorageFull)),
        Failure::Space
    );
}

#[test]
fn reads_the_specific_apt_error_after_verbose_output_and_before_the_summary() {
    let mut output = vec![b'x'; 100_000];
    output.extend_from_slice(b"\nE: Failed to fetch https://example.test/pkg  404  Not Found\nE: Unable to fetch some archives");
    assert_eq!(
        read_apt_errors(output.as_slice(), None).unwrap(),
        Failure::Missing
    );
    assert_eq!(
        read_apt_errors(&b"E: dpkg was interrupted"[..], None).unwrap(),
        Failure::Interrupted
    );
}

#[test]
fn selects_only_the_planned_dependency() {
    assert_eq!(
        dependency_selector("libtest+1_2%3a1.2~rc-1_amd64.deb").unwrap(),
        "libtest+1:amd64=2:1.2~rc-1"
    );
    for name in [
        "ummka_1.0.10_amd64.deb",
        "../file.deb",
        "-o_1_all.deb",
        "lib_1_*_all.deb",
    ] {
        assert!(dependency_selector(name).is_err());
    }
}

#[test]
fn only_the_requested_upgrade_reaches_the_offline_install_pass() {
    let cmd = transaction(
        "repo.example.org",
        Path::new("/var/tmp/private cache"),
        "--no-download",
        None,
    );
    let args: Vec<_> = cmd.get_args().map(|arg| arg.to_str().unwrap()).collect();
    for arg in [
        "--no-remove",
        "--no-install-recommends",
        "--no-install-suggests",
        "/var/tmp/private cache/dependencies.conf",
        "--no-allow-downgrades",
        "--no-allow-change-held-packages",
        "--no-allow-unauthenticated",
        "APT::Get::Force-Yes=false",
        "APT::Get::ReInstall=false",
        "APT::Update=false",
        "APT::Get::AutomaticRemove=false",
        "APT::Get::Fix-Policy-Broken=false",
        "APT::Get::Fix-Broken=false",
        "Dir::Cache::archives=/var/tmp/private cache",
        "Acquire::https::repo.example.org::AllowRedirect=false",
        CHECK_ARCHIVE,
    ] {
        assert!(args.contains(&arg));
    }
    assert!(args.ends_with(&[
        "--no-download",
        "install",
        "--only-upgrade",
        "--",
        "ummka:amd64"
    ]));
    for request in [
        "",
        "1.2.3 signature\npackage bytes",
        "1.2.3 digest",
        "../bad\n",
    ] {
        assert_eq!(
            update(request.as_bytes(), "", |_| {}),
            Err(Failure::InvalidPackage)
        );
    }
}

#[test]
#[ignore = "only run in the offline APT containers"]
fn inside_offline_container() {
    assert!(Path::new("/.dockerenv").exists());
    assert!(rustix::process::geteuid().is_root());
    let mode = std::env::var("UMMKA_APT_PROBE").unwrap();
    if mode == "github-space" {
        assert_eq!(
            github::archive(Path::new("/small-cache"), "1.0.11"),
            Err(Failure::Space)
        );
        return;
    }
    if mode == "proxy-archive" {
        let uri = "https://127.0.0.1/apt/pool/main/ummka_1.0.10_amd64.deb";
        let mut command = system_command("/usr/lib/apt/apt-helper");
        command.args([
            "-o",
            "Acquire::Retries=0",
            "download-file",
            uri,
            "/tmp/proxy.deb",
        ]);
        assert_eq!(run_apt(command, Some(uri)), Err(Failure::Network));
        return;
    }
    if mode == "archive-lock" {
        let _guard = lock_archives().unwrap();
        let ready = Path::new("/tmp/cache-locked");
        fs::write(ready, "").unwrap();
        for _ in 0..300 {
            if !ready.exists() {
                return;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        }
        panic!("competing transaction timed out");
    }

    let key = if matches!(mode.as_str(), "wrong-key" | "github-wrong-key") {
        ummka_install_deb::signature::release_key()
    } else {
        fs::read_to_string("/fixtures/public.key").unwrap()
    };
    let _lock = (mode == "busy").then(|| {
        let file = File::create("/run/ummka-apt.lock").unwrap();
        file.try_lock().unwrap();
        file
    });

    let digest = if mode == "mismatch" {
        "0".repeat(64)
    } else {
        std::env::var("UMMKA_APT_DIGEST").unwrap()
    };
    let version = if mode == "changed" {
        "1.0.11"
    } else {
        "1.0.10"
    };
    let request = format!("{version} {digest} {}\n", setup_stamp().unwrap());
    let request = if mode.starts_with("github-") {
        format!("github {request}")
    } else {
        request
    };
    if matches!(mode.as_str(), "missing-dependency" | "dep-404" | "broken") {
        // Check the status returned to pkexec, including the URI planning pass.
        let code = crate::run(["--apt".into()].into_iter(), request.as_bytes());
        assert_eq!(code, ExitCode::from(67));
        return;
    }
    let replace_pin = || {
        let replacement = format!("{PIN}.new");
        fs::copy(PIN, &replacement).unwrap();
        fs::rename(replacement, PIN).unwrap();
    };
    if mode == "setup-changed" {
        replace_pin();
    }
    let run = || {
        update(request.as_bytes(), key.trim(), |stage| {
            if mode == "github-late-pin" && stage == "staging" {
                fs::write(
                    "/etc/apt/preferences.d/00-admin.pref",
                    "Package: ummka:amd64\nPin: version 1.0.9\nPin-Priority: 1001\n",
                )
                .unwrap();
            }
            if matches!(
                (stage, mode.as_str()),
                ("policy", "external-policy")
                    | ("planning", "external-plan")
                    | ("staging", "external-stage")
            ) {
                assert!(
                    system_command("/usr/bin/dpkg")
                        .args([
                            "-i",
                            "/srv/test/distro/ummka-apt-dep-1.0.0.deb",
                            "/fixtures/second/apt/pool/main/ummka_1.0.10_amd64.deb",
                        ])
                        .status()
                        .unwrap()
                        .success()
                );
            }
            if stage == "downloading" && mode == "external-dependency" {
                let dep = "/srv/test/distro/ummka-apt-dep-1.0.0.deb";
                assert!(
                    system_command("/usr/bin/dpkg")
                        .args(["-i", dep])
                        .status()
                        .unwrap()
                        .success()
                );
                fs::rename(dep, "/tmp/installed-dependency.deb").unwrap();
            }
            if stage == "staging" && mode == "local-changed" {
                let dep = "/srv/test/distro/ummka-apt-dep-1.0.0.deb";
                let mut bytes = fs::read(dep).unwrap();
                bytes[0] ^= 1;
                fs::write(dep, bytes).unwrap();
            }
            if stage == "installing" && mode == "alternate" {
                fs::rename("/srv/test/alternate", "/srv/test/offline").unwrap();
            }
            if stage == "installing" && mode == "local" {
                fs::rename("/srv/test/distro", "/srv/test/offline").unwrap();
            }
            if stage == "installing" && mode == "late-setup" {
                replace_pin();
            }
            if stage == "installing" && mode == "late-pending" {
                assert!(
                    system_command("/usr/bin/dpkg")
                        .args(["--unpack", "/fixtures/ummka-unrelated-1.0.0.deb"])
                        .status()
                        .unwrap()
                        .success()
                );
            }
        })
    };
    if matches!(mode.as_str(), "redirect-deb" | "local-changed") {
        assert!(run().is_err());
        return;
    }
    let expected = match mode.as_str() {
        "github-wrong-key" | "github-corrupt" | "github-invalid" => Err(Failure::InvalidSignature),
        "github-held" => Err(Failure::Held),
        "github-changed" | "github-no-failure" => Err(Failure::Changed),
        "archive-missing" => Err(Failure::Missing),
        "github-archive-missing" => Err(Failure::GithubDownload),
        "github-pinned" | "github-late-pin" => Err(Failure::Conflict),
        "github-install" => Ok(()),
        "pending" | "late-pending" => Err(Failure::Interrupted),
        "wrong-key" | "invalid-index" => Err(Failure::InvalidSignature),
        "index-unavailable" => Err(Failure::IndexUnavailable),
        "archive-unavailable" => Err(Failure::Network),
        "repinned" | "foreign" | "other-cache" => Err(Failure::Conflict),
        "replaced" | "mismatch" => Err(Failure::InvalidPackage),
        "busy" | "archive-busy" => Err(Failure::Busy),
        "changed" | "setup-changed" | "late-setup" => Err(Failure::Changed),
        "held" => Err(Failure::Held),
        "external-dependency"
        | "external-policy"
        | "alternate"
        | "external-stage"
        | "local"
        | "external-plan"
        | "external"
        | "install" => Ok(()),
        _ => panic!("unexpected mode"),
    };
    assert_eq!(run(), expected);
}

#[test]
fn refresh_preserves_signature_failures_even_after_other_diagnostics() {
    for lines in [
        "E: No space left on device\nE: The repository is not signed.",
        "E: Failed to fetch index  Clearsigned file isn't valid, got 'NOSPLIT'",
        "W: GPG error\nE: The repository is not signed.",
        "E: Failed to fetch index  503 Service Unavailable\nE: The repository is not signed.",
        "E: The repository 'test InRelease' is not signed.",
        "E: Failed to fetch index  Hash Sum mismatch",
        "E: Failed to fetch index  File has unexpected size (101 != 100). Mirror sync in progress?",
        "E: Release file for test is not valid yet (invalid for another 1h).",
    ] {
        assert_refresh(lines, Failure::InvalidSignature);
    }
    assert_refresh(
        "E: Write error - write (28: No space left on device)\nE: Some index files failed to download.",
        Failure::Space,
    );
    assert_refresh(
        "E: No space left on device\nE: The repository 'test InRelease' is not signed.",
        Failure::Space,
    );
    assert_refresh(
        "E: Failed to fetch index  503 Service Unavailable\nW: other error",
        Failure::Apt,
    );
    assert_refresh(
        "E: Failed to fetch index  503 Service Unavailable\nE: The repository 'test InRelease' is not signed.",
        Failure::IndexUnavailable,
    );
}

fn assert_refresh(lines: &str, expected: Failure) {
    let mut command = Command::new("/bin/sh");
    command.args(["-c", r#"echo "$1" >&2; exit 100"#, "test", lines]);
    assert_eq!(refresh_index(command), Err(expected), "{lines}");
}
