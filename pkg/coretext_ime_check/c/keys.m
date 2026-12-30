#import "keys.h"

#import <AppKit/AppKit.h>
#import <Carbon/Carbon.h>

static NSWindow *newest(void) {
    NSWindow *found = nil;
    for (NSWindow *window in NSApp.windows) {
        if ([window.contentView conformsToProtocol:@protocol(NSTextInputClient)] || window.contentView.subviews.count > 0) {
            if (!found || window.windowNumber > found.windowNumber) found = window;
        }
    }
    return found;
}

static NSView *client_in(NSView *view) {
    if ([view conformsToProtocol:@protocol(NSTextInputClient)]) return view;
    for (NSView *each in view.subviews) {
        if ([each conformsToProtocol:@protocol(NSTextInputClient)]) return each;
    }
    return nil;
}

static NSView<NSTextInputClient> *client(void) { return (NSView<NSTextInputClient> *)client_in(newest().contentView); }

static NSString *string(const uint8_t *text, size_t len) {
    return [[NSString alloc] initWithBytes:text length:len encoding:NSUTF8StringEncoding];
}

static NSRange range(int32_t from, int32_t length) {
    return from < 0 ? NSMakeRange(NSNotFound, 0) : NSMakeRange((NSUInteger)from, (NSUInteger)length);
}

int32_t breact_coretext_ime_check_is_us(void) {
    TISInputSourceRef source = TISCopyCurrentKeyboardInputSource();
    NSString *name = (__bridge NSString *)TISGetInputSourceProperty(source, kTISPropertyInputSourceID);
    BOOL is_us = [@[@"com.apple.keylayout.US", @"com.apple.keylayout.ABC", @"com.apple.keylayout.USExtended"] containsObject:name];
    CFRelease(source);
    return is_us;
}

int32_t breact_coretext_ime_check_press(uint32_t key_code, int32_t is_option) {
    NSWindow *window = newest();
    NSView *view = client();
    if (!view) return 0;
    // The system does this for the window with the focus. Ours is hidden and never takes the focus of the user.
    [window makeFirstResponder:view];
    [view.inputContext activate];
    // An event made by NSEvent has the characters it was given, so the layout and its dead keys play no part. This
    // one has only a key, like a real one. It is not sent to the system.
    CGEventRef key = CGEventCreateKeyboardEvent(NULL, (CGKeyCode)key_code, true);
    if (!key) return 0;
    CGEventSetFlags(key, is_option ? kCGEventFlagMaskAlternate : 0);
    // The number of the window. The field has no public name, so check that it worked.
    CGEventSetIntegerValueField(key, (CGEventField)51, window.windowNumber);
    NSEvent *event = [NSEvent eventWithCGEvent:key];
    CFRelease(key);
    if (event.window != window) return 0;
    [NSApp postEvent:event atStart:NO];
    return 1;
}

int32_t breact_coretext_ime_check_mark(const uint8_t *text, size_t len, int32_t from, int32_t length) {
    [client() setMarkedText:string(text, len) selectedRange:range(from, length) replacementRange:range(-1, 0)];
    return client() != nil;
}

int32_t breact_coretext_ime_check_commit(const uint8_t *text, size_t len, int32_t replaced_from, int32_t replaced_length) {
    [client() insertText:string(text, len) replacementRange:range(replaced_from, replaced_length)];
    return client() != nil;
}

int32_t breact_coretext_ime_check_unmark(void) {
    [client() unmarkText];
    return client() != nil;
}

int32_t breact_coretext_ime_check_ask(int32_t *out, size_t len) {
    NSView<NSTextInputClient> *view = client();
    if (!view || len < 8) return 0;
    NSRange selected = view.selectedRange, marked = view.markedRange;
    NSRect rect = [view convertRect:[view.window convertRectFromScreen:[view firstRectForCharacterRange:selected actualRange:0]] fromView:nil];
    out[0] = selected.location == NSNotFound ? -1 : (int32_t)selected.location;
    out[1] = (int32_t)selected.length;
    out[2] = marked.location == NSNotFound ? -1 : (int32_t)marked.location;
    out[3] = (int32_t)marked.length;
    out[4] = (int32_t)lround(rect.origin.x * 1000);
    out[5] = (int32_t)lround(rect.origin.y * 1000);
    out[6] = (int32_t)lround(rect.size.width * 1000);
    out[7] = (int32_t)lround(rect.size.height * 1000);
    return 1;
}
