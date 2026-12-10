use super::PdfError;
use std::{
    fs::File,
    os::{fd::OwnedFd, unix::net::UnixStream},
    path::Path,
    process::Stdio,
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
    sync::oneshot,
};
use tokio_util::sync::CancellationToken;

#[cfg(test)]
tokio::task_local! {
    pub(crate) static ON_READER_SPAWN: Box<dyn Fn(rustix::process::Pid) + Send + Sync>;
}

pub(crate) struct Document {
    control: tokio::net::UnixStream,
    _stop: oneshot::Sender<()>,
    pub(crate) exited: CancellationToken,
    #[cfg(test)]
    pub(crate) pid: rustix::process::Pid,
}

impl Document {
    pub(crate) async fn open(
        file: File,
        resources: &Path,
        lifetime: &CancellationToken,
    ) -> Result<(Self, i32), PdfError> {
        let worker = Command::new(resources.join("pdf/ummka-pdf-reader"));
        Self::open_with(lifetime, move || Self::spawn(worker, file)).await
    }

    async fn open_with(
        lifetime: &CancellationToken,
        launch: impl FnOnce() -> Result<Self, PdfError> + Send + 'static,
    ) -> Result<(Self, i32), PdfError> {
        let open = async move {
            // exec can wait on storage. An abandoned launch result still owns
            // the supervisor's stop sender, so a late child is killed and reaped.
            let document = tokio::task::spawn_blocking(launch)
                .await
                .map_err(|_| PdfError::Storage)??;
            document.read_pages().await
        };
        tokio::select! {
            biased;
            _ = lifetime.cancelled() => Err(PdfError::Closed),
            result = tokio::time::timeout(Duration::from_secs(15), open) => result.map_err(|_| PdfError::Storage)?,
        }
    }

    fn spawn(mut worker: Command, file: File) -> Result<Self, PdfError> {
        let (reader, writer) = UnixStream::pair().map_err(|_| PdfError::Storage)?;
        reader
            .set_nonblocking(true)
            .map_err(|_| PdfError::Storage)?;
        let control = tokio::net::UnixStream::from_std(reader).map_err(|_| PdfError::Storage)?;
        let mut child = worker
            .env_clear()
            .current_dir("/")
            .stdin(file)
            .stdout(Stdio::from(OwnedFd::from(writer)))
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .map_err(|_| PdfError::Storage)?;
        #[cfg(test)]
        let pid =
            rustix::process::Pid::from_raw(i32::try_from(child.id().unwrap()).unwrap()).unwrap();
        let (stop, closed) = oneshot::channel();
        let exited = CancellationToken::new();
        let reaped = exited.clone();
        // One task owns the OS child until wait completes. Closing the document
        // drops its socket and sender even if the kernel is still finishing I/O.
        tokio::spawn(async move {
            tokio::select! {
                _ = closed => {
                    let _ = child.start_kill();
                    let _ = child.wait().await;
                }
                _ = child.wait() => {}
            }
            reaped.cancel();
        });
        Ok(Self {
            control,
            _stop: stop,
            exited,
            #[cfg(test)]
            pid,
        })
    }

