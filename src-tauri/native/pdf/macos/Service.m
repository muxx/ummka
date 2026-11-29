#import "Reader.h"
#import "ImagePixels.h"
#include "../Raster.h"
#import <PDFKit/PDFKit.h>
#import <math.h>
#import <sys/stat.h>

static CGSize visible_page_size(CGPDFPageRef source) {
    CGRect crop = CGRectIntersection(CGPDFPageGetBoxRect(source, kCGPDFCropBox),
                                     CGPDFPageGetBoxRect(source, kCGPDFMediaBox));
    return CGPDFPageGetRotationAngle(source) % 180 == 0
        ? crop.size
        : CGSizeMake(crop.size.height, crop.size.width);
}

static UmmkaPdfStatus render_region(PDFPage *page, UmmkaPdfRegion region, int fd) {
    CGPDFPageRef source = page.pageRef;
    if (!source) return UmmkaPdfInvalid;
    CGSize size = visible_page_size(source);
    int32_t pageHeight = ummka_raster_height(region, size.width, size.height);
    if (!pageHeight) return UmmkaPdfRasterBounds;
    size_t stride = (size_t)region.width * 4;
    CGColorSpaceRef rgb = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
    if (!rgb) return UmmkaPdfStorage;
    CGContextRef ctx = CGBitmapContextCreate(NULL, (size_t)region.width, (size_t)region.height,
                                            8, stride, rgb, (CGBitmapInfo)kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big);
    CGColorSpaceRelease(rgb);
    if (!ctx) return UmmkaPdfStorage;
    CGRect rect = CGRectMake(0, 0, region.width, region.height);
    CGContextSetRGBFillColor(ctx, 1, 1, 1, 1);
    CGContextFillRect(ctx, rect);
    CGContextTranslateCTM(ctx, -(CGFloat)region.x, (CGFloat)region.height + region.y - pageHeight);
    // The default PDF drawing transform shrinks but does not enlarge its box.
    CGContextScaleCTM(ctx, (CGFloat)region.page_width / size.width, (CGFloat)pageHeight / size.height);
    CGContextConcatCTM(ctx, CGPDFPageGetDrawingTransform(source, kCGPDFCropBox,
                                                         CGRectMake(0, 0, size.width, size.height), 0, true));
    CGContextDrawPDFPage(ctx, source);
    CGContextFlush(ctx);
    int written = ummka_write_raster(fd, CGBitmapContextGetData(ctx), stride * (size_t)region.height);
    CGContextRelease(ctx);
    return written ? UmmkaPdfOK : UmmkaPdfStorage;
}

@interface Reader : NSObject <UmmkaPdfReader>
@end

@implementation Reader {
    NSFileHandle *_file;
    PDFDocument *_document;
}
- (void)openFile:(NSFileHandle *)file reply:(void (^)(UmmkaPdfStatus, int32_t))reply {
    @synchronized (self) {
        struct stat info;
        if (_document || fstat(file.fileDescriptor, &info) != 0 || !S_ISREG(info.st_mode)) {
            reply(UmmkaPdfStorage, 0);
            return;
        }
        NSString *fdPath = [NSString stringWithFormat:@"/dev/fd/%d", file.fileDescriptor];
        PDFDocument *document = [[PDFDocument alloc] initWithURL:[NSURL fileURLWithPath:fdPath]];
        if (document.isLocked) {
            reply(UmmkaPdfPassword, 0);
        } else if (!document || document.pageCount == 0 || document.pageCount > INT32_MAX) {
            reply(UmmkaPdfInvalid, 0);
        } else {
            _file = file;
            _document = document;
            reply(UmmkaPdfOK, (int32_t)document.pageCount);
        }
    }
}

- (void)readPage:(int32_t)number includeText:(BOOL)includeText reply:(void (^)(UmmkaPdfStatus, double, double, NSString *))reply {
    @synchronized (self) {
        if (!_document) {
            reply(UmmkaPdfClosed, 0, 0, @"");
            return;
        }
        if (number < 1 || (NSUInteger)number > _document.pageCount) {
            reply(UmmkaPdfPageRange, 0, 0, @"");
            return;
        }
        PDFPage *page = [_document pageAtIndex:(NSUInteger)(number - 1)];
        CGPDFPageRef source = page.pageRef;
        if (!source) {
            reply(UmmkaPdfInvalid, 0, 0, @"");
            return;
        }
        CGSize size = visible_page_size(source);
        if (!isfinite(size.width) || !isfinite(size.height) || size.width <= 0 || size.height <= 0) {
            reply(UmmkaPdfInvalid, 0, 0, @"");
            return;
        }
        // Read the string once when requested. PDFKit's numberOfCharacters calls string internally.
        NSString *text = includeText ? (page.string ?: @"") : @"";
        if (text.length > 65536) {
            reply(UmmkaPdfTextLimit, 0, 0, @"");
            return;
        }
        reply(UmmkaPdfOK, size.width, size.height, text);
    }
}

- (void)renderPage:(int32_t)number pageWidth:(int32_t)pageWidth x:(int32_t)x y:(int32_t)y
             width:(int32_t)width height:(int32_t)height output:(NSFileHandle *)output
             reply:(void (^)(UmmkaPdfStatus))reply {
    @synchronized (self) {
        UmmkaPdfStatus status = UmmkaPdfClosed;
        if (_document && (number < 1 || (NSUInteger)number > _document.pageCount)) {
            status = UmmkaPdfPageRange;
        } else if (_document) {
            UmmkaPdfRegion region = {pageWidth, x, y, width, height};
            status = render_region([_document pageAtIndex:(NSUInteger)(number - 1)], region, output.fileDescriptor);
        }
        [output closeFile];
        reply(status);
    }
}

- (void)renderImage:(NSFileHandle *)file maxWidth:(int32_t)width maxHeight:(int32_t)height
             card:(BOOL)card output:(NSFileHandle *)output reply:(void (^)(UmmkaPdfStatus))reply {
    UmmkaPdfStatus status = ummka_image_pixels(file, width, height, card, output.fileDescriptor);
    [output closeFile];
    reply(status);
}

- (void)closeWithReply:(void (^)(void))reply {
    @synchronized (self) {
        _document = nil;
        _file = nil;
        reply();
    }
}
@end

@interface Listener : NSObject <NSXPCListenerDelegate>
@end
@implementation Listener
- (BOOL)listener:(NSXPCListener *)listener shouldAcceptNewConnection:(NSXPCConnection *)connection {
    (void)listener;
    connection.exportedInterface = [NSXPCInterface interfaceWithProtocol:@protocol(UmmkaPdfReader)];
    connection.exportedObject = [Reader new];
    [connection resume];
    return YES;
}
@end

int main(void) {
    @autoreleasepool {
        __attribute__((objc_precise_lifetime)) Listener *delegate = [Listener new];
        NSXPCListener *listener = NSXPCListener.serviceListener;
        listener.delegate = delegate;
        [listener resume];
        [[NSRunLoop currentRunLoop] run];
    }
    return 0;
}
