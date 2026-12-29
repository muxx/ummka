use super::{exit_status, finish, stdout_line, write_line};
use std::{
    io::{self, BufRead, BufReader, Read, Write},
    process::{self, Command, ExitStatus, Stdio},
};

const CHILD: &str = "UMMKA_TEST_FIXTURE_STDIO_CHILD";
const READY: &str = "webview-fixture-stdio-ready";

#[test]
fn terminal_receipt_child() {
    let Some(mode) = std::env::var_os(CHILD) else {
        return;
    };
    stdout_line(format_args!("{READY}")).unwrap();
    let mut streams = [0; 2];
    io::stdin().read_exact(&mut streams).unwrap();
    // A concurrent spawn in the parent can retain a pipe reader until exec.
    // Create the broken pipes inside this isolated child after the ready line.
    if streams[0] != 0 {
        let (reader, writer) = io::pipe().unwrap();
        drop(reader);
        rustix::stdio::dup2_stdout(writer).unwrap();
    }
    if streams[1] != 0 {
        let (reader, writer) = io::pipe().unwrap();
        drop(reader);
        rustix::stdio::dup2_stderr(writer).unwrap();
    }
    let (phase, failure) = if mode == "fail" {
        (
            format_args!("FAIL viewer-refetch"),
            Some(format_args!("test fixture delivery failed")),
        )
    } else {
        (format_args!("workspace-back"), None)
    };
    // Exit before the Rust test runner writes its own report to the same pipe.
    finish(|status| process::exit(status), phase, failure);
}

fn run_receipt(failed: bool, close_stdout: bool, close_stderr: bool) -> (ExitStatus, String) {
    let mut child = Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "webview_check_output::tests::terminal_receipt_child",
            "--nocapture",
        ])
        .env(CHILD, if failed { "fail" } else { "pass" })
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let mut stdout = BufReader::new(child.stdout.take().unwrap());
    let mut ready = String::new();
    loop {
        ready.clear();
        assert_ne!(stdout.read_line(&mut ready).unwrap(), 0);
        if ready.trim_end() == READY {
            break;
        }
    }
    child
        .stdin
        .take()
        .unwrap()
        .write_all(&[close_stdout.into(), close_stderr.into()])
        .unwrap();
    let mut output = String::new();
    stdout.read_to_string(&mut output).unwrap();
    (child.wait().unwrap(), output)
}

#[test]
fn successful_exit_requires_the_terminal_receipt() {
    let (status, received) = run_receipt(false, false, false);
    assert_eq!(status.code(), Some(0));
    assert_eq!(received, "UMMKA_WEBVIEW_CHECK workspace-back\n");
    for close_stderr in [false, true] {
        let (status, received) = run_receipt(false, true, close_stderr);
        assert_eq!(status.code(), Some(1));
        assert!(received.is_empty());
    }
}

#[test]
fn losing_the_diagnostic_stream_preserves_the_failure_phase_and_reason() {
    let (status, received) = run_receipt(true, false, true);
    assert_eq!(status.code(), Some(1));
    assert_eq!(
        received,
        "UMMKA_WEBVIEW_CHECK FAIL viewer-refetch: test fixture delivery failed\n"
    );
}

#[test]
fn a_flush_error_is_a_receipt_error() {
    struct ClosedOnFlush;

    impl Write for ClosedOnFlush {
        fn write(&mut self, data: &[u8]) -> io::Result<usize> {
            Ok(data.len())
        }

        fn flush(&mut self) -> io::Result<()> {
            Err(io::ErrorKind::BrokenPipe.into())
        }
    }

    let result = write_line(ClosedOnFlush, format_args!("workspace-back"));
    assert_eq!(exit_status(result, false), 1);
}