    async fn read_pages(mut self) -> Result<(Self, i32), PdfError> {
        #[cfg(test)]
        let _ = ON_READER_SPAWN.try_with(|notify| notify(self.pid));
        self.control
            .write_u8(b'O')
            .await
            .map_err(|_| PdfError::Storage)?;
        let reply = self
            .control
            .read_i32()
            .await
            .map_err(|_| PdfError::Storage)?;
        match reply {
            1.. => Ok((self, reply)),
            -1 => Err(PdfError::Invalid),
            -2 => Err(PdfError::Password),
            -3 => Err(PdfError::Size),
            _ => Err(PdfError::Storage),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{io::Write, path::PathBuf};
    fn source(bytes: &[u8]) -> File {
        let mut file = tempfile::NamedTempFile::new().unwrap();
        file.write_all(bytes).unwrap();
        File::open(file.path()).unwrap()
    }
    fn process(document: &Document) -> PathBuf {
        PathBuf::from(format!("/proc/{}", document.pid.as_raw_nonzero()))
    }
    #[tokio::test(flavor = "current_thread")]
    async fn cancellation_returns_before_worker_exit_and_eventually_reaps_it() {
        let lifetime = CancellationToken::new();
        let mut waiting = Command::new("/bin/sleep");
        waiting.arg("60");
        let pending = Document::spawn(waiting, source(b"")).unwrap();
        let pid = process(&pending);
        let exited = pending.exited.clone();
        let (result, ()) = tokio::join!(biased; Document::open_with(&lifetime, move || Ok(pending)), async { lifetime.cancel() });
        assert!(matches!(result, Err(PdfError::Closed)));
        // A single-thread runtime cannot run the supervisor until we yield.
        // The IPC result is available even while this child is still alive.
        assert!(!exited.is_cancelled() && pid.exists());
        tokio::time::timeout(Duration::from_secs(3), exited.cancelled())
            .await
            .unwrap();
        assert!(!pid.exists());

        let failed = Document::spawn(Command::new("/bin/false"), source(b"")).unwrap();
        let pid = process(&failed);
        let exited = failed.exited.clone();
        assert!(matches!(
            Document::open_with(&CancellationToken::new(), move || Ok(failed)).await,
            Err(PdfError::Storage)
        ));
        tokio::time::timeout(Duration::from_secs(3), exited.cancelled())
            .await
            .unwrap();
        assert!(!pid.exists());
    }
    #[tokio::test]
    async fn cancellation_returns_during_launch_and_reaps_a_late_child() {
        let lifetime = CancellationToken::new();
        let (entered, launching) = oneshot::channel();
        let (release, gate) = std::sync::mpsc::channel();
        let (created, late) = oneshot::channel();
        let open = Document::open_with(&lifetime, move || {
            entered.send(()).unwrap();
            gate.recv_timeout(Duration::from_secs(4)).unwrap();
            let mut worker = Command::new("/bin/sleep");
            worker.arg("60");
            let document = Document::spawn(worker, source(b""))?;
            created
                .send((process(&document), document.exited.clone()))
                .unwrap();
            Ok(document)
        });
        tokio::pin!(open);
        tokio::select! { biased; _ = &mut open => panic!("launch gate was bypassed"), result = launching => result.unwrap() }
        lifetime.cancel();
        assert!(matches!(
            tokio::time::timeout(Duration::from_secs(1), open)
                .await
                .unwrap(),
            Err(PdfError::Closed)
        ));
        release.send(()).unwrap();
        let (pid, exited) = tokio::time::timeout(Duration::from_secs(2), late)
            .await
            .unwrap()
            .unwrap();
        tokio::time::timeout(Duration::from_secs(2), exited.cancelled())
            .await
            .unwrap();
        assert!(!pid.exists());
    }
    #[tokio::test]
    #[ignore = "uses the reader and PDFium from the installed Debian package"]
    async fn installed_document() {
        let resources = Path::new("/usr/lib/Ummka");
        let valid = include_bytes!("../../../scripts/native-http/fixtures/to-unicode.pdf");
        let locked = include_bytes!("../../../scripts/native-http/fixtures/locked.pdf");
        let lifetime = CancellationToken::new();
        use std::os::unix::process::CommandExt;
        // The installed binary checks that opening argv[0] is denied under its
        // policy. Supply a readable private marker, distinct from the PDF on fd 0.
        let profile = tempfile::tempdir().unwrap();
        let marker = profile.path().join("account-marker");
        std::fs::write(&marker, b"private fixture").unwrap();
        assert_eq!(std::fs::read(&marker).unwrap(), b"private fixture");
        let mut worker = Command::new(resources.join("pdf/ummka-pdf-reader"));
        worker.as_std_mut().arg0(marker);
        let (doc, count) =
            Document::open_with(&lifetime, move || Document::spawn(worker, source(valid)))
                .await
                .unwrap();
        assert_eq!(count, 4);
        let pid = process(&doc);
        let status = std::fs::read_to_string(pid.join("status")).unwrap();
        assert!(status.lines().any(|line| line == "NoNewPrivs:\t1"));
        assert!(status.lines().any(|line| line == "Seccomp:\t2"));
        let filters = |status: &str| -> u32 {
            status
                .lines()
                .find_map(|line| line.strip_prefix("Seccomp_filters:"))
                .unwrap()
                .trim()
                .parse()
                .unwrap()
        };
        let parent = std::fs::read_to_string("/proc/thread-self/status").unwrap();
        assert!(filters(&status) > filters(&parent));
        let exited = doc.exited.clone();
        drop(doc);
        tokio::time::timeout(Duration::from_secs(3), exited.cancelled())
            .await
            .unwrap();
        assert!(!pid.exists());
        for (bytes, expected) in [
            (locked.as_slice(), PdfError::Password),
            (&b"invalid"[..], PdfError::Invalid),
        ] {
            assert_eq!(
                Document::open(source(bytes), resources, &lifetime)
                    .await
                    .err(),
                Some(expected)
            );
        }
    }
}
