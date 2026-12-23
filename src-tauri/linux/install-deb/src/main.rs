//! Check as a user. Only a system-authorized invocation may install.
mod repository;

use std::{
    fs::{self, Permissions},
    io,
    os::unix::fs::PermissionsExt,
    path::Path,
    process::{Command, ExitCode, Stdio},
};
use ummka_install_deb::Failure;

const MAX_DEB: u64 = 512 * 1024 * 1024;

fn main() -> ExitCode {
    run(std::env::args_os().skip(1), io::stdin().lock())
}

fn run(mut args: impl Iterator<Item = std::ffi::OsString>, input: impl io::BufRead) -> ExitCode {
    let root = rustix::process::geteuid().is_root();
    let result = match args.next().as_deref().and_then(|s| s.to_str()) {
        Some("--check") if !root && args.next().is_none() => repository::check(false),
        Some("--check-github") if !root && args.next().is_none() => repository::check(true),
        Some("--apt") if root && args.next().is_none() => repository::install::update(
            input,
            &ummka_install_deb::signature::release_key(),
            |stage| println!("{stage}"),
        )
        .map(|()| None),
        _ => return ExitCode::FAILURE,
    };
    match result {
        Ok(Some(offer)) => {
            println!("{} {}", offer.version, offer.sha256);
            ExitCode::SUCCESS
        }
        Ok(None) => ExitCode::SUCCESS,
        Err(reason) => {
            eprintln!("Ummka APT operation failed: {reason:?}");
            ExitCode::from(reason as u8)
        }
    }
}

fn system_command(program: &str) -> Command {
    let mut command = Command::new(program);
    command
        .env_clear()
        .env("PATH", "/usr/sbin:/usr/bin:/sbin:/bin")
        .env("LC_ALL", "C")
        .current_dir("/")
        .stdin(Stdio::null());
    command
}
