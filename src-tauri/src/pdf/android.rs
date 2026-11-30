use super::{CardFrame, Page, PageSize, PdfError, Region, raster};
use jni::{
    Env, EnvUnowned, JavaVM,
    errors::{Result as JniResult, ThrowRuntimeExAndDefault},
    jni_mangle, jni_sig, jni_str,
    objects::{JObject, JString},
    refs::Global,
};
use serde::Deserialize;
use std::{fs::File, os::fd::AsRawFd, sync::OnceLock};

static CLIENT: OnceLock<Global<JObject<'static>>> = OnceLock::new();

#[jni_mangle("io.github.muxx.ummka.dev.UmmkaApplication")]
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

pub(crate) fn image_pixels(file: File, width: i32, height: i32) -> Result<Vec<u8>, PdfError> {
    raster::receive_image(width, height, |output| {
        render_image(&file, width, height, output.as_raw_fd(), false)
    })
}

pub(crate) fn card_image_pixels(
    file: File,
    width: i32,
    height: i32,
) -> Result<CardFrame, PdfError> {
    raster::receive_card_image(width, height, |output| {
        render_image(&file, width, height, output.as_raw_fd(), true)
    })
}

fn render_image(
    file: &File,
    width: i32,
    height: i32,
    output: i32,
    card: bool,
) -> Result<(), PdfError> {
    let client = CLIENT.get().ok_or(PdfError::Storage)?;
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

pub(crate) struct Document(Global<JObject<'static>>);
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
                    jni_sig!("(I)Lio/github/muxx/ummka/dev/PdfBinding;"),
                    &[file.as_raw_fd().into()],
                )?
                .l()?;
            env.new_global_ref(value)
        })?;
        let document = Self(binding);
        let answer = attached(|env| {
            let value = env
                .call_method(
                    document.0.as_obj(),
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
                        self.0.as_obj(),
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
                    self.0.as_obj(),
                    jni_str!("read"),
                    jni_sig!((int, boolean) -> JString),
                    &[number.into(), include_text.into()],
                )?
                .l()?;
            text(env, answer)
        })?)
    }
}
impl Drop for Document {
    fn drop(&mut self) {
        let _ = attached(|env| {
            env.call_method(self.0.as_obj(), jni_str!("close"), jni_sig!("()V"), &[])
                .map(|_| ())
        });
    }
}
