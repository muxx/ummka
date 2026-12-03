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
