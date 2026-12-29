#import <XCTest/XCTest.h>

@interface LaunchTests : XCTestCase
@end

@implementation LaunchTests

- (XCTWaiterResult)waitForValue:(NSString *)value inField:(XCUIElement *)field timeout:(NSTimeInterval)timeout {
    NSPredicate *matches = [NSPredicate predicateWithFormat:@"value == %@", value];
    XCTNSPredicateExpectation *expected = [[XCTNSPredicateExpectation alloc] initWithPredicate:matches object:field];
    return [XCTWaiter waitForExpectations:@[expected] timeout:timeout];
}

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
        XCUIElement *field = [app.webViews.textFields matchingPredicate:server].firstMatch;
        XCTAssertTrue([field waitForExistenceWithTimeout:30]);
        NSPredicate *ready = [NSPredicate predicateWithFormat:@"hittable == YES"];
        [self expectationForPredicate:ready evaluatedWithObject:field handler:nil];
        [self waitForExpectationsWithTimeout:10 handler:nil];
        [field tap];
        // The second launch is allowed to restore a draft.
        if ([field.value isEqual:first]) {
            [field typeKey:@"a" modifierFlags:XCUIKeyModifierCommand];
        }
        [field typeText:address];
        XCTAssertEqual([self waitForValue:address inField:field timeout:10], XCTWaiterResultCompleted);
        // Negative control: finding a field alone cannot satisfy the value check.
        XCTAssertEqual([self waitForValue:@"absent.example.test" inField:field timeout:0.3], XCTWaiterResultTimedOut);
        [app terminate];
        XCTAssertTrue([app waitForState:XCUIApplicationStateNotRunning timeout:10]);
    }
}

@end
