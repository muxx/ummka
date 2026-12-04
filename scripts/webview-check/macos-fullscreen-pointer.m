#import <AppKit/AppKit.h>
#include <math.h>
#include <unistd.h>

static CGPoint location(void) {
    CGEventRef event = CGEventCreate(NULL);
    CGPoint point = CGEventGetLocation(event);
    CFRelease(event);
    return point;
}

static void move(CGPoint point) {
    CGEventRef event = CGEventCreateMouseEvent(NULL, kCGEventMouseMoved, point, kCGMouseButtonLeft);
    CGEventPost(kCGHIDEventTap, event);
    CFRelease(event);
}

static BOOL frontmost(pid_t pid) {
    return NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier == pid;
}

static BOOL near(CGPoint a, CGPoint b) {
    return hypot(a.x - b.x, a.y - b.y) <= 3;
}

static CGRect window_frame(pid_t pid) {
    CFArrayRef rows = CGWindowListCopyWindowInfo(
        kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements,
        kCGNullWindowID);
    CGRect selected = CGRectZero;
    for (NSDictionary *row in (__bridge NSArray *)rows) {
        if ([row[(__bridge NSString *)kCGWindowOwnerPID] intValue] != pid ||
            [row[(__bridge NSString *)kCGWindowLayer] intValue] != 0) continue;
        CGRect frame;
        CFDictionaryRef bounds = (__bridge CFDictionaryRef)row[(__bridge NSString *)kCGWindowBounds];
        if (bounds && CGRectMakeWithDictionaryRepresentation(bounds, &frame) &&
            frame.size.width * frame.size.height > selected.size.width * selected.size.height) {
            selected = frame;
        }
    }
    if (rows) CFRelease(rows);
    return selected;
}

static void drag(CGEventType type, CGPoint point) {
    CGEventRef event = CGEventCreateMouseEvent(NULL, type, point, kCGMouseButtonLeft);
    CGEventPost(kCGHIDEventTap, event);
    CFRelease(event);
}

static int compact(pid_t pid, CGPoint inside) {
    CGRect frame = window_frame(pid);
    if (frame.size.width <= 680 || frame.size.height <= 0) return 4;
    CGPoint edge = CGPointMake(CGRectGetMaxX(frame) - 1, CGRectGetMidY(frame));
    move(edge);
    usleep(65000);
    if (!frontmost(pid)) return 3;
    drag(kCGEventLeftMouseDown, edge);
    const double distance = frame.size.width - 680;
    CGPoint point = edge;
    for (int step = 1; step <= 20; step++) {
        if (!frontmost(pid)) {
            drag(kCGEventLeftMouseUp, point);
            return 3;
        }
        point.x = edge.x - distance * step / 20;
        drag(kCGEventLeftMouseDragged, point);
        usleep(22000);
    }
    drag(kCGEventLeftMouseUp, point);
    move(inside);
    return 0;
}

int main(int argc, char **argv) {
    @autoreleasepool {
        if (argc != 3 && argc != 5) return 2;
        if (!CGPreflightPostEventAccess()) {
            fputs("The macOS runner cannot post pointer events\n", stderr);
            return 3;
        }
        pid_t pid = (pid_t)strtol(argv[1], NULL, 10);
        NSRunningApplication *fixture = [NSRunningApplication runningApplicationWithProcessIdentifier:pid];
        if (![fixture.bundleIdentifier isEqualToString:@"io.github.muxx.ummka.http-check"]) {
            fputs("The requested PID does not own the disposable test application\n", stderr);
            return 3;
        }
        if (strcmp(argv[2], "start") == 0 && !frontmost(pid)) {
            [fixture activateWithOptions:NSApplicationActivateAllWindows];
            for (int attempt = 0; attempt < 30 && !frontmost(pid); attempt++) usleep(30000);
        }
        if (!frontmost(pid)) {
            fputs("The disposable test application does not own the foreground\n", stderr);
            return 3;
        }
        CGRect display = CGDisplayBounds(CGMainDisplayID());
        CGPoint inside = CGPointMake(CGRectGetMidX(display), CGRectGetMidY(display));
        CGPoint top = CGPointMake(inside.x, CGRectGetMinY(display) + 1);
        CGPoint current = location();
        if (strcmp(argv[2], "start") == 0 && argc == 3) {
            move(inside);
            printf("%.2f %.2f\n", current.x, current.y);
            return 0;
        }
        if (strcmp(argv[2], "compact") == 0 && argc == 3 && near(current, inside)) {
            return compact(pid, inside);
        }
        if (strcmp(argv[2], "park") == 0 && argc == 3 && near(current, inside)) {
            // Entering a Space can reveal the controls under a stationary cursor.
            // Deliver movement inside the fullscreen window after the transition.
            move(CGPointMake(inside.x - 24, inside.y));
            usleep(40000);
            if (!frontmost(pid)) return 3;
            move(inside);
            return 0;
        }
        if (strcmp(argv[2], "reveal") == 0 && argc == 3 && near(current, inside)) {
            move(top);
            return 0;
        }
        if (strcmp(argv[2], "hide") == 0 && argc == 3 && near(current, top)) {
            // Cross the system menu region before reaching the WebView.
            for (int step = 1; step <= 10; step++) {
                if (!frontmost(pid)) return 3;
                move(CGPointMake(inside.x, top.y + (inside.y - top.y) * step / 10));
                usleep(40000);
            }
            return 0;
        }
        if (strcmp(argv[2], "restore") == 0 && argc == 5 && (near(current, inside) || near(current, top))) {
            move(CGPointMake(strtod(argv[3], NULL), strtod(argv[4], NULL)));
            return 0;
        }
        fputs("The test pointer moved independently or the requested phase was invalid\n", stderr);
        return 4;
    }
}
