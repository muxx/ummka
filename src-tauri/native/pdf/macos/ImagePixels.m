#import "ImagePixels.h"
#import "../Raster.h"
#import <ImageIO/ImageIO.h>
#import <sys/stat.h>

static UmmkaPdfStatus draw_pixels(CGImageRef image, size_t w, size_t h, int fd) {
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
    BOOL ok = ummka_write_raster(fd, (const uint8_t *)header, sizeof(header))
           && ummka_write_raster(fd, bytes, w * h * 4);
    CGContextRelease(ctx);
    return ok ? UmmkaPdfOK : UmmkaPdfStorage;
}

static UmmkaPdfStatus read_image(CGImageSourceRef source, int32_t max_w, int32_t max_h, int fd) {
    CFStringRef type = CGImageSourceGetType(source);
    if (!type || !(CFEqual(type, CFSTR("public.png")) || CFEqual(type, CFSTR("public.jpeg"))))
        return UmmkaPdfInvalid;
    NSDictionary *info = CFBridgingRelease(CGImageSourceCopyPropertiesAtIndex(source, 0, NULL));
    double w = [info[(__bridge NSString *)kCGImagePropertyPixelWidth] doubleValue];
    double h = [info[(__bridge NSString *)kCGImagePropertyPixelHeight] doubleValue];
    if (!isfinite(w) || !isfinite(h) || w < 1 || h < 1) return UmmkaPdfInvalid;
    if (w * h > 33177600 || max_w <= 0 || max_h <= 0) return UmmkaPdfRasterBounds;
    double scale = fmin(1, fmin(max_w / w, max_h / h));
    scale = fmin(scale, fmin(sqrt(1048576 / (w * h)), 1048576 / fmax(w, h)));
    size_t width = (size_t)fmax(1, floor(w * scale));
    size_t height = (size_t)fmax(1, floor(h * scale));
    NSDictionary *options = @{
        (__bridge NSString *)kCGImageSourceCreateThumbnailFromImageAlways: @YES,
        (__bridge NSString *)kCGImageSourceThumbnailMaxPixelSize: @(MAX(width, height)),
        (__bridge NSString *)kCGImageSourceShouldCacheImmediately: @YES,
    };
    CGImageRef image = CGImageSourceCreateThumbnailAtIndex(source, 0, (__bridge CFDictionaryRef)options);
    if (!image) return UmmkaPdfInvalid;
    UmmkaPdfStatus status = CGImageSourceGetStatusAtIndex(source, 0) == kCGImageStatusComplete
        ? draw_pixels(image, width, height, fd) : UmmkaPdfInvalid;
    CGImageRelease(image);
    return status;
}

UmmkaPdfStatus ummka_image_pixels(NSFileHandle *file, int32_t max_width, int32_t max_height, int output) {
    struct stat info;
    if (fstat(file.fileDescriptor, &info) != 0 || !S_ISREG(info.st_mode)) return UmmkaPdfStorage;
    NSString *fdPath = [NSString stringWithFormat:@"/dev/fd/%d", file.fileDescriptor];
    NSURL *url = [NSURL fileURLWithPath:fdPath];
    CGImageSourceRef source = CGImageSourceCreateWithURL((__bridge CFURLRef)url,
        (__bridge CFDictionaryRef)@{(__bridge NSString *)kCGImageSourceShouldCache: @NO});
    if (!source) return UmmkaPdfInvalid;
    UmmkaPdfStatus status = read_image(source, max_width, max_height, output);
    CFRelease(source);
    return status;
}
