use super::super::{PdfError, raster};
use std::{
    fs::File,
    path::Path,
    process::{Command, Stdio},
};

// Runs on the shared image queue's blocking thread, which retains the decode permit
// until wait() reaps this one-shot child, even if the caller has already cancelled.
pub(crate) fn image_pixels(
    resources: &Path,
    file: File,
    width: i32,
    height: i32,
) -> Result<Vec<u8>, PdfError> {
    let mut command = Command::new(resources.join("image/ummka-image-reader"));
    super::terminate_with_parent(&mut command);
    let mut child = command
        .env_clear()
        .current_dir("/")
        .args([width.to_string(), height.to_string()])
        .stdin(file)
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| PdfError::Storage)?;
    let bytes = raster::read_image(&mut child.stdout.take().unwrap(), width, height);
    match child.wait().map_err(|_| PdfError::Storage)?.code() {
        Some(0) => bytes,
        Some(1) => Err(PdfError::Invalid),
        Some(2) => Err(PdfError::RasterBounds),
        Some(4) => Err(PdfError::Unsupported),
        _ => Err(PdfError::Storage),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    macro_rules! fixture {
        ($name:literal) => {
            include_bytes!(concat!(
                "../../../../scripts/native-http/fixtures/attachment-images/",
                $name
            ))
        };
    }

    fn decode(data: &[u8], width: i32, height: i32) -> Result<Vec<u8>, PdfError> {
        let mut source = tempfile::NamedTempFile::new().unwrap();
        source.write_all(data).unwrap();
        let file = File::open(source.path()).unwrap();
        drop(source); // The only remaining reference is the read-only descriptor.
        image_pixels(Path::new("/usr/lib/Ummka"), file, width, height)
    }

    #[test]
    #[ignore = "reads the decoder installed by the Debian package"]
    fn installed_images() {
        let rgba = |data: &[u8], w: i32, h: i32, size: [u32; 2]| {
            let frame = decode(data, w, h).unwrap();
            assert_eq!(
                frame[..8],
                [size[0].to_le_bytes(), size[1].to_le_bytes()].concat()
            );
            assert_eq!(frame.len() - 8, 4 * (size[0] * size[1]) as usize);
            frame[8..].to_vec()
        };
        let png = fixture!("thumbnail.png");
        let pixels = rgba(png, 70, 30, [4, 2]);
        assert_eq!(pixels[..12], [255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 0, 0]);
        assert_eq!(pixels[16..20], [12, 50, 100, 255]);
        let mut transparent = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut transparent, 2, 1);
            encoder.set_color(png::ColorType::Rgba);
            encoder.set_depth(png::BitDepth::Eight);
            encoder
                .write_header()
                .unwrap()
                .write_image_data(&[255, 0, 0, 0, 0, 255, 0, 255])
                .unwrap();
        }
        assert_eq!(
            rgba(&transparent, 2, 1, [2, 1]),
            [0, 0, 0, 0, 0, 255, 0, 255]
        );
        assert_eq!(rgba(&transparent, 1, 1, [1, 1]), [0, 255, 0, 128]);
        assert_eq!(
            rgba(fixture!("indexed-alpha.png"), 1, 1, [1, 1]),
            [200, 100, 64, 32]
        );
        let jpeg = fixture!("preview.jpg");
        let pixels = rgba(jpeg, 96, 96, [48, 32]);
        for (y, expected) in [(4, [230, 20, 30]), (25, [20, 36, 220])] {
            let pos = 4 * (y * 48 + 8);
            for (a, b) in pixels[pos..].iter().zip(expected) {
                assert!(a.abs_diff(b) <= 4);
            }
            assert_eq!(pixels[pos + 3], 255);
        }
        // Identical straight-alpha pixels tagged with sRGB and Display P3.
        assert_eq!(
            rgba(fixture!("srgb.png"), 1, 1, [1, 1]),
            [200, 100, 64, 128]
        );
        let p3 = rgba(fixture!("p3.png"), 1, 1, [1, 1]);
        for (a, b) in p3.iter().zip([215, 93, 52]) {
            assert!(a.abs_diff(b) <= 1);
        }
        assert_eq!(p3[3], 128);
        assert_eq!(
            rgba(fixture!("linear-gray.png"), 1, 1, [1, 1]),
            [188, 188, 188, 128]
        );
        assert_eq!(
            rgba(fixture!("linear-gray16.png"), 4, 1, [4, 1]),
            [5, 5, 5, 255, 6, 6, 6, 128, 6, 6, 6, 1, 10, 10, 10, 64]
        );
        assert_eq!(rgba(fixture!("p3-chrm.png"), 1, 1, [1, 1]), p3);
        assert_eq!(
            rgba(fixture!("padded-gray.png"), 1, 1, [1, 1]),
            [188, 188, 188, 128]
        );
        // The P3 cICP tag takes precedence over both embedded sRGB descriptions.
        assert_eq!(rgba(fixture!("p3-cicp.png"), 1, 1, [1, 1]), p3);
        // Unsupported HDR without another understood description must not look like sRGB.
        let mut hdr = Vec::new();
        {
            let mut writer = png::Encoder::new(&mut hdr, 1, 1).write_header().unwrap();
            writer
                .write_chunk(png::chunk::ChunkType(*b"cICP"), &[9, 16, 0, 1])
                .unwrap();
            writer.write_image_data(&[128]).unwrap();
            writer.finish().unwrap();
        }
        assert_eq!(decode(&hdr, 1, 1), Err(PdfError::Unsupported));
        let jpeg_p3 = rgba(fixture!("p3.jpg"), 1, 1, [1, 1]);
        for (a, b) in jpeg_p3.iter().zip([215, 93, 52]) {
            assert!(a.abs_diff(b) <= 3);
        }
        assert_eq!(jpeg_p3[3], 255);
        rgba(fixture!("boundary.png"), 96, 96, [96, 54]);
        rgba(fixture!("tall.png"), 1000, 1024, [8, 1024]);
        rgba(fixture!("wide.png"), 4096, 512, [2896, 362]);
        assert_eq!(
            decode(fixture!("large.png"), 16, 16),
            Err(PdfError::RasterBounds)
        );
        for tail in [
            None,
            Some(png::chunk::ChunkType(*b"TEST")),
            Some(png::chunk::IDAT),
        ] {
            let mut sample = Vec::new();
            {
                let mut writer = png::Encoder::new(&mut sample, 1, 1).write_header().unwrap();
                writer.write_image_data(&[128]).unwrap();
                writer
                    .write_chunk(png::chunk::tEXt, b"Title\0fixture")
                    .unwrap();
                if let Some(chunk) = tail {
                    writer.write_chunk(chunk, &[]).unwrap();
                }
                writer.finish().unwrap();
            }
            if tail.is_some() {
                assert_eq!(decode(&sample, 1, 1), Err(PdfError::Invalid));
            } else {
                assert_eq!(rgba(&sample, 1, 1, [1, 1]), [128, 128, 128, 255]);
            }
        }
        for valid in [png.as_slice(), jpeg.as_slice()] {
            let trailing = [valid, &[0]].concat();
            assert_eq!(decode(&trailing, 128, 128), Err(PdfError::Invalid));
        }
        for broken in [
            &png[..png.len() / 2],
            &png[..png.len() - 6],
            &jpeg[..jpeg.len() - 2],
            fixture!("extra-row.png"),
            fixture!("misordered-alpha.png"),
            b"GIF89a",
            b"",
        ] {
            assert_eq!(decode(broken, 128, 128), Err(PdfError::Invalid));
        }
    }
}
