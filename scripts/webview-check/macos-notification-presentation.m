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

extern NSString *ummka_install_notification_sound(NSURL *, NSURL *, NSError **);

static void check_sound_library(void) {
    NSFileManager *files = NSFileManager.defaultManager;
    NSURL *root = [files.temporaryDirectory URLByAppendingPathComponent:NSUUID.UUID.UUIDString isDirectory:YES];
    assert([files createDirectoryAtURL:root withIntermediateDirectories:NO attributes:nil error:NULL]);
    NSURL *source = [root URLByAppendingPathComponent:@"crackle.caf"];
    NSURL *library = [root URLByAppendingPathComponent:@"Library"];
    NSError *error = nil;
    assert(ummka_install_notification_sound(source, library, &error) == nil && error);
    NSData *sample = [@"fixture" dataUsingEncoding:NSUTF8StringEncoding];
    assert([sample writeToURL:source atomically:YES]);
    NSString *name = ummka_install_notification_sound(source, library, NULL);
    assert([name isEqualToString:@"muxx.ummka.crackle.caf"]);
    NSURL *installed = [[library URLByAppendingPathComponent:@"Sounds"] URLByAppendingPathComponent:name];
    assert([[NSData dataWithContentsOfURL:installed] isEqualToData:sample]);
    assert([ummka_install_notification_sound(source, library, NULL) isEqualToString:name]);
    NSData *update = [@"replacement" dataUsingEncoding:NSUTF8StringEncoding];
    assert([update writeToURL:source atomically:YES]);
    assert([ummka_install_notification_sound(source, library, NULL) isEqualToString:name]);
    assert([[NSData dataWithContentsOfURL:installed] isEqualToData:update]);
    assert([files removeItemAtURL:root error:NULL]);
}

int main(void) {
    @autoreleasepool {
        check_sound_library();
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
