#import "Reader.h"
#import <math.h>
#import <stdlib.h>
#import <string.h>

static id<UmmkaPdfReader> proxy(NSXPCConnection *connection) {
    return [connection synchronousRemoteObjectProxyWithErrorHandler:^(NSError *error) {
        // An unanswered call retains its initial closed status.
        (void)error;
    }];
}

static NSXPCConnection *connectReader(void) {
    NSXPCConnection *connection = [[NSXPCConnection alloc]
        initWithServiceName:@"io.github.muxx.ummka.pdf-reader"];
    connection.remoteObjectInterface = [NSXPCInterface interfaceWithProtocol:@protocol(UmmkaPdfReader)];
    [connection resume];
    return connection;
}

int32_t ummka_pdf_open(int fd, void **handle, int32_t *pages) {
    @autoreleasepool {
        NSXPCConnection *connection = connectReader();
        NSFileHandle *file = [[NSFileHandle alloc] initWithFileDescriptor:fd closeOnDealloc:NO];
        __block UmmkaPdfStatus status = UmmkaPdfClosed;
        [proxy(connection) openFile:file reply:^(UmmkaPdfStatus code, int32_t count) {
            status = code;
            if (code == UmmkaPdfOK) {
                if (count > 0) *pages = count;
                else status = UmmkaPdfInvalid;
            }
        }];
        if (status == UmmkaPdfOK) {
            *handle = (__bridge_retained void *)connection;
        } else {
            [connection invalidate];
        }
        return status;
    }
}

int32_t ummka_pdf_read(void *handle, int32_t page, double *width, double *height,
                       uint8_t **utf8, size_t *length) {
    @autoreleasepool {
        NSXPCConnection *connection = (__bridge NSXPCConnection *)handle;
        __block UmmkaPdfStatus status = UmmkaPdfClosed;
        [proxy(connection) readPage:page includeText:(utf8 != NULL) reply:^(UmmkaPdfStatus code, double w, double h, NSString *text) {
            status = code;
            if (code != UmmkaPdfOK) return;
            if (!isfinite(w) || !isfinite(h) || w <= 0 || h <= 0 || !text) {
                status = UmmkaPdfInvalid;
                return;
            }
            *width = w;
            *height = h;
            if (!utf8) return;
            if (text.length > 65536) {
                status = UmmkaPdfTextLimit;
                return;
            }
            NSData *bytes = [text dataUsingEncoding:NSUTF8StringEncoding];
            if (!bytes) {
                status = UmmkaPdfInvalid;
                return;
            }
            *length = bytes.length;
            if (bytes.length) {
                *utf8 = malloc(bytes.length);
                if (!*utf8) {
                    status = UmmkaPdfStorage;
                    return;
                }
                memcpy(*utf8, bytes.bytes, bytes.length);
            }
        }];
        return status;
    }
}

int32_t ummka_pdf_render(void *handle, int32_t number, int32_t page_width,
                         int32_t x, int32_t y, int32_t width, int32_t height, int output_fd) {
    @autoreleasepool {
        NSXPCConnection *connection = (__bridge NSXPCConnection *)handle;
        NSFileHandle *output = [[NSFileHandle alloc] initWithFileDescriptor:output_fd closeOnDealloc:NO];
        __block UmmkaPdfStatus status = UmmkaPdfClosed;
        [proxy(connection) renderPage:number pageWidth:page_width x:x y:y width:width height:height
                              output:output reply:^(UmmkaPdfStatus code) { status = code; }];
        return status;
    }
}

void ummka_pdf_free_text(uint8_t *utf8) { free(utf8); }

void ummka_pdf_close(void *handle) {
    @autoreleasepool {
        NSXPCConnection *connection = (__bridge_transfer NSXPCConnection *)handle;
        [proxy(connection) closeWithReply:^{}];
        [connection invalidate];
    }
}

int32_t ummka_render_image(int fd, int32_t width, int32_t height, int output_fd, bool card) {
    @autoreleasepool {
        NSXPCConnection *connection = connectReader();
        NSFileHandle *source = [[NSFileHandle alloc] initWithFileDescriptor:fd closeOnDealloc:NO];
        NSFileHandle *output = [[NSFileHandle alloc] initWithFileDescriptor:output_fd closeOnDealloc:NO];
        __block UmmkaPdfStatus status = UmmkaPdfClosed;
        [proxy(connection) renderImage:source maxWidth:width maxHeight:height card:card output:output
                                reply:^(UmmkaPdfStatus code) { status = code; }];
        [connection invalidate];
        return status;
    }
}
