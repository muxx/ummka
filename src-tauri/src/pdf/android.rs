use super::{CardFrame, Page, PageSize, PdfError, Region, raster};
use jni::{
    Env, EnvUnowned, JavaVM,
    errors::{Result as JniResult, ThrowRuntimeExAndDefault},
    jni_mangle, jni_sig, jni_str,
    objects::{JObject, JString},
    refs::Global,
};
use serde::Deserialize;
use std::{
    fs::File,
    io::Seek,
    os::fd::AsRawFd,
    sync::{Arc, Mutex, OnceLock, Weak},
};

static CLIENT: OnceLock<Global<JObject<'static>>> = OnceLock::new();

#[jni_mangle("muxx.ummka.UmmkaApplication")]
pub fn initialize_pdf_client<'local>(
    mut env: EnvUnowned<'local>,
    _: JObject<'local>,
    client: JObject<'local>,
) {
    env.with_env(|env| {
        let client = env.new_global_ref(client)?;
        CLIENT.get_or_init(|| client);
        Ok::<(), jni::errors::Error>(())
    })
    .resolve::<ThrowRuntimeExAndDefault>();
}

fn attached<T>(call: impl FnOnce(&mut Env) -> JniResult<T>) -> Result<T, PdfError> {
    JavaVM::singleton()
        .and_then(|vm| vm.attach_current_thread(call))
        .map_err(|_| PdfError::Closed)
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Reply<T> {
    Error { error: PdfError },
    Ready(T),
}
fn decode<T: serde::de::DeserializeOwned>(wire: String) -> Result<T, PdfError> {
    match serde_json::from_str(&wire).map_err(|_| PdfError::Invalid)? {
        Reply::Ready(result) => Ok(result),
        Reply::Error { error } => Err(error),
    }
}
fn text<'local>(env: &mut Env<'local>, value: JObject<'local>) -> JniResult<String> {
    JString::cast_local(env, value)?.try_to_string(env)
}

// A session only remembers the batch weakly. Queued and running decodes own
// it, including a detached worker still draining a cancelled request's pipe.
#[derive(Default)]
pub(crate) struct ImageReaders(Mutex<Weak<ImageReader>>);

impl ImageReaders {
    pub(crate) fn acquire(&self) -> Arc<ImageReader> {
        let mut current = self.0.lock().unwrap();
        if let Some(reader) = current.upgrade() {
            return reader;
        }
        let reader = Arc::new(ImageReader::default());
        *current = Arc::downgrade(&reader);
        reader
    }
}

#[derive(Default)]
pub(crate) struct ImageReader(Mutex<Option<Binding>>);

impl ImageReader {
    pub(crate) fn read(
        &self,
        file: File,
        width: i32,
        height: i32,
        cancel: &tokio_util::sync::CancellationToken,
    ) -> Result<Vec<u8>, PdfError> {
        self.read_frame(file, width, height, cancel, || {})
    }

    pub(crate) fn read_frame(
        &self,
        mut file: File,
        width: i32,
        height: i32,
        cancel: &tokio_util::sync::CancellationToken,
        mut before_eof: impl FnMut(),
    ) -> Result<Vec<u8>, PdfError> {
        // Only the worker holding the decoder permit reaches Binder. A failed
        // read drops its connection, so the next file can start a fresh service.
        let mut slot = self.0.lock().unwrap();
        let mut receive = |binding: &Binding, file: &File| {
            raster::receive_image(width, height, |output| {
                if cancel.is_cancelled() {
                    return Err(PdfError::Closed);
                }
                render_image(&binding.0, file, width, height, output.as_raw_fd(), false)?;
                before_eof();
                Ok(())
            })
        };
        let reused = slot.is_some();
        let mut binding = match slot.take() {
            Some(binding) => binding,
            None => Binding::images()?,
        };
        let mut result = receive(&binding, &file);
        // A cached Binder can die before Android reports the disconnect.
        // Discard any partial frame and retry once on a new pipe.
        if reused && matches!(result, Err(PdfError::Closed)) {
            drop(binding);
            file.rewind().map_err(|_| PdfError::Storage)?;
            // Synchronous unbind can outlast the caller.
            if cancel.is_cancelled() {
                return Err(PdfError::Closed);
            }
            binding = Binding::images()?;
            result = receive(&binding, &file);
        }
        let pixels = result?;
        *slot = Some(binding);
        Ok(pixels)
    }
}

