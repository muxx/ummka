use super::{CardFrame, Page, PageSize, PdfError, Region, raster};
use std::{ffi::c_void, fs::File, os::fd::AsRawFd, ptr::NonNull};

unsafe extern "C" {
    fn ummka_pdf_open(fd: i32, handle: *mut *mut c_void, pages: *mut i32) -> i32;
    fn ummka_pdf_read(
        handle: *mut c_void,
        page: i32,
        width: *mut f64,
        height: *mut f64,
        utf8: *mut *mut u8,
        length: *mut usize,
    ) -> i32;
    fn ummka_pdf_render(
        handle: *mut c_void,
        number: i32,
        page_width: i32,
        x: i32,
        y: i32,
        width: i32,
        height: i32,
        fd: i32,
    ) -> i32;
    fn ummka_render_image(fd: i32, width: i32, height: i32, output: i32, card: bool) -> i32;
    fn ummka_pdf_free_text(text: *mut u8);
    fn ummka_pdf_close(handle: *mut c_void);
}

fn status(value: i32) -> Result<(), PdfError> {
    match value {
        0 => Ok(()),
        1 => Err(PdfError::Invalid),
        2 => Err(PdfError::Password),
        3 => Err(PdfError::Page),
        4 => Err(PdfError::TextLimit),
        5 => Err(PdfError::Closed),
        7 => Err(PdfError::RasterBounds),
        _ => Err(PdfError::Storage),
    }
}

pub(crate) fn image_pixels(file: File, width: i32, height: i32) -> Result<Vec<u8>, PdfError> {
    raster::receive_image(width, height, |output| {
        // The synchronous XPC call duplicates both live descriptors.
        status(unsafe {
            ummka_render_image(file.as_raw_fd(), width, height, output.as_raw_fd(), false)
        })
    })
}

pub(crate) fn card_image_pixels(
    file: File,
    width: i32,
    height: i32,
) -> Result<CardFrame, PdfError> {
    raster::receive_card_image(width, height, |output| {
        status(unsafe {
            ummka_render_image(file.as_raw_fd(), width, height, output.as_raw_fd(), true)
        })
    })
}

pub(crate) struct Document(NonNull<c_void>);
// The handle owns one retained NSXPCConnection. A document's IPC commands are
// serialized by its Rust owner and the final drop invalidates that connection.
unsafe impl Send for Document {}

impl Document {
    pub(crate) fn open(file: File) -> Result<(Self, i32), PdfError> {
        let mut pointer = std::ptr::null_mut();
        let mut pages = 0;
        // The synchronous XPC call sends a read-only duplicate of this live fd.
        status(unsafe { ummka_pdf_open(file.as_raw_fd(), &mut pointer, &mut pages) })?;
        Ok((Self(NonNull::new(pointer).ok_or(PdfError::Closed)?), pages))
    }

    pub(crate) fn render(&self, number: i32, region: Region) -> Result<Vec<u8>, PdfError> {
        raster::receive(region.byte_length()?, |output| {
            // XPC duplicates the pipe writer. Rust owns its local descriptor
            // throughout the synchronous call and closes it before joining.
            status(unsafe {
                ummka_pdf_render(
                    self.0.as_ptr(),
                    number,
                    region.page_width,
                    region.x,
                    region.y,
                    region.width,
                    region.height,
                    output.as_raw_fd(),
                )
            })
        })
    }

    pub(crate) fn size(&self, number: i32) -> Result<PageSize, PdfError> {
        let (mut width, mut height) = (0.0, 0.0);
        // A null text destination asks PDFKit for geometry alone.
        status(unsafe {
            ummka_pdf_read(
                self.0.as_ptr(),
                number,
                &mut width,
                &mut height,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            )
        })?;
        Ok(PageSize { width, height })
    }

    pub(crate) fn read(&self, number: i32) -> Result<Page, PdfError> {
        let (mut width, mut height, mut length) = (0.0, 0.0, 0);
        let mut pointer = std::ptr::null_mut();
        // Client.m checks the UTF-16 limit and returns an owned allocation only on success.
        status(unsafe {
            ummka_pdf_read(
                self.0.as_ptr(),
                number,
                &mut width,
                &mut height,
                &mut pointer,
                &mut length,
            )
        })?;
        let text = match NonNull::new(pointer) {
            Some(p) => {
                let bytes = unsafe { std::slice::from_raw_parts(p.as_ptr(), length) };
                let result = std::str::from_utf8(bytes)
                    .map(str::to_owned)
                    .map_err(|_| PdfError::Invalid);
                unsafe { ummka_pdf_free_text(p.as_ptr()) };
                result?
            }
            None if length == 0 => String::new(),
            None => return Err(PdfError::Invalid),
        };
        Ok(Page {
            size: PageSize { width, height },
            text,
        })
    }
}

impl Drop for Document {
    fn drop(&mut self) {
        // This is the only owner of the retained Objective-C connection.
        unsafe { ummka_pdf_close(self.0.as_ptr()) };
    }
}
