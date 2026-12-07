#import <AppKit/AppKit.h>
#import <Intents/Intents.h>
#import <Security/SecTask.h>
#import "NotificationFilter.h"
#import <UserNotifications/UserNotifications.h>

typedef void (*Reply)(void *, bool);
typedef void (*OpenPost)(const char *, const char *, const char *);

@interface UmmkaNotificationDelegate : NSObject <UNUserNotificationCenterDelegate>
@property(nonatomic) OpenPost openPost;
@end

@implementation UmmkaNotificationDelegate
- (void)userNotificationCenter:(UNUserNotificationCenter *)center
       willPresentNotification:(UNNotification *)notification
         withCompletionHandler:(void (^)(UNNotificationPresentationOptions))done {
    UNNotificationPresentationOptions sound = notification.request.content.sound ? UNNotificationPresentationOptionSound : 0;
    if (@available(macOS 11.0, *)) {
        done(UNNotificationPresentationOptionBanner | UNNotificationPresentationOptionList | sound);
    } else {
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
        done(UNNotificationPresentationOptionAlert | sound);
#pragma clang diagnostic pop
    }
}
- (void)userNotificationCenter:(UNUserNotificationCenter *)center
 didReceiveNotificationResponse:(UNNotificationResponse *)response
         withCompletionHandler:(void (^)(void))done {
    if ([response.actionIdentifier isEqual:UNNotificationDefaultActionIdentifier]) {
        NSDictionary *data = response.notification.request.content.userInfo;
        if ([data[@"server"] isKindOfClass:NSString.class] &&
            [data[@"user"] isKindOfClass:NSString.class] &&
            [data[@"href"] isKindOfClass:NSString.class]) {
            self.openPost([data[@"server"] UTF8String], [data[@"user"] UTF8String], [data[@"href"] UTF8String]);
        }
    }
    done();
}
@end

void ummka_install_notifications(OpenPost openPost) {
    static UmmkaNotificationDelegate *delegate;
    delegate = [UmmkaNotificationDelegate new];
    delegate.openPost = openPost;
    UNUserNotificationCenter.currentNotificationCenter.delegate = delegate;
}

static BOOL hasFocusEntitlement(void) {
    static BOOL entitled;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        SecTaskRef task = SecTaskCreateFromSelf(NULL);
        if (!task) return;
        id value = CFBridgingRelease(SecTaskCopyValueForEntitlement(task, CFSTR("com.apple.developer.usernotifications.communication"), NULL));
        entitled = [@YES isEqual:value];
        CFRelease(task);
    });
    return entitled;
}

// A silent banner may be paired with app audio only when both OS permissions are explicit.
BOOL ummka_allows_app_audio(UNNotificationSettings *settings, INFocusStatusAuthorizationStatus access, NSNumber *focused) API_AVAILABLE(macos(12.0));
BOOL ummka_allows_app_audio(UNNotificationSettings *settings, INFocusStatusAuthorizationStatus access, NSNumber *focused) {
    return settings.authorizationStatus == UNAuthorizationStatusAuthorized &&
           settings.soundSetting == UNNotificationSettingEnabled &&
           settings.scheduledDeliverySetting != UNNotificationSettingEnabled &&
           access == INFocusStatusAuthorizationStatusAuthorized && [@NO isEqual:focused];
}

void ummka_can_play_notification_audio(void *context, Reply reply) {
    if (@available(macOS 12.0, *)) {
        if (hasFocusEntitlement()) {
            [UNUserNotificationCenter.currentNotificationCenter getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings *settings) {
                INFocusStatusCenter *focus = INFocusStatusCenter.defaultCenter;
                INFocusStatusAuthorizationStatus access = focus.authorizationStatus;
                NSNumber *focused = access == INFocusStatusAuthorizationStatusAuthorized ? focus.focusStatus.isFocused : nil;
                reply(context, ummka_allows_app_audio(settings, access, focused));
            }];
            return;
        }
    }
    reply(context, false);
}

void ummka_authorize_notifications(void *context, Reply reply) {
    [UNUserNotificationCenter.currentNotificationCenter requestAuthorizationWithOptions:
        UNAuthorizationOptionAlert | UNAuthorizationOptionBadge | UNAuthorizationOptionSound
        completionHandler:^(BOOL granted, NSError *error) {
            if (granted && !error && hasFocusEntitlement()) {
                dispatch_async(dispatch_get_main_queue(), ^{
                    if (@available(macOS 12.0, *)) {
                        INFocusStatusCenter *focus = INFocusStatusCenter.defaultCenter;
                        if (focus.authorizationStatus == INFocusStatusAuthorizationStatusNotDetermined)
                            [focus requestAuthorizationWithCompletionHandler:nil];
                    }
                });
            }
            reply(context, granted && !error);
        }];
}

