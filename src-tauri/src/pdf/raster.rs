use super::PdfError;
use serde::Deserialize;
#[cfg(any(target_os = "macos", target_os = "android"))]
use std::{io, os::fd::AsFd, thread};

#[cfg(any(target_os = "linux", target_os = "macos", target_os = "android"))]
use std::io::Read;

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Region {
    pub(crate) page_width: i32,
    pub(crate) x: i32,
    pub(crate) y: i32,
    pub(crate) width: i32,
    pub(crate) height: i32,
}

impl Region {
    pub(crate) fn byte_length(self) -> Result<usize, PdfError> {
        if !(1..=16_777_215).contains(&self.page_width)
            || !(1..=1024).contains(&self.width)
            || !(1..=1024).contains(&self.height)
            || !(0..=self.page_width - self.width).contains(&self.x)
            || !(0..=16_777_215 - self.height).contains(&self.y)
        {
            return Err(PdfError::RasterBounds);
        }
        Ok(self.width as usize * self.height as usize * 4)
    }
}

// The writer lives in PDFKit's XPC service or Android's isolated PDFium process.
// Drain concurrently: a region can be larger than the OS pipe buffer.
#[cfg(any(target_os = "macos", target_os = "android"))]
pub(super) fn receive(
    length: usize,
    render: impl FnOnce(std::os::fd::BorrowedFd<'_>) -> Result<(), PdfError>,
) -> Result<Vec<u8>, PdfError> {
    transfer(render, move |reader| {
        read_exact_body(reader, vec![0; length], 0)
    })
}

#[cfg(any(target_os = "linux", target_os = "macos", target_os = "android"))]
fn read_exact_body(
    reader: &mut impl Read,
    mut image: Vec<u8>,
    start: usize,
) -> Result<Vec<u8>, PdfError> {
    reader
        .read_exact(&mut image[start..])
        .map_err(|_| PdfError::Storage)?;
    let mut extra = [0];
    if reader.read(&mut extra).map_err(|_| PdfError::Storage)? != 0 {
        return Err(PdfError::Invalid);
    }
    Ok(image)
}

#[cfg(any(target_os = "macos", target_os = "android"))]
pub(super) fn receive_image(
    max_width: i32,
    max_height: i32,
    render: impl FnOnce(std::os::fd::BorrowedFd<'_>) -> Result<(), PdfError>,
) -> Result<Vec<u8>, PdfError> {
    transfer(render, move |reader| {
        read_image(reader, max_width, max_height)
    })
}

#[cfg(any(target_os = "linux", target_os = "macos", target_os = "android"))]
pub(super) fn read_image(
    reader: &mut impl Read,
    max_width: i32,
    max_height: i32,
) -> Result<Vec<u8>, PdfError> {
    let mut header = [0; 8];
    reader
        .read_exact(&mut header)
        .map_err(|_| PdfError::Storage)?;
    let width = i32::from_le_bytes(header[..4].try_into().unwrap());
    let height = i32::from_le_bytes(header[4..].try_into().unwrap());
    let pixels = i64::from(width) * i64::from(height);
    if !(1..=max_width).contains(&width)
        || !(1..=max_height).contains(&height)
        || pixels > 1_048_576
    {
        return Err(PdfError::RasterBounds);
    }
    let mut image = vec![0; 8 + 4 * pixels as usize];
    image[..8].copy_from_slice(&header);
    read_exact_body(reader, image, 8)
}

#[cfg(any(target_os = "linux", target_os = "macos", target_os = "android"))]
#[repr(i32)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum CardImageFormat {
    Png = 1,
    Jpeg = 2,
    Gif = 3,
    Webp = 4,
    Avif = 5,
    Heif = 6,
    Bmp = 7,
    Tiff = 8,
}

#[cfg(any(target_os = "linux", target_os = "macos", target_os = "android"))]
impl TryFrom<i32> for CardImageFormat {
    type Error = PdfError;

    fn try_from(tag: i32) -> Result<Self, Self::Error> {
        match tag {
            1 => Ok(Self::Png),
            2 => Ok(Self::Jpeg),
            3 => Ok(Self::Gif),
            4 => Ok(Self::Webp),
            5 => Ok(Self::Avif),
            6 => Ok(Self::Heif),
            7 => Ok(Self::Bmp),
            8 => Ok(Self::Tiff),
            _ => Err(PdfError::Invalid),
        }
    }
}

#[cfg(any(target_os = "linux", target_os = "macos", target_os = "android"))]
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct CardFrame {
    pub(crate) source_width: u32,
    pub(crate) source_height: u32,
    pub(crate) format: CardImageFormat,
    pub(crate) width: u32,
    pub(crate) height: u32,
    pub(crate) rgba: Vec<u8>,
}

#[cfg(any(target_os = "macos", target_os = "android"))]
pub(super) fn receive_card_image(
    max_width: i32,
    max_height: i32,
    render: impl FnOnce(std::os::fd::BorrowedFd<'_>) -> Result<(), PdfError>,
) -> Result<CardFrame, PdfError> {
    transfer(render, move |reader| {
        read_card_image(reader, max_width, max_height)
    })
}

#[cfg(any(target_os = "linux", target_os = "macos", target_os = "android"))]
pub(super) fn read_card_image(
    reader: &mut impl Read,
    max_width: i32,
    max_height: i32,
) -> Result<CardFrame, PdfError> {
    let mut header = [0; 20];
    reader
        .read_exact(&mut header)
        .map_err(|_| PdfError::Storage)?;
    let [source_width, source_height, format, width, height] = std::array::from_fn(|index| {
        let start = index * 4;
        i32::from_le_bytes(header[start..start + 4].try_into().unwrap())
    });
    let pixels = i64::from(width) * i64::from(height);
    if !(1..=max_width.min(source_width)).contains(&width)
        || !(1..=max_height.min(source_height)).contains(&height)
        || pixels > 1_048_576
        || i64::from(source_width) * i64::from(source_height) > 33_177_600
    {
        return Err(PdfError::RasterBounds);
    }
    Ok(CardFrame {
        source_width: source_width as u32,
        source_height: source_height as u32,
        format: CardImageFormat::try_from(format)?,
        width: width as u32,
        height: height as u32,
        rgba: read_exact_body(reader, vec![0; 4 * pixels as usize], 0)?,
    })
}

#[cfg(any(target_os = "macos", target_os = "android"))]
fn transfer<T: Send>(
    render: impl FnOnce(std::os::fd::BorrowedFd<'_>) -> Result<(), PdfError>,
    read: impl FnOnce(&mut io::PipeReader) -> Result<T, PdfError> + Send,
) -> Result<T, PdfError> {
    let (mut reader, writer) = io::pipe().map_err(|_| PdfError::Storage)?;
    thread::scope(|scope| {
        let receive = thread::Builder::new()
            .name("reader-pixels".into())
            .spawn_scoped(scope, move || read(&mut reader))
            .map_err(|_| PdfError::Storage)?;
        let produced = render(writer.as_fd());
        drop(writer);
        let image = receive.join().map_err(|_| PdfError::Storage)?;
        match (produced, image) {
            // Rejecting a frame can close the pipe before the writer finishes.
            (Err(PdfError::Storage), Err(error @ (PdfError::Invalid | PdfError::RasterBounds)))
            | (Err(error), _) => Err(error),
            (Ok(()), image) => image,
        }
    })
}

#[cfg(all(test, any(target_os = "macos", target_os = "android")))]
mod tests {
    use super::*;
    use std::fs::File;
    use std::io::Write;

    #[test]
    fn region_validates_physical_limits_without_overflow() {
        let r = Region {
            page_width: 16_777_215,
            x: 16_777_215 - 1024,
            y: 16_777_215 - 1024,
            width: 1024,
            height: 1024,
        };
        assert_eq!(r.byte_length(), Ok(4 * 1024 * 1024));
        for bad in [
            Region { x: i32::MAX, ..r },
            Region { y: i32::MIN, ..r },
            Region { x: r.x + 1, ..r },
            Region { y: r.y + 1, ..r },
            Region {
                width: i32::MIN,
                ..r
            },
            Region {
                height: i32::MAX,
                ..r
            },
            Region { page_width: 0, ..r },
        ] {
            assert_eq!(bad.byte_length(), Err(PdfError::RasterBounds));
        }
    }

    #[test]
    fn receives_exact_bytes_larger_than_pipe_capacity_and_preserves_renderer_errors() {
        let bytes = vec![123; 4 * 1024 * 1024];
        let send = |fd: std::os::fd::BorrowedFd<'_>, slice: &[u8]| {
            File::from(fd.try_clone_to_owned().unwrap())
                .write_all(slice)
                .map_err(|_| PdfError::Storage)
        };
        assert_eq!(receive(bytes.len(), |fd| send(fd, &bytes)).unwrap(), bytes);
        assert_eq!(
            receive(4, |fd| send(fd, &[1, 2, 3])),
            Err(PdfError::Storage)
        );
        assert_eq!(
            receive(4, |fd| send(fd, &[1, 2, 3, 4, 5])),
            Err(PdfError::Invalid)
        );
        assert_eq!(receive(4, |_| Err(PdfError::Closed)), Err(PdfError::Closed));
    }
    #[test]
    fn attachment_frame_validates_the_header_before_allocating_and_checks_exact_payload() {
        let read = |w: i32, h: i32, body: &[u8]| {
            receive_image(5000, 1024, |fd| {
                let mut out = File::from(fd.try_clone_to_owned().unwrap());
                out.write_all(&[w.to_le_bytes(), h.to_le_bytes()].concat())
                    .and_then(|_| out.write_all(body))
                    .map_err(|_| PdfError::Storage)
            })
        };
        assert_eq!(read(2, 1, &[3; 8]).unwrap().len(), 16);
        for (w, h) in [(-1, -1), (0, 1), (5001, 1), (1, 1025), (4096, 1024)] {
            assert_eq!(read(w, h, &[]), Err(PdfError::RasterBounds));
        }
        let oversized = vec![3; 512 * 1024];
        assert_eq!(read(5001, 1, &oversized), Err(PdfError::RasterBounds));
        assert_eq!(read(2, 1, &oversized), Err(PdfError::Invalid));
        for error in [PdfError::Closed, PdfError::Invalid] {
            assert_eq!(
                receive_image(5000, 1024, |fd| {
                    File::from(fd.try_clone_to_owned().unwrap())
                        .write_all(&[5001i32.to_le_bytes(), 1i32.to_le_bytes()].concat())
                        .unwrap();
                    Err(error)
                }),
                Err(error)
            );
        }
        assert_eq!(read(2, 1, &[3; 7]), Err(PdfError::Storage));
        assert_eq!(read(2, 1, &[3; 9]), Err(PdfError::Invalid));
    }

    #[test]
    fn card_frame_validates_format_oriented_source_and_fitted_pixels() {
        let read = |header: [i32; 5], body: &[u8]| {
            receive_card_image(4096, 1024, |fd| {
                let mut output = File::from(fd.try_clone_to_owned().unwrap());
                for part in header {
                    output.write_all(&part.to_le_bytes()).unwrap();
                }
                output.write_all(body).map_err(|_| PdfError::Storage)
            })
        };
        let frame = read([24, 48, 4, 1, 2], &[3; 8]).unwrap();
        assert_eq!((frame.source_width, frame.source_height), (24, 48));
        assert_eq!(frame.format, CardImageFormat::Webp);
        assert_eq!((frame.width, frame.height), (1, 2));
        assert_eq!(frame.rgba, [3; 8]);
        for invalid in [
            [24, 48, 4, 2, 49],
            [8192, 8192, 4, 1, 1],
            [4096, 512, 4, 4096, 512],
        ] {
            assert_eq!(read(invalid, &[]), Err(PdfError::RasterBounds));
        }
        assert_eq!(read([24, 48, 42, 1, 2], &[3; 8]), Err(PdfError::Invalid));
        assert_eq!(read([24, 48, 4, 1, 2], &[3; 7]), Err(PdfError::Storage));
        assert_eq!(read([24, 48, 4, 1, 2], &[3; 9]), Err(PdfError::Invalid));
    }
}
