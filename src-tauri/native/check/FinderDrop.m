#import <AppKit/AppKit.h>

// Wry reads these two NSDraggingInfo properties from the drag destination callbacks.
@interface UmmkaFixtureDrag : NSObject
@property(nonatomic, strong) NSPasteboard *draggingPasteboard;
@property(nonatomic) NSPoint draggingLocation;
@end
@implementation UmmkaFixtureDrag
@end

void ummka_fixture_drop(NSView *view, NSURL *url, double x, double y) {
    NSPasteboard *board = [NSPasteboard pasteboardWithUniqueName];
    @try {
        if (![board writeObjects:@[url]]) return;
        UmmkaFixtureDrag *drag = [UmmkaFixtureDrag new];
        drag.draggingPasteboard = board;
        NSPoint local = NSMakePoint(x, view.isFlipped ? y : NSHeight(view.bounds) - y);
        drag.draggingLocation = [view convertPoint:local toView:nil];
        id<NSDraggingDestination> target = (id<NSDraggingDestination>)view;
        id<NSDraggingInfo> sender = (id<NSDraggingInfo>)drag;
        if ([target draggingEntered:sender] != NSDragOperationNone) {
            [target draggingUpdated:sender];
            [target performDragOperation:sender];
        }
    } @finally {
        [board releaseGlobally];
    }
}

// This entry point exists only in the isolated webview-check bundle.
void ummka_fixture_paste(NSView *view, bool mixed, bool plainURL, const unsigned char *icon, size_t iconLength) {
    NSPasteboard *board = [NSPasteboard generalPasteboard];
    if (plainURL) {
        [board clearContents];
        [board setString:@"https://example.com" forType:NSPasteboardTypeString];
        [NSApp sendAction:@selector(pasteAsPlainText:) to:view from:nil];
        return;
    }
    // Mixed paste uses blue/yellow. Only the red/green image is allowed to reach the upload fixture.
    NSString *encoded = mixed ? @"iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGNgYPj//z8DAAj+Av5VTYf5AAAAAElFTkSuQmCC" : @"iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGP4z8DA8J8BAAf/Af8Bf4mnAAAAAElFTkSuQmCC";
    NSData *png = iconLength ? [NSData dataWithBytes:icon length:iconLength] : [[NSData alloc] initWithBase64EncodedString:encoded options:0];
    NSPasteboardItem *item = [NSPasteboardItem new];
    [item setData:png forType:NSPasteboardTypePNG];
    if (mixed) [item setString:@"clipboard mixed text" forType:NSPasteboardTypeString];
    [board clearContents];
    [board writeObjects:@[item]];
    [NSApp sendAction:@selector(paste:) to:view from:nil];
}