// Notification Center resolves a custom sound by its flat name in Library/Sounds.
NSString *ummka_install_notification_sound(NSURL *source, NSURL *library, NSError **error) {
    if (!source || !library) return nil;
    NSFileManager *files = NSFileManager.defaultManager;
    NSURL *sounds = [library URLByAppendingPathComponent:@"Sounds" isDirectory:YES];
    NSString *name = [@"muxx.ummka." stringByAppendingString:source.lastPathComponent];
    NSURL *destination = [sounds URLByAppendingPathComponent:name];
    if ([files contentsEqualAtPath:source.path andPath:destination.path]) return name;
    NSData *data = [NSData dataWithContentsOfURL:source options:0 error:error];
    if (!data || ![files createDirectoryAtURL:sounds withIntermediateDirectories:YES attributes:nil error:error] ||
        ![data writeToURL:destination options:NSDataWritingAtomic error:error]) return nil;
    return name;
}

void ummka_post_notification(const char *json, void *context, Reply reply) {
    NSDictionary *data = [NSJSONSerialization JSONObjectWithData:[@(json) dataUsingEncoding:NSUTF8StringEncoding]
                                                          options:0 error:NULL];
    UNMutableNotificationContent *content = [UNMutableNotificationContent new];
    content.title = data[@"title"];
    content.body = data[@"body"];
    content.threadIdentifier = data[@"group"];
    content.userInfo = @{@"server":data[@"server"], @"user":data[@"user"], @"href":data[@"href"],
                         @"channel":data[@"channel"], @"post":data[@"post"], @"root":data[@"root"] ?: @"", @"at":data[@"at"], @"readThreshold":data[@"readThreshold"], @"team":data[@"team"]};
    NSString *sound = data[@"sound"];
    if (sound.length) {
        NSURL *source = [NSBundle.mainBundle URLForResource:sound withExtension:@"caf"];
        NSURL *library = [NSFileManager.defaultManager URLsForDirectory:NSLibraryDirectory inDomains:NSUserDomainMask].firstObject;
        NSError *error = nil;
        NSString *name = ummka_install_notification_sound(source, library, &error);
        if (name) content.sound = [UNNotificationSound soundNamed:name];
        else NSLog(@"Could not install notification sound %@ (%@)", sound, error.localizedDescription);
    }
    UNNotificationRequest *request = [UNNotificationRequest requestWithIdentifier:data[@"id"] content:content trigger:nil];
    [UNUserNotificationCenter.currentNotificationCenter addNotificationRequest:request
        withCompletionHandler:^(NSError *error) {reply(context, !error);}];
}

void ummka_delivered_posts(const char *server, const char *user, void *context,
                             void (*reply)(void *, const char *)) {
    NSString *installation = server ? @(server) : nil, *recipient = user ? @(user) : nil;
    [UNUserNotificationCenter.currentNotificationCenter getDeliveredNotificationsWithCompletionHandler:^(NSArray<UNNotification *> *items) {
        NSMutableArray *posts = [NSMutableArray new];
        NSMutableSet *recipients = [NSMutableSet new];
        for (UNNotification *item in items) {
            NSDictionary *owner = item.request.content.userInfo;
            if (!installation) {
                if ([owner[@"server"] length] && [owner[@"user"] length])
                    [recipients addObject:@{@"server":owner[@"server"], @"user":owner[@"user"]}];
                continue;
            }
            if ([owner[@"server"] isEqual:installation] && [owner[@"user"] isEqual:recipient] &&
                [owner[@"post"] length] && [owner[@"team"] length] && [owner[@"channel"] length]) {
                [posts addObject:@{@"teamId":owner[@"team"], @"channelId":owner[@"channel"],
                                   @"postId":owner[@"post"], @"rootId":owner[@"root"] ?: @""}];
            }
        }
        NSData *bytes = [NSJSONSerialization dataWithJSONObject:(installation ? posts : recipients.allObjects) options:0 error:NULL];
        NSString *json = [[NSString alloc] initWithData:bytes encoding:NSUTF8StringEncoding];
        reply(context, json.UTF8String);
    }];
}

void ummka_clear_notifications(const char *json, void *context, Reply reply) {
    NSDictionary *filter = [NSJSONSerialization JSONObjectWithData:[@(json) dataUsingEncoding:NSUTF8StringEncoding]
                                                             options:0 error:NULL];
    UNUserNotificationCenter *center = UNUserNotificationCenter.currentNotificationCenter;
    [center getDeliveredNotificationsWithCompletionHandler:^(NSArray<UNNotification *> *items) {
        NSMutableArray<NSString *> *remove = [NSMutableArray new];
        for (UNNotification *item in items) {
            NSDictionary *owner = item.request.content.userInfo;
            if (ummka_matches_card(owner, filter))
                [remove addObject:item.request.identifier];
        }
        if (remove.count) [center removeDeliveredNotificationsWithIdentifiers:remove];
        reply(context, true);
    }];
}

void ummka_mac_badges_enabled(void *context, Reply reply) {
    [UNUserNotificationCenter.currentNotificationCenter getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings *settings){
        reply(context, settings.badgeSetting == UNNotificationSettingEnabled);
    }];
}
