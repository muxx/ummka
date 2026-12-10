use super::PdfError;
use std::{
    fs::File,
    os::{fd::OwnedFd, unix::net::UnixStream},
    path::Path,
    process::{Child, Command, Stdio},
    time::Duration,
};
use tokio::io::AsyncReadExt;
use tokio_util::sync::CancellationToken;

pub(crate) struct Document {
    child: Child,
    control: tokio::net::UnixStream,
}

impl Document {
    pub(crate) async fn open(
        file: File,
        resources: &Path,
        lifetime: &CancellationToken,
    ) -> Result<(Self, i32), PdfError> {
        if lifetime.is_cancelled() {
            return Err(PdfError::Closed);
        }
        let worker = Command::new(resources.join("pdf/ummka-pdf-reader"));
        Self::spawn(worker, file)?.opened(lifetime).await
    }

    fn spawn(mut worker: Command, file: File) -> Result<Self, PdfError> {
        let (reader, writer) = UnixStream::pair().map_err(|_| PdfError::Storage)?;
        reader
            .set_nonblocking(true)
            .map_err(|_| PdfError::Storage)?;
        let control = tokio::net::UnixStream::from_std(reader).map_err(|_| PdfError::Storage)?;
        let child = worker
            .env_clear()
            .current_dir("/")
            .stdin(file)
            .stdout(Stdio::from(OwnedFd::from(writer)))
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| PdfError::Storage)?;
        Ok(Self { child, control })
    }

    pub(crate) fn process_id(&self) -> rustix::process::Pid {
        rustix::process::Pid::from_child(&self.child)
    }

    pub(crate) fn exit_fd(&self) -> Result<tokio::io::unix::AsyncFd<OwnedFd>, PdfError> {
        use rustix::process::{PidfdFlags, pidfd_open};
        let pidfd =
            pidfd_open(self.process_id(), PidfdFlags::empty()).map_err(|_| PdfError::Storage)?;
        // SAFETY: AsyncFd exclusively owns this pidfd. Its raw descriptor stays
        // open and stable until AsyncFd unregisters and drops it.
        unsafe {
            tokio::io::unix::AsyncFd::register_with_interest(pidfd, tokio::io::Interest::READABLE)
        }
        .map_err(|_| PdfError::Storage)
    }

    async fn opened(mut self, lifetime: &CancellationToken) -> Result<(Self, i32), PdfError> {
        let reply = tokio::select! {
            biased;
            _ = lifetime.cancelled() => return Err(PdfError::Closed),
            result = tokio::time::timeout(Duration::from_secs(15), self.control.read_i32()) =>
                result.map_err(|_| PdfError::Storage)?.map_err(|_| PdfError::Storage)?,
        };
        match reply {
            1.. => Ok((self, reply)),
            -1 => Err(PdfError::Invalid),
            -2 => Err(PdfError::Password),
            -3 => Err(PdfError::Size),
            _ => Err(PdfError::Storage),
        }
    }
}

impl Drop for Document {
    fn drop(&mut self) {
        // This also covers cancellation of the opening future while PDFium is busy.
        let _ = self.child.kill();
        let _ = self.child.wait();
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
        PathBuf::from(format!("/proc/{}", document.child.id()))
    }
    #[tokio::test]
    async fn cancels_pending_open_and_reaps_worker_on_eof() {
        let lifetime = CancellationToken::new();
        let mut waiting = Command::new("/bin/sleep");
        waiting.arg("60");
        let pending = Document::spawn(waiting, source(b"")).unwrap();
        let pid = process(&pending);
        let (result, ()) =
            tokio::join!(biased; pending.opened(&lifetime), async { lifetime.cancel() });
        assert!(matches!(result, Err(PdfError::Closed)));
        assert!(!pid.exists());

        let exited = Document::spawn(Command::new("/bin/false"), source(b"")).unwrap();
        let pid = process(&exited);
        assert!(matches!(
            exited.opened(&CancellationToken::new()).await,
            Err(PdfError::Storage)
        ));
        assert!(!pid.exists());
    }
    #[tokio::test]
    #[ignore = "uses the reader and PDFium from the installed Debian package"]
    async fn installed_document() {
        let resources = Path::new("/usr/lib/Ummka");
        let valid = include_bytes!("../../../scripts/native-http/fixtures/to-unicode.pdf");
        let locked = include_bytes!("../../../scripts/native-http/fixtures/locked.pdf");
        let lifetime = CancellationToken::new();
        let (doc, count) = Document::open(source(valid), resources, &lifetime)
            .await
            .unwrap();
        assert_eq!(count, 4);
        let pid = process(&doc);
        let status = std::fs::read_to_string(pid.join("status")).unwrap();
        assert!(status.lines().any(|line| line == "NoNewPrivs:\t1"));
        assert!(status.lines().any(|line| line == "Seccomp:\t2"));
        drop(doc);
        assert!(!pid.exists());
        let pending = Document::spawn(
            Command::new(resources.join("pdf/ummka-pdf-reader")),
            source(valid),
        )
        .unwrap();
        let pid = process(&pending);
        let cancelled = CancellationToken::new();
        cancelled.cancel();
        assert!(matches!(
            pending.opened(&cancelled).await,
            Err(PdfError::Closed)
        ));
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
