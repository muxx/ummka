#import <UserNotifications/UserNotifications.h>
#import <AppKit/AppKit.h>
#include <assert.h>
#import <Intents/Intents.h>

// UNNotification has no public initializer. Supply its request through the same selector.
@interface FixtureNotification : NSObject
@property(nonatomic, strong) UNNotificationRequest *request;
@end
@implementation FixtureNotification
@end

@interface FixtureSettings : NSObject
@property(nonatomic) UNAuthorizationStatus authorizationStatus;
@property(nonatomic) UNNotificationSetting soundSetting;
@property(nonatomic) UNNotificationSetting scheduledDeliverySetting;
@end
@implementation FixtureSettings
@end

extern BOOL ummka_allows_app_audio(UNNotificationSettings *, INFocusStatusAuthorizationStatus, NSNumber *) API_AVAILABLE(macos(12.0));
extern void ummka_can_play_notification_audio(void *, void (*)(void *, bool));
static void check_unentitled_route(void *context, bool allowed) {
    assert(!allowed);
    *(bool *)context = true;
}

int main(void) {
    @autoreleasepool {
        bool completed = false;
        ummka_can_play_notification_audio(&completed, check_unentitled_route);
        assert(completed);
        if (@available(macOS 12.0, *)) {
            FixtureSettings *settings = [FixtureSettings new];
            settings.authorizationStatus = UNAuthorizationStatusAuthorized;
            settings.soundSetting = UNNotificationSettingEnabled;
            INFocusStatusAuthorizationStatus authorized = INFocusStatusAuthorizationStatusAuthorized;
            assert(ummka_allows_app_audio((id)settings, authorized, @NO));
            assert(!ummka_allows_app_audio((id)settings, authorized, @YES));
            assert(!ummka_allows_app_audio((id)settings, authorized, nil));
            assert(!ummka_allows_app_audio((id)settings, INFocusStatusAuthorizationStatusDenied, @NO));
            settings.soundSetting = UNNotificationSettingDisabled;
            assert(!ummka_allows_app_audio((id)settings, authorized, @NO));
            settings.soundSetting = UNNotificationSettingEnabled;
            settings.scheduledDeliverySetting = UNNotificationSettingEnabled;
            assert(!ummka_allows_app_audio((id)settings, authorized, @NO));
            settings.scheduledDeliverySetting = UNNotificationSettingDisabled;
            settings.authorizationStatus = UNAuthorizationStatusDenied;
            assert(!ummka_allows_app_audio((id)settings, authorized, @NO));
        }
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
