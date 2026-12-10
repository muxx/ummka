#import "ImagePixels.h"
#import "../Raster.h"
#import <ImageIO/ImageIO.h>
#import <errno.h>
#import <sys/stat.h>
#import <unistd.h>

static UmmkaPdfStatus draw_pixels(CGImageRef image, size_t w, size_t h,
                                  uint32_t source_w, uint32_t source_h, UmmkaCardImageFormat format,
                                  BOOL card, int fd) {
    CGColorSpaceRef rgb = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    if (!rgb) return UmmkaPdfStorage;
    CGContextRef ctx = CGBitmapContextCreate(NULL, w, h, 8, w * 4, rgb,
        (CGBitmapInfo)kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big);
    CGColorSpaceRelease(rgb);
    if (!ctx) return UmmkaPdfStorage;
    CGContextSetBlendMode(ctx, kCGBlendModeCopy);
    CGContextDrawImage(ctx, CGRectMake(0, 0, (CGFloat)w, (CGFloat)h), image);
    CGContextFlush(ctx);
    uint8_t *bytes = CGBitmapContextGetData(ctx);
    for (size_t i = 0; i < w * h * 4; i += 4) {
        uint8_t alpha = bytes[i + 3];
        if (alpha == 255) continue;
        for (size_t c = i; c < i + 3; ++c) {
            unsigned value = alpha ? (255U * bytes[c] + alpha / 2U) / alpha : 0;
            bytes[c] = (uint8_t)MIN(value, 255U);
        }
    }
    uint32_t header[] = {CFSwapInt32HostToLittle((uint32_t)w), CFSwapInt32HostToLittle((uint32_t)h)};
    int ok = card ? ummka_write_card_header(fd, source_w, source_h, format, (uint32_t)w, (uint32_t)h)
                  : ummka_write_raster(fd, (const uint8_t *)header, sizeof(header));
    ok = ok && ummka_write_raster(fd, bytes, w * h * 4);
    CGContextRelease(ctx);
    return ok ? UmmkaPdfOK : UmmkaPdfStorage;
}

static UmmkaPdfStatus read_image(CGImageSourceRef source, int32_t max_w, int32_t max_h, BOOL card, int fd) {
    CFStringRef type = CGImageSourceGetType(source);
    if (!type) return UmmkaPdfInvalid;
    UmmkaCardImageFormat format;
    if (CFEqual(type, CFSTR("public.png"))) format = UMMKA_CARD_PNG;
    else if (CFEqual(type, CFSTR("public.jpeg"))) format = UMMKA_CARD_JPEG;
    else if (card && CFEqual(type, CFSTR("com.compuserve.gif"))) format = UMMKA_CARD_GIF;
    else if (card && CFEqual(type, CFSTR("org.webmproject.webp"))) format = UMMKA_CARD_WEBP;
    else if (card && CFEqual(type, CFSTR("public.avif"))) format = UMMKA_CARD_AVIF;
    else if (card && (CFEqual(type, CFSTR("public.heic")) || CFEqual(type, CFSTR("public.heif")))) format = UMMKA_CARD_HEIF;
    else if (card && CFEqual(type, CFSTR("com.microsoft.bmp"))) format = UMMKA_CARD_BMP;
    else if (card && CFEqual(type, CFSTR("public.tiff"))) format = UMMKA_CARD_TIFF;
    else return UmmkaPdfInvalid;
    NSDictionary *info = CFBridgingRelease(CGImageSourceCopyPropertiesAtIndex(source, 0, NULL));
    double w = [info[(__bridge NSString *)kCGImagePropertyPixelWidth] doubleValue];
    double h = [info[(__bridge NSString *)kCGImagePropertyPixelHeight] doubleValue];
    if (!isfinite(w) || !isfinite(h) || w < 1 || h < 1) return UmmkaPdfInvalid;
    if (w * h > 33177600 || max_w <= 0 || max_h <= 0) return UmmkaPdfRasterBounds;
    int orientation = [info[(__bridge NSString *)kCGImagePropertyOrientation] intValue];
    if (card && orientation >= 5 && orientation <= 8) {
        double swap = w;
        w = h;
        h = swap;
    }
    double scale = fmin(1, fmin(max_w / w, max_h / h));
    scale = fmin(scale, fmin(sqrt(1048576 / (w * h)), 1048576 / fmax(w, h)));
    size_t width = (size_t)fmax(1, floor(w * scale));
    size_t height = (size_t)fmax(1, floor(h * scale));
    NSDictionary *options = @{
        (__bridge NSString *)kCGImageSourceCreateThumbnailFromImageAlways: @YES,
        (__bridge NSString *)kCGImageSourceCreateThumbnailWithTransform: @(card),
        (__bridge NSString *)kCGImageSourceThumbnailMaxPixelSize: @(MAX(width, height)),
        (__bridge NSString *)kCGImageSourceShouldCacheImmediately: @YES,
    };
    CGImageRef image = CGImageSourceCreateThumbnailAtIndex(source, 0, (__bridge CFDictionaryRef)options);
    if (!image) return UmmkaPdfInvalid;
    UmmkaPdfStatus status = CGImageSourceGetStatusAtIndex(source, 0) == kCGImageStatusComplete
        ? draw_pixels(image, width, height, (uint32_t)w, (uint32_t)h, format, card, fd) : UmmkaPdfInvalid;
    CGImageRelease(image);
    return status;
}

