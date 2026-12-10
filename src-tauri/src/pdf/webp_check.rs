use super::{CardFrame, PdfError, raster::CardImageFormat};

macro_rules! sample {
    ($name:literal) => {
        include_bytes!(concat!(
            "../rest/card_image_sources/raster/fixtures/",
            $name
        ))
    };
}

fn pixel(frame: &CardFrame, x: u32, y: u32, color: [u8; 4], tolerance: u8) {
    let position = ((y * frame.width + x) * 4) as usize;
    let actual = &frame.rgba[position..position + 4];
    assert!(
        actual
            .iter()
            .zip(color)
            .all(|(actual, want)| actual.abs_diff(want) <= tolerance),
        "pixel ({x}, {y}) is {actual:?}, expected {color:?} ±{tolerance}"
    );
}

fn sizes(frame: &CardFrame, source: (u32, u32), output: (u32, u32)) {
    assert_eq!((frame.source_width, frame.source_height), source);
    assert_eq!((frame.width, frame.height), output);
    assert_eq!(frame.rgba.len(), (output.0 * output.1 * 4) as usize);
}

pub(crate) async fn check_frames(
    render: impl AsyncFn(&[u8], (i32, i32)) -> Result<CardFrame, PdfError>,
) -> Result<(), PdfError> {
    let samples: [&[u8]; 8] = [
        sample!("orientation-1.webp"),
        sample!("orientation-2.webp"),
        sample!("orientation-3.webp"),
        sample!("orientation-4.webp"),
        sample!("orientation-5.webp"),
        sample!("orientation-6.webp"),
        sample!("orientation-7.webp"),
        sample!("orientation-8.webp"),
    ];
    let colors = [
        [210, 30, 50, 255],
        [22, 198, 66, 128],
        [14, 38, 220, 255],
        [236, 202, 36, 255],
    ];
    let corners = [
        [0, 1, 2, 3],
        [1, 0, 3, 2],
        [3, 2, 1, 0],
        [2, 3, 0, 1],
        [0, 2, 1, 3],
        [2, 0, 3, 1],
        [3, 1, 2, 0],
        [1, 3, 0, 2],
    ];
    for (index, (input, pixels)) in samples.into_iter().zip(corners).enumerate() {
        let source = if index < 4 { (48, 24) } else { (24, 48) };
        let bitmap = render(input, (48, 48)).await?;
        sizes(&bitmap, source, source);
        assert_eq!(bitmap.format, CardImageFormat::Webp);
        let points = [
            (source.0 / 4, source.1 / 4),
            (source.0 * 3 / 4, source.1 / 4),
            (source.0 / 4, source.1 * 3 / 4),
            (source.0 * 3 / 4, source.1 * 3 / 4),
        ];
        for ((x, y), color) in points.into_iter().zip(pixels.map(|i| colors[i])) {
            pixel(&bitmap, x, y, color, 1);
            assert_eq!(
                bitmap.rgba[((y * bitmap.width + x) * 4 + 3) as usize],
                color[3]
            );
        }
        for (bounds, frame) in [
            ((16, 8), if index < 4 { (16, 8) } else { (4, 8) }),
            ((8, 16), if index < 4 { (8, 4) } else { (8, 16) }),
        ] {
            let fitted = render(input, bounds).await?;
            sizes(&fitted, source, frame);
        }
    }
    let animated = render(sample!("offset-6.webp"), (48, 48)).await?;
    sizes(&animated, (24, 48), (24, 48));
    for (x, y) in [(23, 0), (0, 47), (7, 30)] {
        pixel(&animated, x, y, [0; 4], 0);
    }
    pixel(&animated, 16, 13, [223, 31, 45, 255], 2);
    pixel(&animated, 8, 29, [10, 221, 70, 180], 2);
    assert_eq!(animated.rgba[(29 * 24 + 8) * 4 + 3], 180);
    let profile = render(sample!("p3.webp"), (16, 16)).await?;
    sizes(&profile, (1, 1), (1, 1));
    pixel(&profile, 0, 0, [215, 93, 52, 128], 1);
    Ok(())
}
