use super::PdfError;
use serde::Deserialize;
#[cfg(any(target_os = "macos", target_os = "android"))]
use std::{
    io::{self, Read},
    os::fd::AsFd,
    thread,
};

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
    let (mut reader, writer) = io::pipe().map_err(|_| PdfError::Storage)?;
    thread::scope(|scope| {
        let receive = thread::Builder::new()
            .name("pdf-region".into())
            .spawn_scoped(scope, move || {
                let mut image = vec![0; length];
                reader
                    .read_exact(&mut image)
                    .map_err(|_| PdfError::Storage)?;
                let mut extra = [0];
                if reader.read(&mut extra).map_err(|_| PdfError::Storage)? != 0 {
                    return Err(PdfError::Invalid);
                }
                Ok(image)
            })
            .map_err(|_| PdfError::Storage)?;
        let produced = render(writer.as_fd());
        drop(writer);
        let image = receive.join().map_err(|_| PdfError::Storage)?;
        produced?;
        image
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
}
