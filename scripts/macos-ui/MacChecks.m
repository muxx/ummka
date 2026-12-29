#import <XCTest/XCTest.h>
#import <AppKit/AppKit.h>

static XCUICoordinate *point(XCUIElement *window, CGFloat x, CGFloat y) {
    XCUICoordinate *origin = [window coordinateWithNormalizedOffset:CGVectorMake(0, 0)];
    return [origin coordinateWithOffset:CGVectorMake(x, y)];
}

static void drag(XCUICoordinate *start, CGFloat dx, CGFloat dy) {
    if (dx == 0 && dy == 0) return;
    [start clickForDuration:0.15 thenDragToCoordinate:[start coordinateWithOffset:CGVectorMake(dx, dy)]];
}

static void resize(XCUIElement *window, CGSize target) {
    CGSize size = window.frame.size;
    drag(point(window, size.width - 1, size.height - 1), target.width - size.width, target.height - size.height);
}

static CGPoint cursor(void) {
    CGEventRef event = CGEventCreate(NULL);
    CGPoint location = CGEventGetLocation(event);
    CFRelease(event);
    return location;
}

@interface MacChecks : XCTestCase
@property NSURL *fixture;
@property XCUIApplication *app;
@end

@implementation MacChecks
- (void)setUp {
    [super setUp];
    self.continueAfterFailure = NO;
    NSDictionary *env = NSProcessInfo.processInfo.environment;
    XCTAssertGreaterThan([env[@"CM_BUILD_ID"] length], 0u);
    self.fixture = [NSURL fileURLWithPath:env[@"FIXTURE"] isDirectory:YES];
}

- (XCUIElement *)launch {
    [self.app launch];
    XCUIElement *window = self.app.windows.firstMatch;
    XCTAssertTrue([window waitForExistenceWithTimeout:10], @"%@", self.app.debugDescription);
    return window;
}

- (void)waitFor:(NSString *)step until:(BOOL (^)(void))condition {
    NSTimeInterval deadline = NSProcessInfo.processInfo.systemUptime + 10;
    do {
        if (condition()) return;
        [NSThread sleepForTimeInterval:0.1];
    } while (NSProcessInfo.processInfo.systemUptime < deadline);
    XCTFail(@"Timed out waiting for %@. %@", step, self.app.debugDescription);
}

- (void)checkFrame:(CGRect)frame {
    [self waitFor:NSStringFromRect(frame) until:^BOOL{
        return CGRectEqualToRect(self.app.windows.firstMatch.frame, frame);
    }];
}

- (void)quit {
    [self.app typeKey:@"q" modifierFlags:XCUIKeyModifierCommand];
    XCTAssertTrue([self.app waitForState:XCUIApplicationStateNotRunning timeout:10]);
}

- (void)zoom {
    XCUIElement *menu = self.app.menuBars.menuBarItems[@"Window"];
    [menu click];
    [menu.menuItems[@"Zoom"] click];
}

- (void)toggleFullscreen {
    [self.app typeKey:@"f" modifierFlags:XCUIKeyModifierCommand | XCUIKeyModifierControl];
}

- (BOOL)saved:(NSString *)key equals:(BOOL)value {
    CFStringRef domain = (__bridge CFStringRef)[NSBundle bundleWithURL:self.fixture].bundleIdentifier;
    CFPreferencesAppSynchronize(domain);
    Boolean valid = false;
    BOOL saved = CFPreferencesGetAppBooleanValue((__bridge CFStringRef)key, domain, &valid);
    return valid && saved == value;
}

- (void)checkZoom {
    [self waitFor:@"Zoom" until:^BOOL{
        return self.app.windows.firstMatch.frame.size.width > 640 && [self saved:@"MainWindowZoomed" equals:YES];
    }];
}

- (void)checkFullscreen:(BOOL)expected {
    [self waitFor:@"fullscreen transition" until:^BOOL{
        CGRect frame = self.app.windows.firstMatch.frame;
        return CGRectEqualToRect(frame, CGDisplayBounds(CGMainDisplayID())) == expected &&
            [self saved:@"MainWindowFullscreen" equals:expected];
    }];
}

- (void)testWindow {
    XCTAssertTrue([[NSBundle bundleWithURL:self.fixture].bundleIdentifier hasPrefix:@"io.github.muxx.ummka.window-state-check."]);
    self.app = [[XCUIApplication alloc] initWithURL:self.fixture];
    self.app.launchArguments = @[@"-ApplePersistenceIgnoreState", @"YES", @"-AppleLanguages", @"(en)"];
    CGRect ordinary = CGRectMake(80, 110, 640, 536);
    XCUIElement *window = [self launch];
    CGRect initial = window.frame;
    drag(point(window, 1, 1), ordinary.origin.x - initial.origin.x, ordinary.origin.y - initial.origin.y);
    resize(window, ordinary.size);
    [self checkFrame:ordinary];
    [self quit];
    [self launch];
    [self checkFrame:ordinary];
    [self zoom];
    [self checkZoom];
    [self quit];
    [self launch];
    [self checkZoom];
    [self zoom];
    [self checkFrame:ordinary];

    for (NSNumber *zoomed in @[@NO, @YES]) {
        if (zoomed.boolValue) {
            [self zoom];
            [self checkZoom];
        }
        [self toggleFullscreen];
        [self checkFullscreen:YES];
        [self quit];
        XCTAssertTrue([self saved:@"MainWindowZoomed" equals:zoomed.boolValue]);
        [self launch];
        [self checkFullscreen:YES];
        [self toggleFullscreen];
        [self checkFullscreen:NO];
        if (zoomed.boolValue) {
            [self checkZoom];
            [self zoom];
        }
        [self checkFrame:ordinary];
        [self quit];
        if (!zoomed.boolValue) {
            XCTAssertTrue([self saved:@"MainWindowFullscreen" equals:NO]);
            [self launch];
            [self checkFrame:ordinary];
            [self checkFullscreen:NO];
        }
    }
}

