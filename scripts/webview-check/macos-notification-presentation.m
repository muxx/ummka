#import <UserNotifications/UserNotifications.h>
#import <AppKit/AppKit.h>
#include <assert.h>

// UNNotification has no public initializer. Supply its request through the same selector.
@interface FixtureNotification : NSObject
@property(nonatomic, strong) UNNotificationRequest *request;
@end
@implementation FixtureNotification
@end

int main(void) {
    @autoreleasepool {
        id<UNUserNotificationCenterDelegate> delegate = [NSClassFromString(@"UmmkaNotificationDelegate") new];
        assert(delegate);
        for (NSString *name in @[@"", @"crackle.caf"]) {
            UNMutableNotificationContent *content = [UNMutableNotificationContent new];
            if (name.length) content.sound = [UNNotificationSound soundNamed:name];
            FixtureNotification *notice = [FixtureNotification new];
            notice.request = [UNNotificationRequest requestWithIdentifier:@"test" content:content trigger:nil];
            __block BOOL called = NO;
            // Presentation does not access the center or require notification authorization.
            [delegate userNotificationCenter:(id)[NSObject new] willPresentNotification:(id)notice withCompletionHandler:^(UNNotificationPresentationOptions options) {
                called = YES;
                assert((options & UNNotificationPresentationOptionBanner) != 0);
                assert((options & UNNotificationPresentationOptionList) != 0);
                assert(((options & UNNotificationPresentationOptionSound) != 0) == (name.length > 0));
            }];
            assert(called);
        }
    }
}
