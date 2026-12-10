mod cpu;
pub(super) mod image;
#[cfg(test)]
mod raster_tests;
use super::{Page, PageSize, PdfError, Region};
use cpu::CpuBudget;
const CPU_LIMIT: Duration = Duration::from_secs(10);
use std::{
    fs::File,
    io,
    os::{fd::OwnedFd, unix::net::UnixStream},
    path::Path,
    process::Stdio,
    sync::Arc,
    time::Duration,
};
use tokio::sync::oneshot;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
    sync::Mutex,
};
use tokio_util::sync::{CancellationToken, DropGuard};

#[cfg(test)]
tokio::task_local! {
    pub(crate) static PAUSE_RASTER_AFTER_PIXEL: tokio::sync::mpsc::UnboundedSender<[u8; 4]>;
    pub(crate) static ON_READER_SPAWN: Box<dyn Fn(rustix::process::Pid) + Send + Sync>;
}

pub(crate) struct Document {
    pub(crate) client: PageClient,
    _stop: DropGuard,
    pub(crate) exited: CancellationToken,
    #[cfg(test)]
    pub(crate) pid: rustix::process::Pid,
}

// A request borrows the socket independently of the document's process lifetime.
// Dropping the document can therefore stop a worker in the middle of any reply.
#[derive(Clone)]
pub(crate) struct PageClient {
    budget: Arc<CpuBudget>,
    control: Arc<Mutex<tokio::net::UnixStream>>,
    stop: CancellationToken,
}

impl PageClient {
    pub(crate) async fn size(self, number: i32) -> Result<PageSize, PdfError> {
        Ok(self.page(number, false).await?.size)
    }

    pub(crate) async fn read(self, number: i32) -> Result<Page, PdfError> {
        self.page(number, true).await
    }

    pub(crate) async fn render(self, number: i32, region: Region) -> Result<Vec<u8>, PdfError> {
        let length = region.byte_length()?;
        self.request(
            b'R',
            &[
                number,
                region.page_width,
                region.x,
                region.y,
                region.width,
                region.height,
            ],
            async move |socket| {
                let mut rgba = vec![0; length];
                #[cfg(test)]
                if let Ok(notify) = PAUSE_RASTER_AFTER_PIXEL.try_with(Clone::clone) {
                    let mut pixel = [0; 4];
                    socket.read_exact(&mut pixel).await?;
                    notify.send(pixel).unwrap();
                    // The command remains inside the real socket transfer until closed.
                    std::future::pending::<()>().await;
                }
                socket.read_exact(&mut rgba).await?;
                Ok(Ok(rgba))
            },
        )
        .await
    }

    async fn page(self, number: i32, text: bool) -> Result<Page, PdfError> {
        self.request(
            if text { b'T' } else { b'S' },
            &[number],
            async move |socket| page_reply(socket, text).await,
        )
        .await
    }

    async fn request<T>(
        self,
        command: u8,
        fields: &[i32],
        body: impl AsyncFnOnce(&mut tokio::net::UnixStream) -> io::Result<Result<T, PdfError>>,
    ) -> Result<T, PdfError> {
        let mut socket = self.control.lock().await;
        if self.stop.is_cancelled() {
            return Err(PdfError::Closed);
        }
        // Once a command starts, abandoning a partial frame must retire this socket.
        let interrupted = self.stop.clone().drop_guard();
        let reply = tokio::time::timeout(Duration::from_secs(15), async {
            let mut frame = Vec::with_capacity(1 + 4 * fields.len());
            frame.push(command);
            for field in fields {
                frame.extend_from_slice(&field.to_be_bytes());
            }
            socket.write_all(&frame).await?;
            match socket.read_i32().await? {
                0 => body(&mut socket).await,
                -1 => Ok(Err(PdfError::Invalid)),
                -4 => Ok(Err(PdfError::Storage)),
                -5 => Ok(Err(PdfError::Page)),
                -6 if command == b'T' => Ok(Err(PdfError::TextLimit)),
                -7 if command == b'R' => Ok(Err(PdfError::RasterBounds)),
                _ => Err(io::ErrorKind::InvalidData.into()),
            }
        })
        .await
        .map_err(|_| PdfError::Storage)?
        .map_err(|_| PdfError::Storage)?;
        self.budget.complete().map_err(|_| PdfError::Storage)?;
        interrupted.disarm();
        reply
    }
}

