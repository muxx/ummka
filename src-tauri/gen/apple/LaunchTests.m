#import <XCTest/XCTest.h>

@interface LaunchTests : XCTestCase
@end

@implementation LaunchTests

- (void)testServerAddressAfterRelaunch {
    self.continueAfterFailure = NO;
    // The test runner has no host target. Exercise the package installed by simctl.
    XCUIApplication *app = [[XCUIApplication alloc] initWithBundleIdentifier:@"io.github.muxx.ummka.dev.ios"];
    NSString *first = @"chat.example.test";
    // WKWebView can expose the HTML identifier or the associated localized label.
    NSPredicate *server = [NSPredicate predicateWithFormat:
        @"identifier == %@ OR label IN %@ OR placeholderValue == %@",
        @"server-address", @[@"Server address", @"Адрес сервера"], @"chat.example.org/mattermost"];
    for (NSString *address in @[first, @"other.example.test"]) {
        [app launch];
        // A cold iPad can draw the form before WebKit publishes its accessibility subtree.
        // Query by the server field itself, independent of the accessibility container.
        NSTimeInterval start = NSProcessInfo.processInfo.systemUptime;
        XCUIElementQuery *fields = [app.textFields matchingPredicate:server];
        XCUIElement *field = fields.firstMatch;
        if (![field waitForExistenceWithTimeout:90]) {
            XCTFail(@"Server address did not appear. Application hierarchy: %@", app.debugDescription);
            return;
        }
        NSLog(@"Server field available after %.1f seconds", NSProcessInfo.processInfo.systemUptime - start);
        NSPredicate *ready = [NSPredicate predicateWithFormat:@"hittable == YES"];
        [self expectationForPredicate:ready evaluatedWithObject:field handler:nil];
        [self waitForExpectationsWithTimeout:20 handler:nil];
        [field tap];
        // The second launch is allowed to restore a draft.
        if ([field.value isEqual:first]) {
            [field typeKey:@"a" modifierFlags:XCUIKeyModifierCommand];
        }
        [field typeText:address];
        // WebKit can replace the accessibility node while the iPad keyboard opens.
        // Match the exact value on a fresh snapshot of the server field.
        XCUIElement *entered = [fields matchingPredicate:[NSPredicate predicateWithFormat:@"value == %@", address]].firstMatch;
        XCTAssertTrue([entered waitForExistenceWithTimeout:30], @"Expected %@, found %@", address, fields.firstMatch.debugDescription);
        // Negative control: finding a field alone cannot satisfy the value check.
        XCUIElement *absent = [fields matchingPredicate:[NSPredicate predicateWithFormat:@"value == %@", @"absent.example.test"]].firstMatch;
        XCTAssertFalse([absent waitForExistenceWithTimeout:0.3]);
        [app terminate];
        XCTAssertTrue([app waitForState:XCUIApplicationStateNotRunning timeout:10]);
    }
}

@end
