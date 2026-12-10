use std::{
    io,
    sync::atomic::{AtomicU64, Ordering},
    time::Duration,
};

// Only the host can renew this budget. The clock measures the reader's CPU,
// including time spent outside an outstanding request.
pub(super) struct CpuBudget {
    clock: libc::clockid_t,
    checkpoint: AtomicU64,
    limit: Duration,
}

impl CpuBudget {
    pub(super) fn new(pid: u32, limit: Duration) -> io::Result<Self> {
        let mut clock = 0;
        // SAFETY: clock is writable. The supervisor owns this unreaped child.
        let error = unsafe { libc::clock_getcpuclockid(pid as libc::pid_t, &mut clock) };
        if error != 0 {
            return Err(io::Error::from_raw_os_error(error));
        }
        Ok(Self {
            clock,
            checkpoint: AtomicU64::new(0),
            limit,
        })
    }

    pub(super) fn consumed(&self) -> io::Result<u64> {
        let mut stamp = libc::timespec {
            tv_sec: 0,
            tv_nsec: 0,
        };
        // SAFETY: stamp is writable. A clock whose process has exited returns an error.
        if unsafe { libc::clock_gettime(self.clock, &mut stamp) } != 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(stamp.tv_sec as u64 * 1_000_000_000 + stamp.tv_nsec as u64)
    }

    fn remaining(&self, now: u64) -> Duration {
        let elapsed = now.saturating_sub(self.checkpoint.load(Ordering::Acquire));
        self.limit.saturating_sub(Duration::from_nanos(elapsed))
    }

    pub(super) fn complete(&self) -> io::Result<()> {
        let now = self.consumed()?;
        if self.remaining(now).is_zero() {
            return Err(io::ErrorKind::TimedOut.into());
        }
        self.checkpoint.store(now, Ordering::Release);
        Ok(())
    }

    pub(super) async fn exhausted(&self) {
        while let Ok(now) = self.consumed() {
            let remaining = self.remaining(now);
            if remaining.is_zero() {
                break;
            }
            // The sandboxed decoder has one thread, so it cannot consume a
            // second of CPU in less than a second of wall time.
            tokio::time::sleep(remaining).await;
        }
    }
}
