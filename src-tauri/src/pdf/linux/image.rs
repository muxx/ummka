use super::super::{PdfError, raster};
use std::{
    fs::File,
    os::unix::fs::FileExt,
    path::Path,
    process::{ChildStdout, Command, Stdio},
};

pub(crate) fn image_pixels(
    resources: &Path,
    file: File,
    width: i32,
    height: i32,
) -> Result<Vec<u8>, PdfError> {
    run(resources, file, width, height, false, raster::read_image)
}

pub(crate) fn card_image_pixels(
    resources: &Path,
    file: File,
    width: i32,
    height: i32,
) -> Result<raster::CardFrame, PdfError> {
    run(
        resources,
        file,
        width,
        height,
        true,
        raster::read_card_image,
    )
}

// Runs on the shared image queue's blocking thread, which retains the decode permit
// until wait() reaps this one-shot child, even if the caller has already cancelled.
fn run<T>(
    resources: &Path,
    file: File,
    width: i32,
    height: i32,
    original: bool,
    read: impl FnOnce(&mut ChildStdout, i32, i32) -> Result<T, PdfError>,
) -> Result<T, PdfError> {
    // Load the HEIF/FFmpeg libraries only for container originals. Decoding and
    // format validation stay in the restricted child, using the same open file.
    let mut header = [0; 8];
    if original {
        file.read_exact_at(&mut header, 0).map_err(|error| {
            if error.kind() == std::io::ErrorKind::UnexpectedEof {
                PdfError::Invalid
            } else {
                PdfError::Storage
            }
        })?;
    }
    let worker = if &header[4..] == b"ftyp" {
        "image/ummka-heif-reader"
    } else {
        "image/ummka-image-reader"
    };
    let mut command = Command::new(resources.join(worker));
    super::terminate_with_parent(&mut command);
    command.args([width.to_string(), height.to_string()]);
    if original {
        command.arg("original");
    }
    let mut child = command
        .env_clear()
        .current_dir("/")
        .stdin(file)
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| PdfError::Storage)?;
    let bytes = read(&mut child.stdout.take().unwrap(), width, height);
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

    fn readonly(data: &[u8]) -> File {
        let mut source = tempfile::NamedTempFile::new().unwrap();
        source.write_all(data).unwrap();
        File::open(source.path()).unwrap()
    }

    fn decode(data: &[u8], width: i32, height: i32) -> Result<Vec<u8>, PdfError> {
        image_pixels(Path::new("/usr/lib/Ummka"), readonly(data), width, height)
    }

    #[test]
    #[ignore = "reads HEIC originals through the installed Debian reader"]
    fn installed_heic_photos() {
        let resources = Path::new("/usr/lib/Ummka");
        let photo = fixture!("card-oriented.heic");
        let frame = card_image_pixels(resources, readonly(photo), 12, 12).unwrap();
        assert_eq!(frame.format, raster::CardImageFormat::Heif);
        assert_eq!((frame.source_width, frame.source_height), (24, 48));
        assert_eq!((frame.width, frame.height), (6, 12));
        // Compare the interiors of the rotated color blocks with ImageIO's sRGB output.
        for (x, y, expected) in [
            (1, 2, [5, 30, 209, 255]),
            (4, 2, [197, 21, 40, 255]),
            (1, 9, [235, 231, 100, 255]),
            (4, 9, [20, 179, 8, 255]),
        ] {
            let rgba = &frame.rgba[4 * (y * 6 + x)..][..4];
            assert!(rgba.iter().zip(expected).all(|(&c, e)| c.abs_diff(e) <= 3));
        }
        let mut structural = photo.to_vec();
        structural[8..12].copy_from_slice(b"mif2");
        let mif2 = card_image_pixels(resources, readonly(&structural), 12, 12).unwrap();
        assert_eq!(mif2.rgba, frame.rgba);
        let profile = card_image_pixels(resources, readonly(fixture!("p3.heic")), 8, 8).unwrap();
        let [r, g, b, a] = profile.rgba[..] else {
            panic!("expected one pixel")
        };
        assert!(r.abs_diff(211) <= 1 && g.abs_diff(87) <= 1 && b.abs_diff(52) <= 1);
        assert_eq!(a, 123);
        let sample = |frame: &raster::CardFrame, x: usize, y: usize| {
            let at = (y * frame.width as usize + x) * 4;
            <[u8; 4]>::try_from(&frame.rgba[at..at + 4]).unwrap()
        };
        let near = |pixel: [u8; 4], reference: [u8; 4], tolerance: u8| {
            assert!(
                pixel
                    .into_iter()
                    .zip(reference)
                    .all(|(c, e)| c.abs_diff(e) <= tolerance),
                "pixel {pixel:?} differs from {reference:?}"
            );
        };
        // A container colr box and HEVC VUI alone describe the same Display P3 photo.
        for bytes in [
            fixture!("nclx-p3.heic").as_slice(),
            fixture!("vui-p3.heic").as_slice(),
        ] {
            let nclx = card_image_pixels(resources, readonly(bytes), 24, 48).unwrap();
            near(sample(&nclx, 6, 12), [0, 31, 219, 255], 1);
            near(sample(&nclx, 18, 12), [218, 0, 30, 255], 1);
            near(sample(&nclx, 6, 36), [236, 230, 70, 255], 1);
            near(sample(&nclx, 18, 36), [0, 183, 0, 255], 1);
        }
        let gray =
            card_image_pixels(resources, readonly(fixture!("gray-linear.heic")), 32, 32).unwrap();
        near(sample(&gray, 8, 8), [137, 137, 137, 255], 1);
        near(sample(&gray, 24, 8), [188, 188, 188, 255], 1);

        let identity =
            card_image_pixels(resources, readonly(fixture!("gray-identity.heic")), 32, 32).unwrap();
        assert_eq!(identity.rgba, gray.rgba);

        let shadows =
            card_image_pixels(resources, readonly(fixture!("linear10.heic")), 32, 32).unwrap();
        for (x, level) in [(2, 3), (10, 6), (18, 10), (26, 15)] {
            near(sample(&shadows, x, 8), [level, level, level, 255], 1);
        }
        let alpha =
            card_image_pixels(resources, readonly(fixture!("alpha-offset.heic")), 32, 32).unwrap();
        assert_eq!(sample(&alpha, 2, 8), [0; 4]);
        assert_eq!(sample(&alpha, 26, 8)[3], 255);

        let limited =
            card_image_pixels(resources, readonly(fixture!("gray-limited.heic")), 32, 32).unwrap();
        // ImageIO renders this monochrome HEIC at its coded levels, including the limited-range tag.
        near(sample(&limited, 8, 8), [64, 64, 64, 255], 1);
        near(sample(&limited, 24, 8), [128, 128, 128, 255], 1);

        // Both valid file type box headers occupy 36 bytes, preserving media offsets.
        let mut extended = fixture!("card-oriented.heic").to_vec();
        extended[..36].copy_from_slice(b"\0\0\0\x01ftyp\0\0\0\0\0\0\0\x24heic\0\0\0\0mif1miafheic");
        let portrait = card_image_pixels(resources, readonly(&extended), 6, 12).unwrap();
        assert_eq!(
            (portrait.width, portrait.height),
            (frame.width, frame.height)
        );
        assert_eq!(portrait.rgba, frame.rgba);

        // A camera-sized input and the upstream two-photo collection exercise
        // full-resolution decoding and selection of the primary photo.
        let high =
            card_image_pixels(resources, readonly(fixture!("camera-size.heic")), 128, 128).unwrap();
        assert_eq!((high.source_width, high.source_height), (3024, 4032));
        assert_eq!((high.width, high.height), (96, 128));
        near(sample(&high, 24, 32), [5, 30, 209, 255], 2);
        near(sample(&high, 72, 96), [20, 180, 6, 255], 2);
        let collection = File::open(std::env::var_os("UMMKA_HEIF_TEST_PHOTO").unwrap()).unwrap();
        let primary = card_image_pixels(resources, collection, 128, 128).unwrap();
        assert_eq!((primary.source_width, primary.source_height), (1280, 854));
        assert_eq!((primary.width, primary.height), (128, 85));
        // ImageIO and the Linux area average use different sampling kernels.
        near(sample(&primary, 32, 21), [187, 223, 253, 255], 12);
        near(sample(&primary, 96, 63), [31, 41, 46, 255], 12);
        let alpha =
            card_image_pixels(resources, readonly(fixture!("thumbnail.heic")), 8, 8).unwrap();
        assert_eq!((alpha.width, alpha.height), (4, 2));
        assert_eq!(alpha.rgba[7], 128);
        assert_eq!(alpha.rgba[8..12], [0; 4]);
        assert!(card_image_pixels(resources, readonly(&photo[..32]), 12, 12).is_err());
        assert!(decode(photo, 12, 12).is_err());
    }

    #[test]
    #[ignore = "reads APNG posters through the installed Debian reader"]
    fn installed_apng_posters() {
        let resources = Path::new("/usr/lib/Ummka");
        let poster = |data: &[u8], w, h| card_image_pixels(resources, readonly(data), w, h);
        let separate = fixture!("apng-separate-poster.png");
        for (png, first_pixel) in [
            (
                fixture!("apng-two-frames.png").as_slice(),
                [223, 31, 45, 255],
            ),
            (separate.as_slice(), [0, 160, 86, 255]),
        ] {
            let frame = poster(png, 16, 16).unwrap();
            assert_eq!(frame.format, raster::CardImageFormat::Png);
            assert_eq!((frame.source_width, frame.source_height), (48, 24));
            assert_eq!((frame.width, frame.height), (16, 8));
            assert_eq!(&frame.rgba[..4], &first_pixel);
            assert_eq!(frame.rgba, decode(png, 16, 16).unwrap()[8..]);
        }

        // Both files contain the same translucent default image.
        for (w, h) in [(4, 2), (2, 1)] {
            assert_eq!(
                poster(fixture!("apng-alpha.png"), w, h).unwrap(),
                poster(fixture!("thumbnail.png"), w, h).unwrap()
            );
        }
        let idat = separate
            .windows(4)
            .position(|part| part == b"IDAT")
            .unwrap();
        assert_eq!(
            poster(&separate[..idat + 8], 16, 16),
            Err(PdfError::Invalid)
        );
    }

    #[tokio::test]
    #[ignore = "reads GIF originals through the installed Debian reader"]
    async fn installed_gif_frames() {
        let resources = Path::new("/usr/lib/Ummka");
        let original = |data: &[u8], w, h| {
            let file = readonly(data);
            crate::pdf::decode_image(tokio_util::sync::CancellationToken::new(), move || {
                card_image_pixels(resources, file, w, h)
            })
        };

        // A failed first frame releases the same queue used for the next original.
        let offset = fixture!("offset-interlaced.gif");
        assert_eq!(
            original(&offset[..offset.len() / 2], 100, 100)
                .await
                .unwrap_err(),
            PdfError::Invalid
        );
        for gif in [
            fixture!("static.gif").as_slice(),
            fixture!("two-frames.gif"),
        ] {
            let frame = original(gif, 16, 16).await.unwrap();
            assert_eq!(frame.format, raster::CardImageFormat::Gif);
            assert_eq!((frame.source_width, frame.source_height), (48, 24));
            assert_eq!((frame.width, frame.height), (16, 8));
            assert_eq!(&frame.rgba[..4], &[223, 31, 45, 255]);
            assert_eq!(decode(gif, 16, 16), Err(PdfError::Invalid));
        }

        // A complete first frame remains usable if the second frame has only partly arrived.
        let animation = fixture!("two-frames.gif");
        let truncated = original(&animation[..animation.len() - 20], 48, 24)
            .await
            .unwrap();
        assert_eq!(truncated, original(animation, 48, 24).await.unwrap());

        // A P3 profile stored after the second frame still describes the poster palette.
        let profiled = original(fixture!("p3-animation.gif"), 48, 24)
            .await
            .unwrap();
        assert_eq!(&profiled.rgba[..4], &[244, 0, 30, 255]);

        // macOS ImageIO returns this local palette over a transparent 24×48 canvas.
        let frame = original(offset, 100, 100).await.unwrap();
        assert_eq!((frame.source_width, frame.source_height), (24, 48));
        assert_eq!((frame.width, frame.height), (24, 48));
        let stripes = [[223, 31, 45, 255], [9, 65, 220, 255], [0, 160, 86, 255]];
        for y in 0..48 {
            for x in 0..24 {
                let expected = if (7..14).contains(&x) && (4..20).contains(&y) {
                    stripes[(y - 4) % 3]
                } else {
                    [0; 4]
                };
                let pos = (24 * y + x) * 4;
                assert_eq!(&frame.rgba[pos..pos + 4], &expected, "pixel ({x},{y})");
            }
        }
    }

    #[tokio::test]
    #[ignore = "reads WebP originals through the installed Debian reader"]
    async fn installed_webp_frames() {
        let resources = Path::new("/usr/lib/Ummka");
        crate::pdf::webp_check::check_frames(async |input: &[u8], bounds: (i32, i32)| {
            let file = readonly(input);
            crate::pdf::decode_image(tokio_util::sync::CancellationToken::new(), move || {
                card_image_pixels(resources, file, bounds.0, bounds.1)
            })
            .await
        })
        .await
        .unwrap();
        let webp = include_bytes!("../../rest/card_image_sources/raster/fixtures/p3.webp");
        assert_eq!(decode(webp, 16, 16), Err(PdfError::Invalid));
        assert_eq!(
            card_image_pixels(resources, readonly(&webp[..20]), 16, 16),
            Err(PdfError::Invalid)
        );
    }

    #[tokio::test]
    #[ignore = "reads the decoder installed by the Debian package"]
    async fn installed_original_images() {
        use raster::CardImageFormat::{Jpeg, Png};
        use tokio_util::sync::CancellationToken;

        let resources = Path::new("/usr/lib/Ummka");
        let original = |data: &[u8], w, h| {
            let file = readonly(data);
            crate::pdf::decode_image(CancellationToken::new(), move || {
                card_image_pixels(resources, file, w, h)
            })
        };
        let mut jpeg = fixture!("card-oriented.jpg").to_vec();
        // This fixture has a single big-endian SHORT in its Exif directory.
        let tag = [1, 0x12, 0, 3, 0, 0, 0, 1, 0, 6];
        let field = jpeg
            .windows(tag.len())
            .position(|entry| entry == tag)
            .unwrap()
            + tag.len()
            - 1;
        let red = [199, 20, 41];
        let green = [20, 180, 6];
        let blue = [5, 30, 210];
        let yellow = [235, 230, 100];
        for (index, corners) in [
            [red, green, blue, yellow],
            [green, red, yellow, blue],
            [yellow, blue, green, red],
            [blue, yellow, red, green],
            [red, blue, green, yellow],
            [blue, red, yellow, green],
            [yellow, green, blue, red],
            [green, yellow, red, blue],
        ]
        .into_iter()
        .enumerate()
        {
            jpeg[field] = index as u8 + 1;
            let frame = original(&jpeg, 10, 12).await.unwrap();
            let swapped = index >= 4;
            assert_eq!(frame.format, Jpeg);
            assert_eq!(
                (frame.source_width, frame.source_height),
                if swapped { (24, 48) } else { (48, 24) }
            );
            assert_eq!(
                (frame.width, frame.height),
                if swapped { (6, 12) } else { (10, 5) }
            );
            let w = frame.width as usize;
            let area = w * frame.height as usize;
            for (offset, rgb) in [0, w - 1, area - w, area - 1].into_iter().zip(corners) {
                let pixel = &frame.rgba[4 * offset..4 * offset + 4];
                assert!(
                    pixel.iter().zip(rgb).all(|(a, b)| a.abs_diff(b) <= 4),
                    "orientation {}: {pixel:?}",
                    index + 1
                );
                assert_eq!(pixel[3], 255);
            }
        }
        let photo = fixture!("apple-gainmap.jpg");
        // MPF places the second JPEG immediately after the primary EOI in this fixture.
        let boundary = photo
            .windows(4)
            .position(|w| w == [0xff, 0xd9, 0xff, 0xd8])
            .unwrap()
            + 2;
        let sdr = original(photo, 128, 128).await.unwrap();
        assert_eq!(sdr.format, Jpeg);
        assert_eq!((sdr.source_width, sdr.source_height), (384, 512));
        assert_eq!((sdr.width, sdr.height), (96, 128));
        assert_eq!(sdr, original(&photo[..boundary], 128, 128).await.unwrap());
        assert_eq!(
            original(&photo[..boundary - 2], 128, 128).await,
            Err(PdfError::Invalid)
        );
        assert_eq!(decode(photo, 128, 128), Err(PdfError::Invalid));

        let preview = decode(&jpeg, 10, 12).unwrap();
        assert_eq!(preview[..8], [10, 0, 0, 0, 5, 0, 0, 0]);
        assert!(
            preview[8..]
                .iter()
                .zip(red)
                .all(|(a, b)| a.abs_diff(b) <= 4)
        );

        for png in [
            fixture!("thumbnail.png").as_slice(),
            fixture!("p3.png"),
            fixture!("srgb.png"),
        ] {
            let frame = original(png, 64, 64).await.unwrap();
            assert_eq!(frame.format, Png);
            assert_eq!(
                (frame.width, frame.height),
                (frame.source_width, frame.source_height)
            );
            assert_eq!(frame.rgba, decode(png, 64, 64).unwrap()[8..]);
        }
        assert_eq!(
            original(fixture!("large.png"), 16, 16).await,
            Err(PdfError::RasterBounds)
        );
        let oversized = tempfile::NamedTempFile::new().unwrap();
        oversized.as_file().set_len(16 * 1024 * 1024 + 1).unwrap();
        assert_eq!(
            card_image_pixels(resources, File::open(oversized.path()).unwrap(), 1, 1),
            Err(PdfError::RasterBounds)
        );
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