async fn page_reply(
    socket: &mut tokio::net::UnixStream,
    text: bool,
) -> io::Result<Result<Page, PdfError>> {
    let width = f64::from(socket.read_f32().await?);
    let height = f64::from(socket.read_f32().await?);
    if !width.is_finite() || !height.is_finite() || width <= 0.0 || height <= 0.0 {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let content = if text {
        let count = socket.read_u32().await?;
        if count > 65_536 {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let mut bytes = vec![0; count as usize * 2];
        socket.read_exact(&mut bytes).await?;
        let units = bytes
            .chunks_exact(2)
            .map(|p| u16::from_be_bytes([p[0], p[1]]));
        let Ok(content) = char::decode_utf16(units).collect::<Result<String, _>>() else {
            // The complete frame was consumed. Other pages can still be read.
            return Ok(Err(PdfError::Invalid));
        };
        content
    } else {
        String::new()
    };
    Ok(Ok(Page {
        size: PageSize { width, height },
        text: content,
    }))
}

fn terminate_with_parent(worker: &mut std::process::Command) {
    use std::os::unix::process::CommandExt;
    let parent = rustix::process::getpid();
    // SAFETY: only async-signal-safe Linux system calls run between fork and exec.
    unsafe {
        worker.pre_exec(move || {
            rustix::process::set_parent_process_death_signal(Some(rustix::process::Signal::KILL))?;
            if rustix::process::getppid() != Some(parent) {
                return Err(io::ErrorKind::BrokenPipe.into());
            }
            Ok(())
        });
    }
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
            // Linux ties a parent-death signal to the thread that called exec.
            // Keep that thread alive through reaping, even if opening is cancelled.
            let (send, receive) = oneshot::channel();
            let runtime = tokio::runtime::Handle::current();
            std::thread::Builder::new()
                .name("ummka-pdf".into())
                .spawn(move || {
                    let _enter = runtime.enter();
                    let result = launch();
                    let exited = result.as_ref().ok().map(|doc| doc.exited.clone());
                    let _ = send.send(result);
                    if let Some(exited) = exited {
                        runtime.block_on(exited.cancelled());
                    }
                })
                .map_err(|_| PdfError::Storage)?;
            let document = receive.await.map_err(|_| PdfError::Storage)??;
            document.read_pages().await
        };
        tokio::select! {
            biased;
            _ = lifetime.cancelled() => Err(PdfError::Closed),
            result = tokio::time::timeout(Duration::from_secs(15), open) => result.map_err(|_| PdfError::Storage)?,
        }
    }

    fn spawn(worker: Command, file: File) -> Result<Self, PdfError> {
        Self::spawn_with_limit(worker, file, CPU_LIMIT)
    }

    fn spawn_with_limit(
        mut worker: Command,
        file: File,
        limit: Duration,
    ) -> Result<Self, PdfError> {
        terminate_with_parent(worker.as_std_mut());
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
        let budget = match CpuBudget::new(child.id().unwrap(), limit) {
            Ok(budget) => Arc::new(budget),
            Err(_) => {
                let _ = child.start_kill();
                tokio::spawn(async move {
                    let _ = child.wait().await;
                });
                return Err(PdfError::Storage);
            }
        };
        let monitor = budget.clone();
        #[cfg(test)]
        let pid =
            rustix::process::Pid::from_raw(i32::try_from(child.id().unwrap()).unwrap()).unwrap();
        let stop = CancellationToken::new();
        let closed = stop.clone();
        let exited = CancellationToken::new();
        let reaped = exited.clone().drop_guard();
        // One task owns the OS child until wait completes. Closing the document
        // signals the supervisor even if a page request still owns the socket.
        tokio::spawn(async move {
            let _reaped = reaped;
            tokio::select! {
                _ = closed.cancelled() => {},
                _ = monitor.exhausted() => {},
                _ = child.wait() => return,
            }
            let _ = child.start_kill();
            let _ = child.wait().await;
        });
        Ok(Self {
            client: PageClient {
                budget,
                control: Arc::new(Mutex::new(control)),
                stop: stop.clone(),
            },
            _stop: stop.drop_guard(),
            exited,
            #[cfg(test)]
            pid,
        })
    }

    async fn read_pages(self) -> Result<(Self, i32), PdfError> {
        #[cfg(test)]
        let _ = ON_READER_SPAWN.try_with(|notify| notify(self.pid));
        self.client
            .control
            .lock()
            .await
            .write_u8(b'O')
            .await
            .map_err(|_| PdfError::Storage)?;
        self.open_reply().await
    }

    async fn open_reply(self) -> Result<(Self, i32), PdfError> {
        let reply = self
            .client
            .control
            .lock()
            .await
            .read_i32()
            .await
            .map_err(|_| PdfError::Storage)?;
        match reply {
            1.. => {
                self.client
                    .budget
                    .complete()
                    .map_err(|_| PdfError::Storage)?;
                Ok((self, reply))
            }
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
    #[tokio::test]
    async fn a_reaped_reader_preserves_its_terminal_open_status() {
        for (byte, expected) in [
            (255, PdfError::Invalid),
            (254, PdfError::Password),
            (253, PdfError::Size),
        ] {
            let mut worker = Command::new("/bin/sh");
            worker.arg("-c").arg(format!(
                r#"dd bs=1 count=1 <&1 >/dev/null 2>/dev/null; printf '\377\377\377\{byte:03o}'"#
            ));
            let reader = Document::spawn(worker, source(b"")).unwrap();
            reader
                .client
                .control
                .lock()
                .await
                .write_u8(b'O')
                .await
                .unwrap();
            tokio::time::timeout(Duration::from_secs(3), reader.exited.cancelled())
                .await
                .unwrap();
            assert!(reader.client.budget.consumed().is_err());
            assert_eq!(reader.open_reply().await.err(), Some(expected));
        }
    }

    #[tokio::test]
    async fn losing_the_launch_thread_terminates_its_reader() {
        let runtime = tokio::runtime::Handle::current();
        let reader = std::thread::spawn(move || {
            let _enter = runtime.enter();
            let mut worker = Command::new("/bin/sleep");
            worker.arg("60");
            Document::spawn(worker, source(b"")).unwrap()
        })
        .join()
        .unwrap();
        let path = process(&reader);
        // Keep the control socket and stop sender alive across thread exit.
        tokio::time::timeout(Duration::from_secs(3), reader.exited.cancelled())
            .await
            .unwrap();
        assert!(!path.exists());
    }

    #[tokio::test]
    async fn one_over_budget_request_stops_and_reaps_the_reader() {
        let mut worker = Command::new("/bin/sh");
        // Reply to Open, then simulate a decoder that cannot finish its page.
        worker.arg("-c").arg(r#"dd bs=1 count=1 <&1 >/dev/null 2>/dev/null; printf '\000\000\000\001'; dd bs=1 count=5 <&1 >/dev/null 2>/dev/null; while :; do :; done"#);
        let lifetime = CancellationToken::new();
        let (reader, count) = Document::open_with(&lifetime, move || {
            Document::spawn_with_limit(worker, source(b""), Duration::from_millis(250))
        })
        .await
        .unwrap();
        assert_eq!(count, 1);
        let path = process(&reader);
        tokio::time::timeout(Duration::from_secs(5), async {
            assert!(reader.client.clone().read(1).await.is_err());
            reader.exited.cancelled().await;
        })
        .await
        .unwrap();
        assert!(!path.exists());
        assert!(!lifetime.is_cancelled());
    }

    #[tokio::test]
    async fn invalid_page_text_preserves_the_next_request() {
        let (socket, mut worker) = tokio::net::UnixStream::pair().unwrap();
        let client = PageClient {
            budget: Arc::new(CpuBudget::new(std::process::id(), Duration::MAX).unwrap()),
            control: Arc::new(Mutex::new(socket)),
            stop: CancellationToken::new(),
        };
        let replies = async {
            for (command, number) in [(b'T', 1), (b'S', 2)] {
                assert_eq!(worker.read_u8().await.unwrap(), command);
                assert_eq!(worker.read_i32().await.unwrap(), number);
                worker.write_i32(0).await.unwrap();
                worker.write_f32(200.0).await.unwrap();
                worker.write_f32(300.0).await.unwrap();
                if command == b'T' {
                    worker.write_u32(1).await.unwrap();
                    worker.write_u16(0xd800).await.unwrap();
                }
            }
        };
        tokio::join!(replies, async {
            assert_eq!(client.clone().read(1).await.unwrap_err(), PdfError::Invalid);
            assert_eq!(client.size(2).await.unwrap().width, 200.0);
        });
    }

    #[tokio::test]
    async fn oversized_or_abandoned_reply_retires_the_socket() {
        for oversized in [true, false] {
            let (socket, mut worker) = tokio::net::UnixStream::pair().unwrap();
            let client = PageClient {
                budget: Arc::new(CpuBudget::new(std::process::id(), Duration::MAX).unwrap()),
                control: Arc::new(Mutex::new(socket)),
                stop: CancellationToken::new(),
            };
            let pending = tokio::spawn(client.clone().read(1));
            assert_eq!(worker.read_u8().await.unwrap(), b'T');
            assert_eq!(worker.read_i32().await.unwrap(), 1);
            worker.write_i32(0).await.unwrap();
            worker.write_f32(200.0).await.unwrap();
            worker.write_f32(300.0).await.unwrap();
            if oversized {
                worker.write_u32(u32::MAX).await.unwrap();
                assert_eq!(pending.await.unwrap().unwrap_err(), PdfError::Storage);
            } else {
                worker.write_u32(10).await.unwrap();
                worker.write_u8(0).await.unwrap();
                pending.abort();
                assert!(pending.await.unwrap_err().is_cancelled());
            }
            assert!(client.stop.is_cancelled());
            assert_eq!(client.size(1).await.unwrap_err(), PdfError::Closed);
        }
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
        let client = &doc.client;
        assert_eq!(client.clone().read(1).await.unwrap().text, "𝄞Я\r\nxЯ𝄞");
        assert_eq!(
            client.clone().read(2).await.unwrap().text,
            format!("{}𝄞Я", "x".repeat(1023))
        );
        assert_eq!(
            client.clone().read(3).await.unwrap().text,
            "𝄞".repeat(32768)
        );
        assert_eq!(
            client.clone().read(4).await.unwrap_err(),
            PdfError::TextLimit
        );
        assert!(client.clone().size(4).await.unwrap().width > 0.0);
        // A book may consume more than ten CPU seconds over successful requests.
        // Measure the actual worker clock so a fast runner cannot skip the boundary.
        let start = client.budget.consumed().unwrap();
        tokio::time::timeout(Duration::from_secs(120), async {
            while client.budget.consumed().unwrap() - start <= CPU_LIMIT.as_nanos() as u64 {
                assert_eq!(
                    client
                        .clone()
                        .read(3)
                        .await
                        .unwrap()
                        .text
                        .encode_utf16()
                        .count(),
                    65_536
                );
            }
        })
        .await
        .unwrap();
        assert_eq!(client.clone().read(1).await.unwrap().text, "𝄞Я\r\nxЯ𝄞");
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

    #[tokio::test]
    #[ignore = "uses the installed Debian reader and the Android page fixtures"]
    async fn installed_pages() {
        let resources = Path::new("/usr/lib/Ummka");
        let valid = include_bytes!("../../../scripts/native-http/fixtures/to-unicode.pdf");
        let lifetime = CancellationToken::new();
        let profile = tempfile::tempdir().unwrap();
        let path = profile.path().join("attachment.pdf");
        std::fs::copy("/tmp/ummka-fixture-pages.pdf", &path).unwrap();
        let (reader, pages) = Document::open(File::open(&path).unwrap(), resources, &lifetime)
            .await
            .unwrap();
        assert_eq!(pages, 5);
        let replacement = profile.path().join("replacement.pdf");
        std::fs::write(&replacement, valid).unwrap();
        std::fs::rename(replacement, &path).unwrap();
        let client = &reader.client;
        let (size, text) = tokio::join!(client.clone().size(2), client.clone().read(2));
        let size = size.unwrap();
        let page = text.unwrap();
        assert_eq!((size.width, size.height), (200.0, 300.0));
        assert_eq!(
            (page.size.width, page.size.height),
            (size.width, size.height)
        );
        assert_eq!(page.text, "Polar page two");
        assert_eq!(client.clone().read(3).await.unwrap().text, "");
        assert_eq!(
            client.clone().read(4).await.unwrap_err(),
            PdfError::TextLimit
        );
        assert_eq!(
            client.clone().read(5).await.unwrap().text,
            "x".repeat(65536)
        );
        assert_eq!(client.clone().size(0).await.unwrap_err(), PdfError::Page);
        assert_eq!(client.clone().read(6).await.unwrap_err(), PdfError::Page);
        interrupted_read(reader, false).await;
        // A nonprinting glyph begins the second extraction block on every page.
        let omitted = include_bytes!("../../../scripts/native-http/fixtures/omitted-text.pdf");
        let (reader, _) = Document::open(source(omitted), resources, &lifetime)
            .await
            .unwrap();
        for (page, units) in [(1, 2049), (2, 65_536)] {
            assert_eq!(
                reader.client.clone().read(page).await.unwrap().text,
                format!("{}Яx", "x".repeat(units - 2))
            );
        }
        assert_eq!(
            reader.client.clone().read(3).await.unwrap_err(),
            PdfError::TextLimit
        );
        drop(reader);
        let (reader, _) = Document::open(source(valid), resources, &lifetime)
            .await
            .unwrap();
        interrupted_read(reader, true).await;
    }

    async fn interrupted_read(reader: Document, crash: bool) {
        // A stopped child cannot answer. Closing the document must still interrupt
        // the in-flight socket read and let the supervisor reap the process.
        use rustix::process::{Signal, WaitOptions, kill_process, waitpid};
        kill_process(reader.pid, Signal::STOP).unwrap();
        assert!(
            waitpid(Some(reader.pid), WaitOptions::UNTRACED)
                .unwrap()
                .unwrap()
                .1
                .stopped()
        );
        let client = reader.client.clone();
        let pending = client.clone().read(1);
        tokio::pin!(pending);
        tokio::select! { biased; _ = &mut pending => panic!("stopped reader replied"), _ = std::future::ready(()) => {} }
        assert!(client.control.try_lock().is_err());
        let exited = reader.exited.clone();
        if crash {
            kill_process(reader.pid, Signal::KILL).unwrap();
        } else {
            drop(reader);
        }
        tokio::time::timeout(Duration::from_secs(3), async {
            assert!(pending.await.is_err());
            exited.cancelled().await;
        })
        .await
        .unwrap();
    }
}
