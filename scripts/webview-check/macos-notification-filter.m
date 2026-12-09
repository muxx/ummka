#import "../../src-tauri/native/notifications/NotificationFilter.h"
#include <assert.h>

int main(void) {
    @autoreleasepool {
        NSDictionary *oldRead = @{@"server":@"south", @"user":@"old", @"views":@{@"c":@150}};
        NSDictionary *oldCard = @{@"server":@"south", @"user":@"old", @"channel":@"c", @"at":@100, @"thread":@""};
        NSDictionary *newCard = @{@"server":@"south", @"user":@"new", @"channel":@"c", @"at":@90, @"thread":@""};
        assert(ummka_matches_card(oldCard, oldRead));
        assert(!ummka_matches_card(newCard, oldRead));
        NSMutableDictionary *reminder = oldCard.mutableCopy;
        reminder[@"readThreshold"] = @151;
        assert(!ummka_matches_card(reminder, oldRead));
        NSDictionary *visit = @{@"server":@"south", @"user":@"old", @"channel":@"c", @"visitedThrough":@150};
        assert(ummka_matches_card(reminder, visit));
        assert(ummka_matches_card(oldCard, visit));
        NSMutableDictionary *retry = visit.mutableCopy;
        retry[@"deliveredThrough"] = @{@"run":@"current", @"sequence":@3};
        assert(ummka_matches_card(oldCard, retry)); // Existing installs have unmarked cards.
        reminder[@"delivery"] = @{@"run":@"current", @"sequence":@3};
        assert(ummka_matches_card(reminder, retry));
        reminder[@"delivery"] = @{@"run":@"current", @"sequence":@4};
        assert(!ummka_matches_card(reminder, retry));
        reminder[@"delivery"] = @{@"run":@"previous", @"sequence":@19};
        assert(ummka_matches_card(reminder, retry));
        reminder[@"at"] = @160;
        assert(!ummka_matches_card(reminder, visit));
        NSMutableDictionary *joined = oldCard.mutableCopy;
        joined[@"channel"] = @"joined-after-snapshot";
        assert(!ummka_matches_card(joined, oldRead));

        NSDictionary *deleted = @{@"server":@"south", @"user":@"old", @"channel":@"c", @"root":@"r"};
        NSMutableDictionary *reply = oldCard.mutableCopy;
        reply[@"root"] = @"r";
        assert(ummka_matches_card(reply, deleted));
        reply[@"thread"] = @"r";
        assert(ummka_matches_card(reply, deleted));
        assert(!ummka_matches_card(oldCard, deleted));
        NSMutableDictionary *threadedRead = oldRead.mutableCopy;
        threadedRead[@"thread"] = @"";
        assert(!ummka_matches_card(reply, threadedRead));
        assert(ummka_matches_card(reply, oldRead));
        reply[@"at"] = @151;
        assert(!ummka_matches_card(reply, oldRead));
    }
}
