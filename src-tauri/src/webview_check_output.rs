use std::{
    fmt::Arguments,
    io::{self, Write},
};

#[cfg(all(target_os = "macos", feature = "webview-check"))]
pub(crate) fn hosted_mac() -> bool {
    use std::env::var;
    (var("GITHUB_ACTIONS").as_deref() == Ok("true")
        && var("RUNNER_ENVIRONMENT").as_deref() == Ok("github-hosted"))
        || (var("CI").as_deref() == Ok("true")
            && var("CM_BUILD_ID").is_ok_and(|id| !id.is_empty())
            && var("CM_PROJECT_ID").is_ok_and(|id| !id.is_empty()))
}

fn write_line(mut writer: impl Write, line: Arguments<'_>) -> io::Result<()> {
    writeln!(writer, "{line}")?;
    writer.flush()
}

pub(crate) fn stdout_line(line: Arguments<'_>) -> io::Result<()> {
    write_line(io::stdout().lock(), line)
}

fn diagnostic(line: Arguments<'_>) {
    let _ = write_line(io::stderr().lock(), line);
}

pub(crate) fn receipt(phase: Arguments<'_>) -> io::Result<()> {
    stdout_line(format_args!("UMMKA_WEBVIEW_CHECK {phase}"))
}

fn exit_status(written: io::Result<()>, failed: bool) -> i32 {
    i32::from(written.is_err() || failed)
}

pub(crate) fn finish(exit: impl FnOnce(i32), phase: Arguments<'_>, failure: Option<Arguments<'_>>) {
    let written = if let Some(details) = failure {
        // A logcat poll can finish as soon as the terminal record appears.
        let result = receipt(format_args!("{phase}: {details}"));
        diagnostic(details);
        result
    } else {
        receipt(phase)
    };
    // Android keeps the Activity for the subsequent fixture stages.
    if written.is_err() || !cfg!(target_os = "android") {
        exit(exit_status(written, failure.is_some()));
    }
}

#[cfg(test)]
mod tests;
