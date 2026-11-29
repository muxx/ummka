#import <Foundation/Foundation.h>

typedef NS_ENUM(int32_t, UmmkaPdfStatus) {
    UmmkaPdfOK = 0,
    UmmkaPdfInvalid,
    UmmkaPdfPassword,
    UmmkaPdfPageRange,
    UmmkaPdfTextLimit,
    UmmkaPdfClosed,
    UmmkaPdfStorage,
};

@protocol UmmkaPdfReader
- (void)openFile:(NSFileHandle *)file reply:(void (^)(UmmkaPdfStatus, int32_t))reply;
- (void)readPage:(int32_t)number reply:(void (^)(UmmkaPdfStatus, double, double, NSString *))reply;
- (void)closeWithReply:(void (^)(void))reply;
@end
