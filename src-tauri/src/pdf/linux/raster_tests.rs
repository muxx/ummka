use super::*;

fn region(page_width: i32, x: i32, y: i32, width: i32, height: i32) -> Region {
    Region {
        page_width,
        x,
        y,
        width,
        height,
    }
}

#[tokio::test]
#[ignore = "uses the installed Debian reader and rotated Android fixture"]
async fn installed_regions() {
    let (doc, _) = Document::open(
        File::open("/tmp/ummka-fixture-pages.pdf").unwrap(),
        Path::new("/usr/lib/Ummka"),
        &CancellationToken::new(),
    )
    .await
    .unwrap();
    let client = doc.client.clone();
    let full = region(600, 0, 0, 600, 900);
    for page in [2, 3] {
        let rgba = client.clone().render(page, full).await.unwrap();
        assert_eq!(rgba.len(), 600 * 900 * 4);
        for (x, y, rgb) in [
            (40, 30, [255, 0, 0]),
            (60, 250, [0, 255, 0]),
            (160, 110, [0, 0, 255]),
            (170, 240, [255, 0, 255]),
        ] {
            let (x, y) = if page == 2 {
                (x, y)
            } else {
                (200 - x, 300 - y)
            };
            let pos = 4 * (3 * y * 600 + 3 * x);
            assert_eq!(rgba[pos..pos + 4], [rgb[0], rgb[1], rgb[2], 255]);
        }
        // Split through the marks and include the bottom-right pixel.
        for (x, width) in [(0, 180), (180, 420)] {
            for (y, height) in [(0, 330), (330, 570)] {
                let tile = client
                    .clone()
                    .render(page, region(600, x, y, width, height))
                    .await
                    .unwrap();
                for (row, pixels) in tile.chunks_exact(4 * width as usize).enumerate() {
                    let offset = 4 * ((y as usize + row) * 600 + x as usize);
                    assert_eq!(pixels, &rgba[offset..offset + pixels.len()]);
                }
            }
        }
    }
    for bad in [
        region(600, 0, 899, 1, 2),
        region(600, 0, 0, 0, 1),
        region(6000, 0, 0, 1025, 1),
    ] {
        assert_eq!(
            client.clone().render(2, bad).await.unwrap_err(),
            PdfError::RasterBounds
        );
    }
    // Text extraction exceeds its limit on this page. Its largest valid tile still renders.
    assert_eq!(
        client.clone().read(4).await.unwrap_err(),
        PdfError::TextLimit
    );
    let tile = client
        .render(4, region(140000, 0, 0, 1024, 1024))
        .await
        .unwrap();
    assert_eq!(tile.len(), 4 * 1024 * 1024);
    assert_eq!(tile[3], 255);
    assert_eq!(tile.last(), Some(&255));
}

#[tokio::test]
#[ignore = "uses the installed Debian reader"]
async fn installed_image_scan() {
    use std::io::Write;
    let mut source = tempfile::NamedTempFile::new().unwrap();
    source
        .write_all(include_bytes!(
            "../../../../scripts/native-http/fixtures/grayscale-scan.pdf"
        ))
        .unwrap();
    let (doc, _) = Document::open(
        File::open(source.path()).unwrap(),
        Path::new("/usr/lib/Ummka"),
        &CancellationToken::new(),
    )
    .await
    .unwrap();
    let client = doc.client;
    assert!(client.clone().read(1).await.unwrap().text.is_empty());
    let tile = client
        .render(1, region(200, 50, 75, 100, 150))
        .await
        .unwrap();
    for (x, y, gray) in [(0, 0, 40), (99, 0, 90), (0, 149, 160), (99, 149, 220)] {
        let start = 4 * (y * 100 + x);
        assert_eq!(tile[start..start + 4], [gray, gray, gray, 255]);
    }
}

#[tokio::test]
async fn incomplete_raster_never_returns_pixels() {
    for abandon in [false, true] {
        let (socket, mut worker) = tokio::net::UnixStream::pair().unwrap();
        let client = PageClient {
            budget: Arc::new(CpuBudget::new(std::process::id(), Duration::MAX).unwrap()),
            control: Arc::new(Mutex::new(socket)),
            stop: CancellationToken::new(),
        };
        let request = tokio::spawn(client.clone().render(2, region(200, 30, 40, 1, 2)));
        assert_eq!(worker.read_u8().await.unwrap(), b'R');
        for expected in [2, 200, 30, 40, 1, 2] {
            assert_eq!(worker.read_i32().await.unwrap(), expected);
        }
        worker.write_i32(0).await.unwrap();
        worker.write_all(&[255; 4]).await.unwrap();
        if abandon {
            request.abort();
            assert!(request.await.unwrap_err().is_cancelled());
        } else {
            drop(worker);
            assert_eq!(request.await.unwrap().unwrap_err(), PdfError::Storage);
        }
        assert_eq!(client.size(1).await.unwrap_err(), PdfError::Closed);
    }
}
