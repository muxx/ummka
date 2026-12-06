#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>

bool ummka_fixture_wheel(NSView *view, double x, double y, int delta) {
    NSPoint local = NSMakePoint(x, view.isFlipped ? y : NSHeight(view.bounds) - y);
    if (!NSPointInRect(local, view.bounds)) return false;
    NSPoint point = [view convertPoint:local toView:nil];
    CGEventRef wheel = CGEventCreateScrollWheelEvent2(NULL, kCGScrollEventUnitPixel, 1, -delta, 0, 0);
    if (!wheel) return false;
    // This event has no window. Supply the location in the fixture window's coordinates.
    CGEventSetLocation(wheel, CGPointMake(point.x, CGDisplayBounds(CGMainDisplayID()).size.height - point.y));
    NSEvent *event = [NSEvent eventWithCGEvent:wheel];
    CFRelease(wheel);
    if (!event) return false;
    [view scrollWheel:event];
    return true;
}
