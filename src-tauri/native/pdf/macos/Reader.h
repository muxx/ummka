#import <Foundation/Foundation.h>

typedef NS_ENUM(int32_t, UmmkaPdfStatus) {
    UmmkaPdfOK = 0,
    UmmkaPdfInvalid,
    UmmkaPdfPassword,
    UmmkaPdfPageRange,
    UmmkaPdfTextLimit,
    UmmkaPdfClosed,
    UmmkaPdfStorage,
    UmmkaPdfRasterBounds,
};

@protocol UmmkaPdfReader
- (void)openFile:(NSFileHandle *)file reply:(void (^)(UmmkaPdfStatus, int32_t))reply;
- (void)readPage:(int32_t)number includeText:(BOOL)includeText reply:(void (^)(UmmkaPdfStatus, double, double, NSString *))reply;
- (void)renderPage:(int32_t)number pageWidth:(int32_t)pageWidth x:(int32_t)x y:(int32_t)y
             width:(int32_t)width height:(int32_t)height output:(NSFileHandle *)output
             reply:(void (^)(UmmkaPdfStatus))reply;
- (void)renderImage:(NSFileHandle *)file maxWidth:(int32_t)width maxHeight:(int32_t)height
             card:(BOOL)card output:(NSFileHandle *)output reply:(void (^)(UmmkaPdfStatus))reply;
- (void)closeWithReply:(void (^)(void))reply;
@end
