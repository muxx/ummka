#import "Reader.h"
#import <PDFKit/PDFKit.h>
#import <math.h>
#import <sys/stat.h>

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

- (void)readPage:(int32_t)number reply:(void (^)(UmmkaPdfStatus, double, double, NSString *))reply {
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
        NSRect bounds = [page boundsForBox:kPDFDisplayBoxCropBox];
        BOOL swap = page.rotation % 180 != 0;
        double width = swap ? bounds.size.height : bounds.size.width;
        double height = swap ? bounds.size.width : bounds.size.height;
        if (!page || !isfinite(width) || !isfinite(height) || width <= 0 || height <= 0) {
            reply(UmmkaPdfInvalid, 0, 0, @"");
            return;
        }
        // PDFKit's numberOfCharacters calls string internally.
        NSString *text = page.string ?: @"";
        if (text.length > 65536) {
            reply(UmmkaPdfTextLimit, 0, 0, @"");
            return;
        }
        reply(UmmkaPdfOK, width, height, text);
    }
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
