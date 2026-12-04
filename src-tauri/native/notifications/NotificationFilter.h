#import <Foundation/Foundation.h>

static inline BOOL ummka_matches_card(NSDictionary *owner, NSDictionary *filter) {
    if (![owner[@"server"] isEqual:filter[@"server"]] || ![owner[@"user"] isEqual:filter[@"user"]]) return NO;
    NSDictionary *views = filter[@"views"];
    if (views) {
        NSNumber *through = views[owner[@"channel"]];
        return !through || (![owner[@"thread"] length] && [owner[@"at"] compare:through] != NSOrderedDescending);
    }
    for (NSString *key in filter) {
        if ([key isEqualToString:@"through"]) {
            if (![owner[@"at"] isKindOfClass:NSNumber.class] || [owner[@"at"] compare:filter[key]] == NSOrderedDescending) return NO;
        } else if ([key isEqualToString:@"threadsOnly"]) {
            if (![owner[@"thread"] length]) return NO;
        } else if (![filter[key] isEqual:owner[key]]) return NO;
    }
    return YES;
}