pub(crate) fn card_image_pixels(
    file: File,
    width: i32,
    height: i32,
) -> Result<CardFrame, PdfError> {
    let client = CLIENT.get().ok_or(PdfError::Storage)?;
    raster::receive_card_image(width, height, |output| {
        render_image(client, &file, width, height, output.as_raw_fd(), true)
    })
}

fn render_image(
    client: &Global<JObject<'static>>,
    file: &File,
    width: i32,
    height: i32,
    output: i32,
    card: bool,
) -> Result<(), PdfError> {
    decode(attached(|env| {
        let answer = env
            .call_method(
                client.as_obj(),
                jni_str!("image"),
                jni_sig!("(IIIIZ)Ljava/lang/String;"),
                &[
                    file.as_raw_fd().into(),
                    width.into(),
                    height.into(),
                    output.into(),
                    card.into(),
                ],
            )?
            .l()?;
        text(env, answer)
    })?)
}

struct Binding(Global<JObject<'static>>);

impl Binding {
    fn images() -> Result<Self, PdfError> {
        let client = CLIENT.get().ok_or(PdfError::Storage)?;
        attached(|env| {
            let value = env
                .call_method(
                    client.as_obj(),
                    jni_str!("imageBinding"),
                    jni_sig!("()Lmuxx/ummka/PdfBinding;"),
                    &[],
                )?
                .l()?;
            env.new_global_ref(value).map(Self)
        })
    }
}

impl Drop for Binding {
    fn drop(&mut self) {
        let _ = attached(|env| {
            env.call_method(self.0.as_obj(), jni_str!("close"), jni_sig!("()V"), &[])
                .map(|_| ())
        });
    }
}

pub(crate) struct Document {
    binding: Binding,
}
impl Document {
    pub(crate) fn open(file: File) -> Result<(Self, i32), PdfError> {
        #[derive(Deserialize)]
        struct Open {
            pages: i32,
        }
        let client = CLIENT.get().ok_or(PdfError::Storage)?;
        let binding = attached(|env| {
            let value = env
                .call_method(
                    client.as_obj(),
                    jni_str!("open"),
                    jni_sig!("(I)Lmuxx/ummka/PdfBinding;"),
                    &[file.as_raw_fd().into()],
                )?
                .l()?;
            env.new_global_ref(value)
        })?;
        let document = Self {
            binding: Binding(binding),
        };
        let answer = attached(|env| {
            let value = env
                .call_method(
                    document.binding.0.as_obj(),
                    jni_str!("result"),
                    jni_sig!(() -> JString),
                    &[],
                )?
                .l()?;
            text(env, value)
        })?;
        let open: Open = decode(answer)?;
        Ok((document, open.pages))
    }

    pub(crate) fn render(&self, number: i32, region: Region) -> Result<Vec<u8>, PdfError> {
        raster::receive(region.byte_length()?, |output| {
            decode(attached(|env| {
                let answer = env
                    .call_method(
                        self.binding.0.as_obj(),
                        jni_str!("render"),
                        jni_sig!("(IIIIIII)Ljava/lang/String;"),
                        &[
                            number.into(),
                            region.page_width.into(),
                            region.x.into(),
                            region.y.into(),
                            region.width.into(),
                            region.height.into(),
                            output.as_raw_fd().into(),
                        ],
                    )?
                    .l()?;
                text(env, answer)
            })?)
        })
    }

    pub(crate) fn size(&self, number: i32) -> Result<PageSize, PdfError> {
        self.describe(number, false)
    }

    pub(crate) fn read(&self, number: i32) -> Result<Page, PdfError> {
        self.describe(number, true)
    }

    fn describe<T: serde::de::DeserializeOwned>(
        &self,
        number: i32,
        include_text: bool,
    ) -> Result<T, PdfError> {
        decode(attached(|env| {
            let answer = env
                .call_method(
                    self.binding.0.as_obj(),
                    jni_str!("read"),
                    jni_sig!((int, boolean) -> JString),
                    &[number.into(), include_text.into()],
                )?
                .l()?;
            text(env, answer)
        })?)
    }
}