// ImageIO indexes animation frames, which can exclude the PNG default image.
static BOOL has_animation(CGImageSourceRef source) {
    CFStringRef type = CGImageSourceGetType(source);
    if (!type || !CFEqual(type, CFSTR("public.png"))) return NO;
    NSDictionary *properties = CFBridgingRelease(CGImageSourceCopyProperties(source, NULL));
    NSDictionary *png = properties[(__bridge NSString *)kCGImagePropertyPNGDictionary];
    return png[(__bridge NSString *)kCGImagePropertyAPNGLoopCount] != nil;
}

static UmmkaPdfStatus read_png_cover(int fd, size_t length, int32_t max_w, int32_t max_h,
                                     CFDictionaryRef options, int output) {
    NSMutableData *data = [NSMutableData dataWithLength:length];
    if (!data) return UmmkaPdfStorage;
    uint8_t *bytes = data.mutableBytes;
    for (size_t read = 0; read < length;) {
        ssize_t n = pread(fd, bytes + read, length - read, (off_t)read);
        if (n < 0 && errno == EINTR) continue;
        if (n < 0) return UmmkaPdfStorage;
        if (n == 0) return UmmkaPdfInvalid;
        read += (size_t)n;
    }
    if (length < 8 || memcmp(bytes, "\x89PNG\r\n\x1a\n", 8)) return UmmkaPdfInvalid;
    size_t kept = 8;
    for (size_t offset = 8; length - offset >= 12;) {
        uint32_t size;
        memcpy(&size, bytes + offset, sizeof(size));
        size_t payload = CFSwapInt32BigToHost(size);
        if (payload > length - offset - 12) return UmmkaPdfInvalid;
        size_t chunk = payload + 12;
        const uint8_t *type = bytes + offset + 4;
        BOOL end = !memcmp(type, "IEND", 4);
        if (memcmp(type, "acTL", 4) && memcmp(type, "fcTL", 4) && memcmp(type, "fdAT", 4)) {
            if (kept != offset) memmove(bytes + kept, bytes + offset, chunk);
            kept += chunk;
        }
        if (end) {
            if (payload) return UmmkaPdfInvalid;
            data.length = kept;
            CGImageSourceRef cover = CGImageSourceCreateWithData((__bridge CFDataRef)data, options);
            if (!cover) return UmmkaPdfInvalid;
            UmmkaPdfStatus status = read_image(cover, max_w, max_h, YES, output);
            CFRelease(cover);
            return status;
        }
        offset += chunk;
    }
    return UmmkaPdfInvalid;
}

UmmkaPdfStatus ummka_image_pixels(NSFileHandle *file, int32_t max_width, int32_t max_height,
                                 BOOL card, int output) {
    struct stat info;
    if (fstat(file.fileDescriptor, &info) != 0 || !S_ISREG(info.st_mode)) return UmmkaPdfStorage;
    if (card && info.st_size > 16 * 1024 * 1024) return UmmkaPdfRasterBounds;
    NSString *fdPath = [NSString stringWithFormat:@"/dev/fd/%d", file.fileDescriptor];
    NSURL *url = [NSURL fileURLWithPath:fdPath];
    NSDictionary *options = @{(__bridge NSString *)kCGImageSourceShouldCache: @NO};
    CGImageSourceRef source = CGImageSourceCreateWithURL((__bridge CFURLRef)url, (__bridge CFDictionaryRef)options);
    if (!source) return UmmkaPdfInvalid;
    UmmkaPdfStatus status = card && has_animation(source)
        ? read_png_cover(file.fileDescriptor, (size_t)info.st_size, max_width, max_height,
                         (__bridge CFDictionaryRef)options, output)
        : read_image(source, max_width, max_height, card, output);
    CFRelease(source);
    return status;
}
