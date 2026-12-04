#import <AppKit/AppKit.h>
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
    if (@available(macOS 11.0, *)) {
        done(UNNotificationPresentationOptionBanner | UNNotificationPresentationOptionList |
             UNNotificationPresentationOptionSound);
    } else {
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
        done(UNNotificationPresentationOptionAlert | UNNotificationPresentationOptionSound);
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

void ummka_authorize_notifications(void *context, Reply reply) {
    [UNUserNotificationCenter.currentNotificationCenter requestAuthorizationWithOptions:
        UNAuthorizationOptionAlert | UNAuthorizationOptionBadge | UNAuthorizationOptionSound
        completionHandler:^(BOOL granted, NSError *error) { reply(context, granted && !error); }];
}

void ummka_post_notification(const char *json, void *context, Reply reply) {
    NSDictionary *data = [NSJSONSerialization JSONObjectWithData:[@(json) dataUsingEncoding:NSUTF8StringEncoding]
                                                          options:0 error:NULL];
    UNMutableNotificationContent *content = [UNMutableNotificationContent new];
    content.title = data[@"title"];
    content.body = data[@"body"];
    content.threadIdentifier = data[@"group"];
    content.userInfo = @{@"server":data[@"server"], @"user":data[@"user"], @"href":data[@"href"],
                         @"channel":data[@"channel"], @"post":data[@"post"], @"at":data[@"at"], @"thread":data[@"thread"], @"team":data[@"team"]};
    NSString *sound = data[@"sound"];
    if (sound.length) content.sound = [UNNotificationSound soundNamed:[sound stringByAppendingPathExtension:@"caf"]];
    UNNotificationRequest *request = [UNNotificationRequest requestWithIdentifier:data[@"id"] content:content trigger:nil];
    [UNUserNotificationCenter.currentNotificationCenter addNotificationRequest:request
        withCompletionHandler:^(NSError *error) {reply(context, !error);}];
}

void ummka_delivered_posts(const char *server, const char *user, void *context,
                             void (*reply)(void *, const char *)) {
    NSString *installation = @(server), *recipient = @(user);
    [UNUserNotificationCenter.currentNotificationCenter getDeliveredNotificationsWithCompletionHandler:^(NSArray<UNNotification *> *items) {
        NSMutableArray *posts = [NSMutableArray new];
        for (UNNotification *item in items) {
            NSDictionary *owner = item.request.content.userInfo;
            if ([owner[@"server"] isEqual:installation] && [owner[@"user"] isEqual:recipient] &&
                [owner[@"post"] length] && [owner[@"team"] length] && [owner[@"channel"] length]) {
                [posts addObject:@{@"teamId":owner[@"team"], @"channelId":owner[@"channel"],
                                   @"postId":owner[@"post"], @"rootId":owner[@"thread"] ?: @""}];
            }
        }
        NSData *bytes = [NSJSONSerialization dataWithJSONObject:posts options:0 error:NULL];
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
            NSDictionary *views=filter[@"views"];
            if (views) {
                if (![owner[@"server"] isEqual:filter[@"server"]]) continue;
                NSNumber *through=views[owner[@"channel"]];
                if (![owner[@"user"] isEqual:filter[@"user"]] || !through ||
                    (![owner[@"thread"] length] && [owner[@"at"] compare:through] != NSOrderedDescending))
                    [remove addObject:item.request.identifier];
                continue;
            }
            BOOL matches = YES;
            for (NSString *key in filter) {
                if ([key isEqualToString:@"through"]) {
                    matches = [owner[@"at"] isKindOfClass:NSNumber.class] &&
                        [owner[@"at"] compare:filter[key]] != NSOrderedDescending;
                } else if ([key isEqualToString:@"threadsOnly"]) matches = [owner[@"thread"] length] > 0;
                else matches = [filter[key] isEqual:owner[key]];
                if (!matches) break;
            }
            if (matches) [remove addObject:item.request.identifier];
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
