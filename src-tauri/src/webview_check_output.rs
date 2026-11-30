use std::{
    fmt::Arguments,
    io::{self, Write},
};
#[cfg(feature = "webview-check")]
use tauri::{AppHandle, Runtime};

fn write_line(mut writer: impl Write, line: Arguments<'_>) -> io::Result<()> {
    writeln!(writer, "{line}")?;
    writer.flush()
}

pub(crate) fn stdout_line(line: Arguments<'_>) -> io::Result<()> {
    write_line(io::stdout().lock(), line)
}

pub(crate) fn diagnostic(line: Arguments<'_>) {
    let _ = write_line(io::stderr().lock(), line);
}

pub(crate) fn receipt(phase: Arguments<'_>) -> io::Result<()> {
    stdout_line(format_args!("UMMKA_WEBVIEW_CHECK {phase}"))
}

fn exit_status(written: io::Result<()>, failed: bool) -> i32 {
    i32::from(written.is_err() || failed)
}

#[cfg(feature = "webview-check")]
pub(crate) fn finish<R: Runtime>(
    app: &AppHandle<R>,
    phase: Arguments<'_>,
    failure: Option<Arguments<'_>>,
) {
    let written = receipt(phase);
    if let Some(details) = failure {
        diagnostic(details);
    }
    // Android keeps the Activity for the subsequent fixture stages.
    if written.is_err() || !cfg!(target_os = "android") {
        app.exit(exit_status(written, failure.is_some()));
    }
}

#[cfg(test)]
mod tests;
