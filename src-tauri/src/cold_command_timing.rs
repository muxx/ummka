use std::sync::Mutex;
use std::time::Instant;

struct Trace {
    origin: Instant,
    samples: Vec<(&'static str, u128, u128)>,
}
static TRACE: Mutex<Option<Trace>> = Mutex::new(None);

pub(crate) fn begin() {
    *TRACE.lock().unwrap() = Some(Trace {
        origin: Instant::now(),
        samples: Vec::new(),
    });
}

pub(crate) fn finish() {
    let trace = TRACE.lock().unwrap().take();
    if let Some(trace) = trace {
        for (command, start, end) in trace.samples {
            println!("UMMKA_COLD_NATIVE {command} {start} {end}");
        }
    }
}

pub(crate) struct Command {
    label: &'static str,
    start: Instant,
    origin: Instant,
}

pub(crate) fn measure(label: &'static str) -> Option<Command> {
    let origin = TRACE.lock().unwrap().as_ref()?.origin;
    Some(Command {
        label,
        start: Instant::now(),
        origin,
    })
}

impl Drop for Command {
    fn drop(&mut self) {
        let end = Instant::now();
        if let Some(trace) = TRACE.lock().unwrap().as_mut() {
            if trace.origin == self.origin && trace.samples.len() < 128 {
                trace.samples.push((
                    self.label,
                    self.start.duration_since(self.origin).as_millis(),
                    end.duration_since(self.origin).as_millis(),
                ));
            }
        }
    }
}
