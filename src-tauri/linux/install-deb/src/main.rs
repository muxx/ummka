//! Query the installed DEB and the signed Ummka index without system privileges.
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
    if !std::env::args_os().skip(1).eq(["--check"]) || rustix::process::geteuid().is_root() {
        return ExitCode::FAILURE;
    }
    match repository::check() {
        Ok(Some(offer)) => {
            println!("{} {}", offer.version, offer.sha256);
            ExitCode::SUCCESS
        }
        Ok(None) => ExitCode::SUCCESS,
        Err(reason) => {
            eprintln!("Ummka APT check failed: {reason:?}");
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