- (void)checkControls:(XCUIElement *)window {
    [self waitFor:@"three system controls centered on the header" until:^BOOL{
        CGRect frame = window.frame;
        NSMutableSet *seen = [NSMutableSet set];
        for (XCUIElement *button in [window childrenMatchingType:XCUIElementTypeButton].allElementsBoundByIndex) {
            if (![button.identifier hasPrefix:@"_XCUI:"]) continue;
            CGRect rect = button.frame;
            if (CGRectGetMaxX(rect) - frame.origin.x > 80 || fabs(CGRectGetMidY(rect) - frame.origin.y - 23) > 1) return NO;
            if ([button.identifier isEqualToString:@"_XCUI:CloseWindow"] &&
                fabs(CGRectGetMidX(rect) - frame.origin.x - 24) > 1) return NO;
            [seen addObject:button.identifier];
        }
        return [seen containsObject:@"_XCUI:CloseWindow"] && [seen containsObject:@"_XCUI:MinimizeWindow"] &&
            ([seen containsObject:@"_XCUI:ZoomWindow"] || [seen containsObject:@"_XCUI:FullScreenWindow"]);
    }];
}

- (void)testOffline {
    XCTAssertEqualObjects([NSBundle bundleWithURL:self.fixture].bundleIdentifier, @"muxx.ummka");
    self.app = [[XCUIApplication alloc] initWithURL:self.fixture];
    for (int pass = 0; pass < 2; pass++) {
        XCUIElement *window = [self launch];
        XCUIElement *field = window.webViews.textFields.firstMatch;
        XCTAssertTrue([field waitForExistenceWithTimeout:8] && field.enabled, @"%@", window.debugDescription);
        [self checkControls:window];
        CGRect original = window.frame;
        CGRect narrow = original;
        narrow.size.width = 400;
        resize(window, narrow.size);
        [self checkFrame:narrow];
        [self checkControls:window];
        resize(window, original.size);
        [self checkFrame:original];
        [self checkControls:window];
        [self quit];
    }
}

// The WebView owns transition timing. Acknowledge each move before it checks
// the toolbar, Search focus and reading position and requests the next move.
- (void)testPointer {
    NSString *identity = @"io.github.muxx.ummka.http-check";
    self.app = [[XCUIApplication alloc] initWithBundleIdentifier:identity];
    CGRect display = CGDisplayBounds(CGMainDisplayID());
    CGPoint center = CGPointMake(CGRectGetMidX(display), CGRectGetMidY(display));
    CGPoint top = CGPointMake(center.x, 1);
    CGPoint original = cursor();
    CGPoint expected = original;
    for (int step = 0; step < 10; step++) {
        NSURL *request = [self.fixture URLByAppendingPathComponent:[NSString stringWithFormat:@"move-%d", step]];
        __block NSDictionary *move;
        [self waitFor:@"pointer request" until:^BOOL{
            NSData *data = [NSData dataWithContentsOfURL:request];
            if (data) move = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
            return move != nil;
        }];
        NSString *action = move[@"action"];
        NSRunningApplication *process = [NSRunningApplication runningApplicationWithProcessIdentifier:[move[@"pid"] intValue]];
        XCTAssertEqualObjects(process.bundleIdentifier, identity);
        if (step == 0) {
            XCTAssertEqualObjects(action, @"start");
            [process activateWithOptions:NSApplicationActivateAllWindows];
            [self waitFor:@"foreground fixture" until:^BOOL{ return process.active; }];
        }
        XCTAssertTrue(process.active);
        CGPoint actual = cursor();
        XCTAssertLessThanOrEqual(hypot(actual.x - expected.x, actual.y - expected.y), 3);
        XCUIElement *window = self.app.windows.firstMatch;
        CGRect frame = window.frame;
        if ([action isEqualToString:@"compact"]) {
            XCTAssertGreaterThan(frame.size.width, 680);
            drag(point(window, frame.size.width - 1, frame.size.height / 2), 680 - frame.size.width, 0);
        }
        if ([action isEqualToString:@"park"]) [point(window, center.x - 24, center.y) hover];
        BOOL restore = [action isEqualToString:@"restore"];
        expected = restore ? original : ([action isEqualToString:@"reveal"] ? top : center);
        XCTAssertTrue(process.active);
        [point(window, expected.x - frame.origin.x, expected.y - frame.origin.y) hover];
        actual = cursor();
        XCTAssertLessThanOrEqual(hypot(actual.x - expected.x, actual.y - expected.y), 3);
        NSString *reply = [NSString stringWithFormat:@"%f %f", original.x, original.y];
        XCTAssertTrue([reply writeToURL:[request URLByAppendingPathExtension:@"done"] atomically:YES encoding:NSUTF8StringEncoding error:nil]);
        if (restore) return;
    }
    XCTFail(@"Missing cursor restoration");
}
@end
