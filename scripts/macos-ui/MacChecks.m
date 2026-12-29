#import <XCTest/XCTest.h>
#import <ApplicationServices/ApplicationServices.h>

@interface MacChecks : XCTestCase
@end

@implementation MacChecks
- (void)testHostedMac {
    self.continueAfterFailure = NO;
    NSDictionary *env = NSProcessInfo.processInfo.environment;
    NSString *root = env[@"CM_BUILD_DIR"];
    XCTAssertGreaterThan(root.length, 0u);
    XCTAssertTrue(AXIsProcessTrusted(), @"The UI runner needs Accessibility for window checks");
    XCTAssertTrue(CGPreflightPostEventAccess(), @"The UI runner needs pointer access");
    // Run the same suite as the release job, without XCTest injection in the app.
    NSMutableDictionary *child = [NSMutableDictionary dictionary];
    for (NSString *key in @[@"HOME", @"USER", @"TMPDIR", @"LANG", @"CI", @"CM_BUILD_DIR",
                            @"CM_PROJECT_ID", @"CM_BUILD_ID", @"CARGO_HOME", @"RUSTUP_HOME", @"DEVELOPER_DIR"]) {
        if (env[key]) child[key] = env[key];
    }
    child[@"PATH"] = env[@"CHECK_PATH"];
    for (NSString *phase in @[@"build", @"archive"]) {
        NSTask *task = [[NSTask alloc] init];
        task.environment = child;
        task.executableURL = [NSURL fileURLWithPath:@"/bin/bash"];
        task.arguments = @[@"scripts/check-macos-ci.sh", phase];
        task.currentDirectoryURL = [NSURL fileURLWithPath:root];
        NSError *error = nil;
        XCTAssertTrue([task launchAndReturnError:&error], @"%@", error);
        [task waitUntilExit];
        XCTAssertEqual(task.terminationStatus, 0, @"macOS %@ failed", phase);
    }
}
@end
