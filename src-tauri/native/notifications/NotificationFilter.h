#import <Foundation/Foundation.h>

static inline BOOL ummka_matches_card(NSDictionary *owner, NSDictionary *filter) {
    if (![owner[@"server"] isEqual:filter[@"server"]] || ![owner[@"user"] isEqual:filter[@"user"]]) return NO;
    for (NSString *key in filter) {
        if ([key isEqualToString:@"deliveredThrough"]) {
            NSDictionary *delivery = owner[@"delivery"], *limit = filter[key];
            if ([delivery[@"run"] isEqual:limit[@"run"]] &&
                [delivery[@"sequence"] compare:limit[@"sequence"]] == NSOrderedDescending) return NO;
            continue;
        }
        BOOL visit = [key isEqualToString:@"visitedThrough"];
        if (visit || [key isEqualToString:@"views"] || [key isEqualToString:@"through"]) {
            NSNumber *cutoff = [key isEqualToString:@"views"] ? filter[key][owner[@"channel"]] : filter[key];
            if (!cutoff || ![owner[@"at"] isKindOfClass:NSNumber.class] || [owner[@"at"] compare:cutoff] == NSOrderedDescending) return NO;
            if (!visit && [owner[@"readThreshold"] compare:cutoff] == NSOrderedDescending) return NO;
        } else if ([key isEqualToString:@"thread"]) {
            if (![(owner[@"root"] ?: @"") isEqual:filter[key]]) return NO;
        } else if ([key isEqualToString:@"threadsOnly"]) {
            if (![owner[@"root"] length]) return NO;
        } else if (![filter[key] isEqual:owner[key]]) return NO;
    }
    return YES;
}
