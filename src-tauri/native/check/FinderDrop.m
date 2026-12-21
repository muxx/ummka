#import <AppKit/AppKit.h>
#import <Carbon/Carbon.h>

// Wry reads these two NSDraggingInfo properties from the drag destination callbacks.
@interface UmmkaFixtureDrag : NSObject
@property(nonatomic, strong) NSPasteboard *draggingPasteboard;
@property(nonatomic) NSPoint draggingLocation;
@end
@implementation UmmkaFixtureDrag
@end

void ummka_fixture_drop(NSView *view, NSURL *url, double x, double y) {
    NSPasteboard *board = [NSPasteboard pasteboardWithUniqueName];
    @try {
        if (![board writeObjects:@[url]]) return;
        UmmkaFixtureDrag *drag = [UmmkaFixtureDrag new];
        drag.draggingPasteboard = board;
        NSPoint local = NSMakePoint(x, view.isFlipped ? y : NSHeight(view.bounds) - y);
        drag.draggingLocation = [view convertPoint:local toView:nil];
        id<NSDraggingDestination> target = (id<NSDraggingDestination>)view;
        id<NSDraggingInfo> sender = (id<NSDraggingInfo>)drag;
        if ([target draggingEntered:sender] != NSDragOperationNone) {
            [target draggingUpdated:sender];
            [target performDragOperation:sender];
        }
    } @finally {
        [board releaseGlobally];
    }
}

// Translate physical Period with Apple's Dvorak layout for this event only.
// Do not change the login session's input source.
static void pressPlainPaste(NSView *view) {
    NSDictionary *filter = @{(__bridge NSString *)kTISPropertyInputSourceID: @"com.apple.keylayout.Dvorak"};
    NSArray *sources = CFBridgingRelease(TISCreateInputSourceList((__bridge CFDictionaryRef)filter, true));
    if (!sources.count) return;
    CFDataRef data = TISGetInputSourceProperty((__bridge TISInputSourceRef)sources.firstObject, kTISPropertyUnicodeKeyLayoutData);
    if (!data) return;
    const UCKeyboardLayout *layout = (const UCKeyboardLayout *)CFDataGetBytePtr(data);
    NSString *(^translate)(UInt32) = ^NSString *(UInt32 flags) {
        UInt32 state = 0;
        UniChar chars[8];
        UniCharCount count = 0;
        if (UCKeyTranslate(layout, kVK_ANSI_Period, kUCKeyActionDown, flags >> 8, LMGetKbdType(),
                           kUCKeyTranslateNoDeadKeysMask, &state, 8, &count, chars) != noErr) return nil;
        return [NSString stringWithCharacters:chars length:count];
    };
    NSString *key = translate(cmdKey | optionKey | shiftKey);
    NSString *base = translate(shiftKey);
    if (!key || ![base isEqualToString:@"V"]) return;
    NSEvent *(^event)(NSEventType) = ^NSEvent *(NSEventType type) {
        return [NSEvent keyEventWithType:type location:NSZeroPoint
            modifierFlags:NSEventModifierFlagCommand | NSEventModifierFlagOption | NSEventModifierFlagShift
            timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:view.window.windowNumber
            context:nil characters:key charactersIgnoringModifiers:base isARepeat:NO keyCode:kVK_ANSI_Period];
    };
    [view keyDown:event(NSEventTypeKeyDown)];
    dispatch_async(dispatch_get_main_queue(), ^{ [view keyUp:event(NSEventTypeKeyUp)]; });
}

// This entry point exists only in the isolated webview-check bundle.
void ummka_fixture_paste(NSView *view, bool mixed, bool plainURL, const unsigned char *icon, size_t iconLength) {
    NSPasteboard *board = [NSPasteboard generalPasteboard];
    if (plainURL) {
        [board clearContents];
        [board setString:@"https://example.com" forType:NSPasteboardTypeString];
        pressPlainPaste(view);
        return;
    }
    // Mixed paste uses blue/yellow. Only the red/green image is allowed to reach the upload fixture.
    NSString *encoded = mixed ? @"iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGNgYPj//z8DAAj+Av5VTYf5AAAAAElFTkSuQmCC" : @"iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGP4z8DA8J8BAAf/Af8Bf4mnAAAAAElFTkSuQmCC";
    NSData *png = iconLength ? [NSData dataWithBytes:icon length:iconLength] : [[NSData alloc] initWithBase64EncodedString:encoded options:0];
    NSPasteboardItem *item = [NSPasteboardItem new];
    [item setData:png forType:NSPasteboardTypePNG];
    if (mixed) [item setString:@"clipboard mixed text" forType:NSPasteboardTypeString];
    [board clearContents];
    [board writeObjects:@[item]];
    [NSApp sendAction:@selector(paste:) to:view from:nil];
}
