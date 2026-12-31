// The part of a window that takes the input: a view without pixels over Blood's, and the first responder.
//
// Blood's own events have no click counts, and leave out what the key bindings of the system and what an input
// method make of a key. Blood hands all events of the mouse and the keyboard on to a view that lies over its own.
//
// Events wait in a queue until `breact_host_view_next` takes them. A key goes to the text system only when the
// event after it is asked for. By then the app side has said whether a text field has the focus.
#import <Carbon/Carbon.h>
#import <Cocoa/Cocoa.h>
#import <Metal/Metal.h>
#import <QuartzCore/QuartzCore.h>
#include <malloc/malloc.h>
#include <objc/runtime.h>
#include <stdint.h>

void *blood_mac_nswindow(uint64_t host);

// As in view.blood.
enum { MOVE = 1, DOWN, UP, LEAVE, CANCEL, WHEEL, KEY_DOWN, KEY_UP, INSERT, PREEDIT, END_PREEDIT, PASTE, EDIT, FOCUS, CLIPBOARD_CHANGED };
enum { EDIT_MOVE, EDIT_EXTEND, EDIT_DELETE, EDIT_SELECT_ALL, EDIT_NEW_LINE, EDIT_COPY, EDIT_CUT, EDIT_UNDO, EDIT_REDO };

// As in breact.wire.
enum { MOD_SHIFT = 1, MOD_CTRL = 2, MOD_ALT = 4, MOD_META = 8, MOD_BUTTON_LEFT = 0x10 };
enum { BUTTON_LEFT = 1, BUTTON_RIGHT, BUTTON_AUX2 = 5 };
// The left, the right and the middle one.
enum { BUTTONS_WITH_MOD = 7 };
enum { PHASE_NONE, PHASE_BEGAN, PHASE_CHANGED, PHASE_ENDED, PHASE_MOMENTUM };

// Motions, in the order of `breact.text.Motion`.
enum { LEFT, RIGHT, BACK, FORWARD, UPWARD, DOWNWARD, WORD_LEFT, WORD_RIGHT, WORD_BACK, WORD_FORWARD, LINE_LEFT, LINE_RIGHT,
       LINE_START, LINE_END, PARAGRAPH_START, PARAGRAPH_END, TEXT_START, TEXT_END, PARAGRAPH_BACK, PARAGRAPH_FORWARD };

static const struct { const char *selector; int edit, motion; } COMMANDS[] = {
    { "moveLeft:", EDIT_MOVE, LEFT },
    { "moveRight:", EDIT_MOVE, RIGHT },
    { "moveBackward:", EDIT_MOVE, BACK },
    { "moveForward:", EDIT_MOVE, FORWARD },
    { "moveUp:", EDIT_MOVE, UPWARD },
    { "moveDown:", EDIT_MOVE, DOWNWARD },
    { "moveWordLeft:", EDIT_MOVE, WORD_LEFT },
    { "moveWordRight:", EDIT_MOVE, WORD_RIGHT },
    { "moveWordBackward:", EDIT_MOVE, WORD_BACK },
    { "moveWordForward:", EDIT_MOVE, WORD_FORWARD },
    { "moveToLeftEndOfLine:", EDIT_MOVE, LINE_LEFT },
    { "moveToRightEndOfLine:", EDIT_MOVE, LINE_RIGHT },
    { "moveToBeginningOfLine:", EDIT_MOVE, LINE_START },
    { "moveToEndOfLine:", EDIT_MOVE, LINE_END },
    { "moveToBeginningOfParagraph:", EDIT_MOVE, PARAGRAPH_START },
    { "moveToEndOfParagraph:", EDIT_MOVE, PARAGRAPH_END },
    { "moveToBeginningOfDocument:", EDIT_MOVE, TEXT_START },
    { "moveToEndOfDocument:", EDIT_MOVE, TEXT_END },
    { "moveLeftAndModifySelection:", EDIT_EXTEND, LEFT },
    { "moveRightAndModifySelection:", EDIT_EXTEND, RIGHT },
    { "moveBackwardAndModifySelection:", EDIT_EXTEND, BACK },
    { "moveForwardAndModifySelection:", EDIT_EXTEND, FORWARD },
    { "moveUpAndModifySelection:", EDIT_EXTEND, UPWARD },
    { "moveDownAndModifySelection:", EDIT_EXTEND, DOWNWARD },
    { "moveWordLeftAndModifySelection:", EDIT_EXTEND, WORD_LEFT },
    { "moveWordRightAndModifySelection:", EDIT_EXTEND, WORD_RIGHT },
    { "moveWordBackwardAndModifySelection:", EDIT_EXTEND, WORD_BACK },
    { "moveWordForwardAndModifySelection:", EDIT_EXTEND, WORD_FORWARD },
    { "moveToLeftEndOfLineAndModifySelection:", EDIT_EXTEND, LINE_LEFT },
    { "moveToRightEndOfLineAndModifySelection:", EDIT_EXTEND, LINE_RIGHT },
    { "moveToBeginningOfLineAndModifySelection:", EDIT_EXTEND, LINE_START },
    { "moveToEndOfLineAndModifySelection:", EDIT_EXTEND, LINE_END },
    { "moveToBeginningOfParagraphAndModifySelection:", EDIT_EXTEND, PARAGRAPH_START },
    { "moveToEndOfParagraphAndModifySelection:", EDIT_EXTEND, PARAGRAPH_END },
    { "moveParagraphBackwardAndModifySelection:", EDIT_EXTEND, PARAGRAPH_BACK },
    { "moveParagraphForwardAndModifySelection:", EDIT_EXTEND, PARAGRAPH_FORWARD },
    { "moveToBeginningOfDocumentAndModifySelection:", EDIT_EXTEND, TEXT_START },
    { "moveToEndOfDocumentAndModifySelection:", EDIT_EXTEND, TEXT_END },
    { "deleteBackward:", EDIT_DELETE, BACK },
    { "deleteBackwardByDecomposingPreviousCharacter:", EDIT_DELETE, BACK },
    { "deleteForward:", EDIT_DELETE, FORWARD },
    { "deleteWordBackward:", EDIT_DELETE, WORD_BACK },
    { "deleteWordForward:", EDIT_DELETE, WORD_FORWARD },
    { "deleteToBeginningOfLine:", EDIT_DELETE, LINE_START },
    { "deleteToEndOfLine:", EDIT_DELETE, LINE_END },
    { "deleteToBeginningOfParagraph:", EDIT_DELETE, PARAGRAPH_START },
    { "deleteToEndOfParagraph:", EDIT_DELETE, PARAGRAPH_END },
    { "insertNewline:", EDIT_NEW_LINE, 0 },
    { "insertLineBreak:", EDIT_NEW_LINE, 0 },
    { "insertNewlineIgnoringFieldEditor:", EDIT_NEW_LINE, 0 },
};

// The `code` of the DOM for each key code of the Mac.
static NSString *const CODES[128] = {
    @"KeyA", @"KeyS", @"KeyD", @"KeyF", @"KeyH", @"KeyG", @"KeyZ", @"KeyX", @"KeyC", @"KeyV", @"IntlBackslash", @"KeyB",
    @"KeyQ", @"KeyW", @"KeyE", @"KeyR", @"KeyY", @"KeyT", @"Digit1", @"Digit2", @"Digit3", @"Digit4", @"Digit6", @"Digit5",
    @"Equal", @"Digit9", @"Digit7", @"Minus", @"Digit8", @"Digit0", @"BracketRight", @"KeyO", @"KeyU", @"BracketLeft",
    @"KeyI", @"KeyP", @"Enter", @"KeyL", @"KeyJ", @"Quote", @"KeyK", @"Semicolon", @"Backslash", @"Comma", @"Slash",
    @"KeyN", @"KeyM", @"Period", @"Tab", @"Space", @"Backquote", @"Backspace",
    [53] = @"Escape", @"MetaRight", @"MetaLeft", @"ShiftLeft", @"CapsLock", @"AltLeft", @"ControlLeft", @"ShiftRight",
    @"AltRight", @"ControlRight", @"Fn", @"F17", @"NumpadDecimal",
    [67] = @"NumpadMultiply", [69] = @"NumpadAdd", [71] = @"NumLock", @"AudioVolumeUp", @"AudioVolumeDown", @"AudioVolumeMute",
    @"NumpadDivide", @"NumpadEnter", [78] = @"NumpadSubtract", @"F18", @"F19", @"NumpadEqual", @"Numpad0", @"Numpad1",
    @"Numpad2", @"Numpad3", @"Numpad4", @"Numpad5", @"Numpad6", @"Numpad7", @"F20", @"Numpad8", @"Numpad9", @"IntlYen",
    @"IntlRo", @"NumpadComma", @"F5", @"F6", @"F7", @"F3", @"F8", @"F9", @"Lang2", @"F11", @"Lang1", @"F13", @"F16", @"F14",
    [109] = @"F10", @"ContextMenu", @"F12", [113] = @"F15", @"Insert", @"Home", @"PageUp", @"Delete", @"F4", @"End", @"F2",
    @"PageDown", @"F1", @"ArrowLeft", @"ArrowRight", @"ArrowDown", @"ArrowUp",
};

static NSString *codeOf(NSEvent *event) {
    return event.keyCode < 128 && CODES[event.keyCode] ? CODES[event.keyCode] : @"";
}

// Whether the key only starts an accent in this layout. This neither reads nor changes what a dead key before it left.
static bool isDead(NSEvent *event) {
    if (event.modifierFlags & (NSEventModifierFlagCommand | NSEventModifierFlagControl)) return false;
    TISInputSourceRef source = TISCopyCurrentKeyboardLayoutInputSource();
    if (!source) return false;
    CFDataRef layout = TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData);
    UInt32 state = 0;
    UniChar text[4];
    UniCharCount length = 0;
    if (layout) {
        UInt32 modifiers = (event.modifierFlags & NSEventModifierFlagShift ? shiftKey : 0) |
                           (event.modifierFlags & NSEventModifierFlagOption ? optionKey : 0) |
                           (event.modifierFlags & NSEventModifierFlagCapsLock ? alphaLock : 0);
        UCKeyTranslate((const UCKeyboardLayout *)CFDataGetBytePtr(layout), event.keyCode, kUCKeyActionDown, modifiers >> 8,
                       LMGetKbdType(), 0, &state, 4, &length, text);
    }
    CFRelease(source);
    return state && !length;
}

// The `key` of the DOM.
static NSString *keyOf(NSEvent *event) {
    NSString *code = codeOf(event);
    switch (event.keyCode) {
        case 54: case 55: return @"Meta";
        case 56: case 60: return @"Shift";
        case 58: case 61: return @"Alt";
        case 59: case 62: return @"Control";
        case 71: return @"Clear";
        case 76: return @"Enter";
        case 114: return @"Help";
        // Keys that have the name of their place, as they give no character.
        case 36: case 48: case 51: case 53: case 57: case 63: case 64: case 72: case 73: case 74: case 79: case 80: case 90:
            return code;
        default: if (event.keyCode >= 96 && event.keyCode < 128 && code.length) return code;
    }
    if (isDead(event)) return @"Dead";
    // Control would turn letters into control characters. `event.characters` would fix the text of the key now, while a
    // dead key before it may still wait for the text system.
    // With Command, browsers leave out Shift.
    NSEventModifierFlags used = NSEventModifierFlagShift | NSEventModifierFlagOption | NSEventModifierFlagCapsLock;
    if (event.modifierFlags & NSEventModifierFlagCommand) used = NSEventModifierFlagOption;
    NSString *text = [event charactersByApplyingModifiers:event.modifierFlags & used];
    return text.length ? text : @"Unidentified";
}

// Thousandths of a px.
static int32_t thousandths(double px) { return (int32_t)lround(fmin(fmax(px, -2e6), 2e6) * 1000); }

// The modifiers, with the bit that both sides share and the one of this side, from IOLLEvent.h.
static const struct { NSString *key, *code; NSEventModifierFlags both, side; } MODIFIERS[] = {
    { @"Shift", @"ShiftLeft", NSEventModifierFlagShift, 0x02 },
    { @"Shift", @"ShiftRight", NSEventModifierFlagShift, 0x04 },
    { @"Control", @"ControlLeft", NSEventModifierFlagControl, 0x01 },
    { @"Control", @"ControlRight", NSEventModifierFlagControl, 0x2000 },
    { @"Alt", @"AltLeft", NSEventModifierFlagOption, 0x20 },
    { @"Alt", @"AltRight", NSEventModifierFlagOption, 0x40 },
    { @"Meta", @"MetaLeft", NSEventModifierFlagCommand, 0x08 },
    { @"Meta", @"MetaRight", NSEventModifierFlagCommand, 0x10 },
    { @"CapsLock", @"CapsLock", NSEventModifierFlagCapsLock, 0 },
};

static bool isModifierDown(size_t i, NSEventModifierFlags flags) {
    if (!(flags & MODIFIERS[i].both)) return false;
    if (flags & MODIFIERS[i].side || !MODIFIERS[i].side) return true;
    // Without a side, it is the left one, which comes first.
    return i % 2 == 0 && !(flags & MODIFIERS[i + 1].side);
}

@interface BreactEvent : NSObject {
@public
    int32_t kind, values[6];
    NSString *text, *code;
    // A key that has to go to the text system.
    NSEvent *key;
}
@end
@implementation BreactEvent
@end

@interface BreactView : NSView <NSTextInputClient, NSUserInterfaceValidations> {
@public
    NSMutableArray<BreactEvent *> *queue;
    BreactEvent *taken;
    // Where the next event goes while a key is with the text system, or -1 for the end.
    NSInteger insertAt;
    NSEvent *lastKey;
    // The buttons that are down, a bit for each.
    int buttons;
    NSEventModifierFlags flags;
    bool isInside;
    CADisplayLink *link;
    NSCursor *cursor;
    NSPasteboard *pasteboard;
    // The count of the clipboard at the last copy, cut or paste, or after we wrote there. Another one tells that somebody
    // else did.
    NSInteger clipboardCount;
    // Only in tests.
    bool hasOwnPasteboard, hasNoLink;
    // The text field with the focus: whether there is one, its selection, and its caret in the window.
    bool takesText;
    NSRange selected, marked;
    // Nobody can see the window: it is minimized or under others, or the screen is locked.
    bool isCovered;
    // The frames of the display that the link gave.
    uint32_t ticks;
    NSRect caret;
}
@end

// How many there are, for tests. The end of an object is counted in its `dealloc`, so one that anything keeps stays.
static _Atomic uint32_t liveViews, liveWindows;

// Goes away with the window that it is tied to, which is of a class of Blood.
@interface BreactWindowMark : NSObject
@end
@implementation BreactWindowMark
- (instancetype)init {
    self = [super init];
    liveWindows++;
    return self;
}
- (void)dealloc { liveWindows--; }
@end

@implementation BreactView

- (void)dealloc {
    if (hasOwnPasteboard) [pasteboard releaseGlobally];
    liveViews--;
}

- (instancetype)initWithFrame:(NSRect)frame {
    self = [super initWithFrame:frame];
    liveViews++;
    queue = [NSMutableArray new];
    insertAt = -1;
    cursor = NSCursor.arrowCursor;
    pasteboard = NSPasteboard.generalPasteboard;
    clipboardCount = pasteboard.changeCount;
    marked = NSMakeRange(NSNotFound, 0);
    self.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    [self addTrackingArea:[[NSTrackingArea alloc]
        initWithRect:NSZeroRect
             options:NSTrackingMouseEnteredAndExited | NSTrackingMouseMoved | NSTrackingActiveInKeyWindow | NSTrackingInVisibleRect
               owner:self
            userInfo:nil]];
    return self;
}

- (BOOL)isFlipped { return YES; }
- (BOOL)acceptsFirstResponder { return YES; }

- (BreactEvent *)push:(int)kind values:(const int32_t *)values count:(size_t)count {
    BreactEvent *event = [BreactEvent new];
    event->kind = kind;
    if (count) memcpy(event->values, values, count * sizeof(int32_t));
    if (insertAt < 0) [queue addObject:event];
    else [queue insertObject:event atIndex:(NSUInteger)insertAt++];
    // The mouse and the keys come as events, and those let Blood's poll return. Text also comes without one, for
    // example from the picker for emoji, and so do the menu and the focus.
    if (insertAt < 0 && kind >= INSERT) [self wake];
    return event;
}

// Lets Blood's poll return.
- (void)wake {
    [NSApp postEvent:[NSEvent otherEventWithType:NSEventTypeApplicationDefined location:NSZeroPoint modifierFlags:0 timestamp:0
                                    windowNumber:0 context:nil subtype:0 data1:0 data2:0] atStart:NO];
}
#define PUSH(kind_, ...) [self push:(kind_) values:(int32_t[]){ __VA_ARGS__ } count:sizeof((int32_t[]){ __VA_ARGS__ }) / sizeof(int32_t)]
#define PUSH_PLAIN(kind_) [self push:(kind_) values:NULL count:0]

- (int32_t)mods:(NSEventModifierFlags)now {
    return (now & NSEventModifierFlagShift ? MOD_SHIFT : 0) | (now & NSEventModifierFlagControl ? MOD_CTRL : 0) |
           (now & NSEventModifierFlagOption ? MOD_ALT : 0) | (now & NSEventModifierFlagCommand ? MOD_META : 0) | (buttons & BUTTONS_WITH_MOD) * MOD_BUTTON_LEFT;
}

// Mouse

- (void)move:(NSEvent *)event {
    NSPoint at = [self convertPoint:event.locationInWindow fromView:nil];
    isInside = NSPointInRect(at, self.bounds);
    if (!isInside && !buttons) return;
    int32_t values[] = { thousandths(at.x), thousandths(at.y), [self mods:event.modifierFlags] };
    BreactEvent *last = queue.lastObject;
    if (last && last->kind == MOVE && last->values[2] == values[2]) memcpy(last->values, values, sizeof values);
    else [self push:MOVE values:values count:3];
}

- (void)down:(NSEvent *)event button:(int)button {
    if (button < BUTTON_LEFT || button > BUTTON_AUX2) return;
    buttons |= 1 << (button - 1);
    NSPoint at = [self convertPoint:event.locationInWindow fromView:nil];
    isInside = true;
    PUSH(DOWN, thousandths(at.x), thousandths(at.y), button, (int32_t)MAX(event.clickCount, 1), [self mods:event.modifierFlags]);
}

- (void)up:(NSEvent *)event button:(int)button {
    if (button < BUTTON_LEFT || button > BUTTON_AUX2) return;
    buttons &= ~(1 << (button - 1));
    NSPoint at = [self convertPoint:event.locationInWindow fromView:nil];
    PUSH(UP, thousandths(at.x), thousandths(at.y), button, [self mods:event.modifierFlags]);
    isInside = NSPointInRect(at, self.bounds);
    if (!isInside && !buttons) PUSH_PLAIN(LEAVE);
}

- (void)mouseMoved:(NSEvent *)event {
    // No button is down, so the system kept a release for itself.
    if (buttons) {
        buttons = 0;
        PUSH_PLAIN(CANCEL);
    }
    [self move:event];
}
- (void)mouseEntered:(NSEvent *)event { [self move:event]; }
- (void)mouseExited:(NSEvent *)event { (void)event; [self leave]; }
- (void)leave {
    if (buttons || !isInside) return;
    isInside = false;
    PUSH_PLAIN(LEAVE);
}
- (void)mouseDragged:(NSEvent *)event { [self move:event]; }
- (void)rightMouseDragged:(NSEvent *)event { [self move:event]; }
- (void)otherMouseDragged:(NSEvent *)event { [self move:event]; }
- (void)mouseDown:(NSEvent *)event { [self down:event button:BUTTON_LEFT]; }
- (void)mouseUp:(NSEvent *)event { [self up:event button:BUTTON_LEFT]; }
- (void)rightMouseDown:(NSEvent *)event { [self down:event button:BUTTON_RIGHT]; }
- (void)rightMouseUp:(NSEvent *)event { [self up:event button:BUTTON_RIGHT]; }
- (void)otherMouseDown:(NSEvent *)event { [self down:event button:(int)event.buttonNumber + 1]; }
- (void)otherMouseUp:(NSEvent *)event { [self up:event button:(int)event.buttonNumber + 1]; }

- (void)scrollWheel:(NSEvent *)event {
    // A finger that only rests on the pad.
    if (event.phase == NSEventPhaseMayBegin || event.phase == NSEventPhaseCancelled) return;
    int phase = PHASE_NONE;
    if (event.momentumPhase) phase = event.momentumPhase & (NSEventPhaseEnded | NSEventPhaseCancelled) ? PHASE_ENDED : PHASE_MOMENTUM;
    else if (event.phase == NSEventPhaseBegan) phase = PHASE_BEGAN;
    else if (event.phase == NSEventPhaseEnded) phase = PHASE_ENDED;
    else if (event.phase) phase = PHASE_CHANGED;
    // A step of a wheel is 40 px, as in Chrome.
    double unit = event.hasPreciseScrollingDeltas ? 1 : 40;
    NSPoint at = [self convertPoint:event.locationInWindow fromView:nil];
    PUSH(WHEEL, thousandths(at.x), thousandths(at.y), thousandths(-event.scrollingDeltaX * unit),
         thousandths(-event.scrollingDeltaY * unit), phase, [self mods:event.modifierFlags]);
}

- (void)resetCursorRects { [self addCursorRect:self.bounds cursor:cursor]; }

// Keys

- (void)pushKey:(NSEvent *)event {
    lastKey = event;
    [self setFlags:event.modifierFlags];
    BreactEvent *key = PUSH(KEY_DOWN, [self mods:event.modifierFlags], event.isARepeat);
    key->text = keyOf(event);
    key->code = codeOf(event);
}

// Comes before `keyDown:` for shortcuts. The menu gets those next, and only what it doesn't take reaches `keyDown:`.
- (BOOL)performKeyEquivalent:(NSEvent *)event {
    if (event.type == NSEventTypeKeyDown && event != lastKey && self.window.firstResponder == self) [self pushKey:event];
    return NO;
}

- (void)keyDown:(NSEvent *)event {
    if (event != lastKey) [self pushKey:event];
    BreactEvent *last = queue.lastObject;
    if (last && last->kind == KEY_DOWN) last->key = event;
}

- (void)keyUp:(NSEvent *)event {
    [self setFlags:event.modifierFlags];
    BreactEvent *key = PUSH(KEY_UP, [self mods:event.modifierFlags]);
    key->text = keyOf(event);
    key->code = codeOf(event);
}

// Presses and releases the modifiers that differ from before.
- (void)setFlags:(NSEventModifierFlags)now {
    NSEventModifierFlags before = flags;
    flags = now;
    for (size_t i = 0; i < sizeof MODIFIERS / sizeof *MODIFIERS; i++) {
        bool isDown = isModifierDown(i, now);
        if (isDown == isModifierDown(i, before)) continue;
        BreactEvent *key = PUSH(isDown ? KEY_DOWN : KEY_UP, [self mods:now], 0);
        key->text = MODIFIERS[i].key;
        key->code = MODIFIERS[i].code;
    }
}

// Text

- (NSTextInputContext *)inputContext { return takesText ? super.inputContext : nil; }

// The system asks for the context only when the first responder changes, so tell it when a field gets the focus.
- (void)useTextInput:(bool)isKey {
    if (takesText && isKey) [super.inputContext activate];
    else [super.inputContext deactivate];
}

- (void)doCommandBySelector:(SEL)selector {
    const char *name = sel_getName(selector);
    for (size_t i = 0; i < sizeof COMMANDS / sizeof *COMMANDS; i++) {
        if (strcmp(name, COMMANDS[i].selector)) continue;
        PUSH(EDIT, COMMANDS[i].edit, COMMANDS[i].motion);
        return;
    }
}

- (void)insertText:(id)string replacementRange:(NSRange)range {
    bool isPart = range.location != NSNotFound;
    BreactEvent *event = PUSH(INSERT, isPart ? (int32_t)range.location : -1, isPart ? (int32_t)NSMaxRange(range) : -1);
    event->text = [string isKindOfClass:NSAttributedString.class] ? [string string] : [string copy];
    // Where the caret will be, until the app side says it.
    NSUInteger from = isPart ? range.location : marked.location != NSNotFound ? marked.location : selected.location;
    selected = NSMakeRange(from + event->text.length, 0);
    marked = NSMakeRange(NSNotFound, 0);
}

- (void)setMarkedText:(id)string selectedRange:(NSRange)selection replacementRange:(NSRange)range {
    NSString *text = [string isKindOfClass:NSAttributedString.class] ? [string string] : [string copy];
    bool isPart = range.location != NSNotFound;
    NSUInteger from = isPart ? range.location : marked.location != NSNotFound ? marked.location : selected.location;
    marked = text.length ? NSMakeRange(from, text.length) : NSMakeRange(NSNotFound, 0);
    if (selection.location == NSNotFound) selection = NSMakeRange(text.length, 0);
    selected = NSMakeRange(from + selection.location, selection.length);
    BreactEvent *event = PUSH(PREEDIT, (int32_t)selection.location, (int32_t)NSMaxRange(selection),
                              isPart ? (int32_t)range.location : -1, isPart ? (int32_t)NSMaxRange(range) : -1);
    event->text = text;
}

- (void)unmarkText {
    if (marked.location == NSNotFound) return;
    marked = NSMakeRange(NSNotFound, 0);
    PUSH_PLAIN(END_PREEDIT);
}

// Forgets the composition, and what it did that nobody took yet.
- (void)dropMarkedText {
    marked = NSMakeRange(NSNotFound, 0);
    [queue filterUsingPredicate:[NSPredicate predicateWithBlock:^BOOL(BreactEvent *event, NSDictionary *bindings) {
        (void)bindings;
        return event->kind != PREEDIT && event->kind != END_PREEDIT;
    }]];
    [super.inputContext discardMarkedText];
}

- (BOOL)hasMarkedText { return marked.location != NSNotFound; }
- (NSRange)markedRange { return marked; }
- (NSRange)selectedRange { return selected; }
- (NSArray<NSAttributedStringKey> *)validAttributesForMarkedText { return @[]; }
- (NSAttributedString *)attributedSubstringForProposedRange:(NSRange)range actualRange:(NSRangePointer)actual {
    (void)range; (void)actual;
    return nil;
}
- (NSUInteger)characterIndexForPoint:(NSPoint)point { (void)point; return NSNotFound; }
- (NSRect)firstRectForCharacterRange:(NSRange)range actualRange:(NSRangePointer)actual {
    if (actual) *actual = range;
    return [self.window convertRectToScreen:[self convertRect:caret toView:nil]];
}

// Menu

- (BOOL)validateUserInterfaceItem:(id<NSValidatedUserInterfaceItem>)item { (void)item; return YES; }
- (void)copy:(id)sender { (void)sender; PUSH(EDIT, EDIT_COPY, 0); }
- (void)cut:(id)sender { (void)sender; PUSH(EDIT, EDIT_CUT, 0); }
- (void)undo:(id)sender { (void)sender; PUSH(EDIT, EDIT_UNDO, 0); }
- (void)redo:(id)sender { (void)sender; PUSH(EDIT, EDIT_REDO, 0); }
- (void)selectAll:(id)sender { (void)sender; PUSH(EDIT, EDIT_SELECT_ALL, 0); }
// Gets its text when its turn comes, as a cut before it may still wait in the queue.
- (void)paste:(id)sender { (void)sender; PUSH_PLAIN(PASTE); }

// Window

- (void)becameKey:(NSNotification *)note {
    (void)note;
    flags = NSEvent.modifierFlags;
    PUSH(FOCUS, 1);
}
- (void)resignedKey:(NSNotification *)note {
    (void)note;
    [self leave];
    flags = 0;
    PUSH(FOCUS, 0);
}

- (void)changedCover:(NSNotification *)note {
    (void)note;
    isCovered = !(self.window.occlusionState & NSWindowOcclusionStateVisible);
    [self wake];
}

- (void)tick:(id)sender {
    (void)sender;
    ticks++;
    [self wake];
}

@end

// The caller releases it again, as ARC does by itself. Else it would stay in a pool, and Blood has none around our calls.
static NS_RETURNS_RETAINED BreactView *viewOf(uint64_t view) { return (__bridge BreactView *)(void *)view; }

// The app hands on the keys and the mouse, but Blood keeps the events of modifiers. So we see those as the app takes
// them from its queue, in the order of the others.
@interface BreactApplication : NSApplication
@end
@implementation BreactApplication
- (NSEvent *)nextEventMatchingMask:(NSEventMask)mask untilDate:(NSDate *)until inMode:(NSRunLoopMode)mode dequeue:(BOOL)isTaken {
    NSEvent *event = [super nextEventMatchingMask:mask untilDate:until inMode:mode dequeue:isTaken];
    if (isTaken && event.type == NSEventTypeFlagsChanged) {
        NSResponder *first = (event.window ?: self.keyWindow).firstResponder;
        if ([first isKindOfClass:BreactView.class]) [(BreactView *)first setFlags:event.modifierFlags];
    }
    return event;
}
@end

// Comes before Blood opens the first window, as the first to ask for the app says of which class it is.
void breact_host_view_prepare(void) {
    @autoreleasepool { [BreactApplication sharedApplication]; }
}

// A window that is only a picture has no view, and gives 0.
uint64_t breact_host_view_open(uint64_t host) {
    @autoreleasepool {
        NSWindow *window = (__bridge NSWindow *)blood_mac_nswindow(host);
        if (!window) return 0;
        // Blood draws under the title bar. We want the usual one.
        NSSize size = window.contentView.frame.size;
        window.styleMask &= ~NSWindowStyleMaskFullSizeContentView;
        window.titlebarAppearsTransparent = NO;
        window.titleVisibility = NSWindowTitleVisible;
        [window setContentSize:size];
        BreactView *view = [[BreactView alloc] initWithFrame:window.contentView.bounds];
        [window.contentView addSubview:view];
        [window makeFirstResponder:view];
        static char MARK;
        objc_setAssociatedObject(window, &MARK, [BreactWindowMark new], OBJC_ASSOCIATION_RETAIN);
        NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
        [center addObserver:view selector:@selector(becameKey:) name:NSWindowDidBecomeKeyNotification object:window];
        [center addObserver:view selector:@selector(resignedKey:) name:NSWindowDidResignKeyNotification object:window];
        [center addObserver:view selector:@selector(changedCover:) name:NSWindowDidChangeOcclusionStateNotification object:window];
        if (window.isKeyWindow) [view becameKey:nil];
        return (uint64_t)CFBridgingRetain(view);
    }
}

// Showing a window gives the keys to Blood's view.
void breact_host_view_focus(uint64_t handle) {
    @autoreleasepool { [viewOf(handle).window makeFirstResponder:viewOf(handle)]; }
}

void breact_host_view_close(uint64_t handle) {
    @autoreleasepool {
        BreactView *view = viewOf(handle);
        [NSNotificationCenter.defaultCenter removeObserver:view];
        [view->link invalidate];
        view->link = nil;
        // The system keeps a view that still composes.
        if (view->takesText) {
            [view dropMarkedText];
            view->takesText = false;
            [view useTextInput:false];
        }
        [view removeFromSuperview];
        CFRelease((void *)handle);
    }
}

static bool isAboutClipboard(BreactEvent *event) {
    return event->kind == PASTE || (event->kind == EDIT && (event->values[0] == EDIT_COPY || event->values[0] == EDIT_CUT));
}

// Takes the next event and gives its kind, or 0. `out` gets 6 values and the lengths of its two texts in UTF-8.
uint32_t breact_host_view_next(uint64_t handle, int32_t *out, uint64_t length) {
    if (length < 8) return 0;
    @autoreleasepool {
        BreactView *view = viewOf(handle);
        NSEvent *key = view->taken ? view->taken->key : nil;
        view->taken = nil;
        if (key && view->takesText) {
            view->insertAt = 0;
            // A copy, as the event has kept what it read of itself before the text system took the keys before it.
            [view interpretKeyEvents:@[ (key.CGEvent ? [NSEvent eventWithCGEvent:key.CGEvent] : nil) ?: key ]];
            view->insertAt = -1;
        }
        BreactEvent *event;
        for (;;) {
            event = view->queue.firstObject;
            if (!event) return 0;
            NSInteger count = isAboutClipboard(event) ? view->pasteboard.changeCount : view->clipboardCount;
            if (count != view->clipboardCount) {
                // The event itself comes after this.
                view->clipboardCount = count;
                return CLIPBOARD_CHANGED;
            }
            [view->queue removeObjectAtIndex:0];
            if (event->kind != PASTE) break;
            event->text = [view->pasteboard stringForType:NSPasteboardTypeString];
            // A picture, for example, can't be pasted.
            if (event->text) break;
        }
        view->taken = event;
        memcpy(out, event->values, sizeof event->values);
        out[6] = (int32_t)[event->text lengthOfBytesUsingEncoding:NSUTF8StringEncoding];
        out[7] = (int32_t)[event->code lengthOfBytesUsingEncoding:NSUTF8StringEncoding];
        return (uint32_t)event->kind;
    }
}

// Copies the first or second text of the event that was taken last.
void breact_host_view_text(uint64_t handle, uint32_t which, uint8_t *out, uint64_t length) {
    @autoreleasepool {
        BreactEvent *event = viewOf(handle)->taken;
        NSString *text = which ? event->code : event->text;
        [text getBytes:out maxLength:length usedLength:NULL encoding:NSUTF8StringEncoding options:0
                 range:NSMakeRange(0, text.length) remainingRange:NULL];
    }
}

// Px of a device in a thousand CSS px. Never 0, so that others can divide by it.
uint32_t breact_host_view_scale(uint64_t handle) {
    @autoreleasepool {
        long scale = lround(viewOf(handle).window.backingScaleFactor * 1000);
        return scale > 0 ? (uint32_t)scale : 1000;
    }
}

uint32_t breact_host_view_is_covered(uint64_t handle) { return viewOf(handle)->isCovered; }

// Says whether a text field has the focus, with its selection in UTF-16 and its caret in thousandths of a px.
void breact_host_view_set_text(uint64_t handle, uint32_t takesText, uint32_t from, uint32_t to, int32_t x, int32_t y, int32_t height) {
    @autoreleasepool {
        BreactView *view = viewOf(handle);
        if (!takesText && view->takesText) [view dropMarkedText];
        if (takesText != view->takesText) {
            view->takesText = takesText;
            [view useTextInput:view.window.isKeyWindow];
        }
        view->selected = NSMakeRange(from, to - from);
        NSRect caret = NSMakeRect(x / 1000.0, y / 1000.0, 1, height / 1000.0);
        if (!NSEqualRects(caret, view->caret)) {
            view->caret = caret;
            [view.inputContext invalidateCharacterCoordinates];
        }
    }
}

// The field took the text of the input method as it is, for example at a click.
void breact_host_view_end_preedit(uint64_t handle) {
    @autoreleasepool {
        [viewOf(handle) dropMarkedText];
    }
}

static NSCursor *cursorOf(uint32_t css) {
    switch (css) {
        case 3: {
            static NSCursor *none;
            if (!none) none = [[NSCursor alloc] initWithImage:[[NSImage alloc] initWithSize:NSMakeSize(1, 1)] hotSpot:NSZeroPoint];
            return none;
        }
        case 4: return NSCursor.contextualMenuCursor;
        case 6: return NSCursor.pointingHandCursor;
        case 10: return NSCursor.crosshairCursor;
        case 11: return NSCursor.IBeamCursor;
        case 12: return NSCursor.IBeamCursorForVerticalLayout;
        case 13: return NSCursor.dragLinkCursor;
        case 14: return NSCursor.dragCopyCursor;
        case 16: case 17: return NSCursor.operationNotAllowedCursor;
        case 18: return NSCursor.openHandCursor;
        case 19: return NSCursor.closedHandCursor;
        case 21: case 24: case 26: case 31: return NSCursor.resizeLeftRightCursor;
        case 22: case 23: case 25: case 32: return NSCursor.resizeUpDownCursor;
        default: return NSCursor.arrowCursor;
    }
}

// `css` is one of `breact.style.CURSOR_*`.
void breact_host_view_set_cursor(uint64_t handle, uint32_t css) {
    @autoreleasepool {
        BreactView *view = viewOf(handle);
        view->cursor = cursorOf(css);
        [view.window invalidateCursorRectsForView:view];
        // The system doesn't look at the areas of cursors during a drag.
        if (view->buttons) [view->cursor set];
    }
}

// The color behind selected text in the window with the focus, or in another one, as 0xRRGGBBAA in sRGB.
// The user can change it at any time in the settings of the system. Our windows are light.
uint32_t breact_host_selection_color(uint32_t isActive) {
    @autoreleasepool {
        __block uint32_t color = 0;
        [[NSAppearance appearanceNamed:NSAppearanceNameAqua] performAsCurrentDrawingAppearance:^{
            NSColor *system = isActive ? NSColor.selectedTextBackgroundColor : NSColor.unemphasizedSelectedTextBackgroundColor;
            NSColor *rgb = [system colorUsingColorSpace:NSColorSpace.sRGBColorSpace];
            CGFloat parts[4] = { rgb.redComponent, rgb.greenComponent, rgb.blueComponent, rgb.alphaComponent };
            for (int i = 0; i < 4; i++) color = color << 8 | (uint32_t)lround(fmin(fmax(parts[i], 0), 1) * 255);
        }];
        return color;
    }
}

// Lets the poll return at each frame of the display. Gives 0 if the system can't.
uint32_t breact_host_view_set_frames(uint64_t handle, uint32_t isOn) {
    if (@available(macOS 14.0, *)) {
        @autoreleasepool {
            BreactView *view = viewOf(handle);
            if (!view->link && isOn && !view->hasNoLink) {
                view->link = [view displayLinkWithTarget:view selector:@selector(tick:)];
                [view->link addToRunLoop:NSRunLoop.mainRunLoop forMode:NSRunLoopCommonModes];
            }
            view->link.paused = !isOn;
            return view->link != nil;
        }
    }
    return 0;
}

uint32_t breact_host_view_frames(uint64_t handle) { return viewOf(handle)->ticks; }

uint32_t breact_host_view_copy(uint64_t handle, const uint8_t *text, uint64_t length) {
    @autoreleasepool {
        NSString *string = [[NSString alloc] initWithBytes:text length:length encoding:NSUTF8StringEncoding];
        BreactView *view = viewOf(handle);
        // What somebody else wrote since the copy or the cut is newer.
        if (!string || view->pasteboard.changeCount != view->clipboardCount) return 0;
        view->clipboardCount = [view->pasteboard clearContents];
        return [view->pasteboard setString:string forType:NSPasteboardTypeString];
    }
}

// What a user would do, for tests. The events only go to our own window.
//
// They go through the queue of the app and Blood's loop, as real ones do. The last step differs for a hidden window:
// the app drops what is for a window without the focus, so a monitor hands it to the view before that. The wheel goes
// that way for every window, and so do the buttons that are neither left nor right.

static void hand(NSWindow *window, NSEvent *event) {
    BreactView *view = (BreactView *)window.firstResponder;
    switch (event.type) {
        case NSEventTypeMouseMoved: [view mouseMoved:event]; return;
        case NSEventTypeLeftMouseDown: [view mouseDown:event]; return;
        case NSEventTypeLeftMouseUp: [view mouseUp:event]; return;
        case NSEventTypeLeftMouseDragged: [view mouseDragged:event]; return;
        default: break;
    }
    const NSEventModifierFlags all = NSEventModifierFlagCommand | NSEventModifierFlagShift | NSEventModifierFlagOption | NSEventModifierFlagControl;
    if (event.type == NSEventTypeKeyDown && event.modifierFlags & NSEventModifierFlagCommand) {
        if ([window performKeyEquivalent:event]) return;
        // A menu finds no target without a window with the focus.
        for (NSMenuItem *menu in NSApp.mainMenu.itemArray) {
            for (NSMenuItem *item in menu.submenu.itemArray) {
                if (![item.keyEquivalent isEqual:event.charactersIgnoringModifiers]) continue;
                if ((event.modifierFlags & all) != item.keyEquivalentModifierMask) continue;
                [view tryToPerform:item.action with:item];
                return;
            }
        }
    }
    [window sendEvent:event];
}

static void drive(NSEvent *event) {
    static id monitor;
    if (!monitor) monitor = [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskAny handler:^NSEvent *(NSEvent *each) {
        NSWindow *window = each.window;
        if (!window && each.CGEvent) {
            NSWindow *meant = [NSApp windowWithWindowNumber:CGEventGetIntegerValueField(each.CGEvent, kCGEventSourceUserData)];
            if (![meant.firstResponder isKindOfClass:BreactView.class]) return each;
            BreactView *view = (BreactView *)meant.firstResponder;
            switch (each.type) {
                case NSEventTypeScrollWheel: [view scrollWheel:each]; return nil;
                case NSEventTypeOtherMouseDown: [view otherMouseDown:each]; return nil;
                case NSEventTypeOtherMouseUp: [view otherMouseUp:each]; return nil;
                case NSEventTypeOtherMouseDragged: [view otherMouseDragged:each]; return nil;
                default: return each;
            }
        }
        if (window.isVisible || ![window.firstResponder isKindOfClass:BreactView.class]) return each;
        hand(window, each);
        return nil;
    }];
    [NSApp postEvent:event atStart:NO];
}

// The clipboard of the user stays as it is.
void breact_host_drive_clipboard(uint64_t handle) {
    @autoreleasepool {
        BreactView *view = viewOf(handle);
        if (view->hasOwnPasteboard) return;
        view->pasteboard = NSPasteboard.pasteboardWithUniqueName;
        view->clipboardCount = view->pasteboard.changeCount;
        view->hasOwnPasteboard = true;
    }
}

// As another program, and only into a clipboard of our own.
void breact_host_drive_copy_elsewhere(uint64_t handle, const uint8_t *text, uint64_t length) {
    @autoreleasepool {
        BreactView *view = viewOf(handle);
        if (!view->hasOwnPasteboard) return;
        [view->pasteboard clearContents];
        [view->pasteboard setString:[[NSString alloc] initWithBytes:text length:length encoding:NSUTF8StringEncoding]
                            forType:NSPasteboardTypeString];
    }
}

// As on a system that gives no link to the display.
void breact_host_drive_no_link(uint64_t handle) { viewOf(handle)->hasNoLink = true; }

// `type` is an NSEventType.
void breact_host_drive_mouse(uint64_t handle, uint32_t type, int32_t x, int32_t y, uint32_t clicks, uint64_t flags) {
    @autoreleasepool {
        BreactView *view = viewOf(handle);
        NSPoint at = [view convertPoint:NSMakePoint(x / 1000.0, y / 1000.0) toView:nil];
        drive([NSEvent mouseEventWithType:type location:at modifierFlags:flags timestamp:NSProcessInfo.processInfo.systemUptime
                                   windowNumber:view.window.windowNumber context:nil eventNumber:0 clickCount:clicks pressure:1]);
    }
}

// An event with the number of a window can't be given a place in it. So this one names no window, its place on the
// screen counts as the place in the window, and the monitor finds the view by the number in it.
static void driveAt(BreactView *view, CGEventRef made, int32_t x, int32_t y) {
    NSPoint at = [view convertPoint:NSMakePoint(x / 1000.0, y / 1000.0) toView:nil];
    CGEventSetLocation(made, CGPointMake(at.x, NSMaxY(NSScreen.screens.firstObject.frame) - at.y));
    CGEventSetIntegerValueField(made, kCGEventSourceUserData, view.window.windowNumber);
    drive([NSEvent eventWithCGEvent:made]);
}

// `type` is an NSEventType for a button that is neither left nor right, and `button` 2 for the middle one.
void breact_host_drive_button(uint64_t handle, uint32_t type, uint32_t button, int32_t x, int32_t y) {
    @autoreleasepool {
        CGEventRef made = CGEventCreateMouseEvent(NULL, (CGEventType)type, CGPointZero, (CGMouseButton)button);
        if (!made) return;
        driveAt(viewOf(handle), made, x, y);
        CFRelease(made);
    }
}

// `phase` is a CGScrollPhase, and `momentum` a CGMomentumScrollPhase. Both 0 is a wheel with steps.
void breact_host_drive_wheel(uint64_t handle, int32_t x, int32_t y, int32_t deltaX, int32_t deltaY, uint32_t phase, uint32_t momentum) {
    @autoreleasepool {
        bool isPrecise = phase || momentum;
        CGEventRef made = CGEventCreateScrollWheelEvent(NULL, isPrecise ? kCGScrollEventUnitPixel : kCGScrollEventUnitLine, 2, deltaY, deltaX);
        if (!made) return;
        CGEventSetIntegerValueField(made, kCGScrollWheelEventScrollPhase, phase);
        CGEventSetIntegerValueField(made, kCGScrollWheelEventMomentumPhase, momentum);
        driveAt(viewOf(handle), made, x, y);
        CFRelease(made);
    }
}

void breact_host_drive_key(uint64_t handle, uint32_t type, uint32_t code, uint64_t flags, const uint8_t *text, uint64_t length, uint32_t isRepeat) {
    @autoreleasepool {
        BreactView *view = viewOf(handle);
        NSString *string = [[NSString alloc] initWithBytes:text length:length encoding:NSUTF8StringEncoding];
        drive([NSEvent keyEventWithType:type location:NSZeroPoint modifierFlags:flags timestamp:NSProcessInfo.processInfo.systemUptime
                                 windowNumber:view.window.windowNumber context:nil characters:string
                  charactersIgnoringModifiers:string isARepeat:isRepeat != 0 keyCode:(unsigned short)code]);
    }
}

// A key that the system has yet to give a meaning, with the layout and its dead keys, as a real one. It always goes
// through the queue of the app, also for a hidden window. Gives 0 if it can't be made.
uint32_t breact_host_drive_press(uint64_t handle, uint32_t type, uint32_t code, uint64_t flags, uint32_t isRepeat) {
    @autoreleasepool {
        BreactView *view = viewOf(handle);
        // The system does this for the window with the focus.
        if (!view.window.isKeyWindow) [view useTextInput:true];
        CGEventRef made = CGEventCreateKeyboardEvent(NULL, (CGKeyCode)code, type == NSEventTypeKeyDown);
        if (!made) return 0;
        CGEventSetType(made, (CGEventType)type);
        CGEventSetFlags(made, flags);
        CGEventSetIntegerValueField(made, kCGKeyboardEventAutorepeat, isRepeat);
        // The number of the window. The field has no public name.
        CGEventSetIntegerValueField(made, (CGEventField)51, view.window.windowNumber);
        NSEvent *event = [NSEvent eventWithCGEvent:made];
        CFRelease(made);
        if (event.window != view.window) return 0;
        drive(event);
        return 1;
    }
}

// Whether the keyboard has the layout of the U.S. We don't change it.
uint32_t breact_host_drive_is_us(uint64_t handle) {
    (void)handle;
    TISInputSourceRef source = TISCopyCurrentKeyboardInputSource();
    if (!source) return 0;
    NSString *name = (__bridge NSString *)TISGetInputSourceProperty(source, kTISPropertyInputSourceID);
    BOOL isUs = [@[ @"com.apple.keylayout.US", @"com.apple.keylayout.ABC", @"com.apple.keylayout.USExtended" ] containsObject:name];
    CFRelease(source);
    return isUs;
}

// What an input method does: shows a text with a selection in it, or takes `text` for good in place of a part.
// A `replaceFrom` below 0 names no part.
void breact_host_drive_preedit(uint64_t handle, const uint8_t *text, uint64_t length, uint32_t from, uint32_t to) {
    @autoreleasepool {
        NSString *string = [[NSString alloc] initWithBytes:text length:length encoding:NSUTF8StringEncoding];
        [viewOf(handle) setMarkedText:string selectedRange:NSMakeRange(from, to - from) replacementRange:NSMakeRange(NSNotFound, 0)];
    }
}

void breact_host_drive_unmark(uint64_t handle) {
    @autoreleasepool { [viewOf(handle) unmarkText]; }
}

void breact_host_drive_insert(uint64_t handle, const uint8_t *text, uint64_t length, int32_t from, int32_t to) {
    @autoreleasepool {
        NSString *string = [[NSString alloc] initWithBytes:text length:length encoding:NSUTF8StringEncoding];
        NSRange range = from < 0 ? NSMakeRange(NSNotFound, 0) : NSMakeRange((NSUInteger)from, (NSUInteger)(to - from));
        [viewOf(handle) insertText:string replacementRange:range];
    }
}

// The same after some time and from inside of the event loop, as the picker for emoji does it.
void breact_host_drive_insert_later(uint64_t handle, const uint8_t *text, uint64_t length, uint32_t milliseconds) {
    @autoreleasepool {
        BreactView *view = viewOf(handle);
        NSString *string = [[NSString alloc] initWithBytes:text length:length encoding:NSUTF8StringEncoding];
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(milliseconds * NSEC_PER_MSEC)), dispatch_get_main_queue(), ^{
            [view insertText:string replacementRange:NSMakeRange(NSNotFound, 0)];
        });
    }
}

// What an input method sees: start and end of its text or -1, start and end of the selection, and the place of the
// caret in the window in CSS px.
void breact_host_drive_text_state(uint64_t handle, int32_t *out, uint64_t length) {
    if (length < 6) return;
    @autoreleasepool {
        BreactView *view = viewOf(handle);
        NSRange marked = view.markedRange, selected = view.selectedRange;
        NSRect screen = [view firstRectForCharacterRange:selected actualRange:NULL];
        NSPoint at = [view convertPoint:[view.window convertRectFromScreen:screen].origin fromView:nil];
        bool isMarked = view.hasMarkedText;
        int32_t values[] = { isMarked ? (int32_t)marked.location : -1, isMarked ? (int32_t)NSMaxRange(marked) : -1,
                             (int32_t)selected.location, (int32_t)NSMaxRange(selected), (int32_t)at.x, (int32_t)at.y };
        memcpy(out, values, sizeof values);
    }
}

// As if other windows covered this one, or no longer.
void breact_host_drive_cover(uint64_t handle, uint32_t isCovered) {
    @autoreleasepool {
        BreactView *view = viewOf(handle);
        view->isCovered = isCovered;
        [view wake];
    }
}

// Clicks the red button of the title bar.
void breact_host_drive_close(uint64_t handle) {
    @autoreleasepool { [[viewOf(handle).window standardWindowButton:NSWindowCloseButton] performClick:nil]; }
}

// Drags an edge, at the next wait: two sizes in CSS px, from inside of the event loop as AppKit does it.
void breact_host_drive_resize(uint64_t handle, uint32_t width, uint32_t height, uint32_t width2, uint32_t height2) {
    @autoreleasepool {
        NSWindow *window = viewOf(handle).window;
        dispatch_async(dispatch_get_main_queue(), ^{
            for (NSView *view in window.contentView.subviews) [view viewWillStartLiveResize];
            [window setContentSize:NSMakeSize(width, height)];
            [window setContentSize:NSMakeSize(width2, height2)];
            for (NSView *view in window.contentView.subviews) [view viewDidEndLiveResize];
        });
    }
}

static const void *const SCALE = &SCALE;
static CGFloat (*scaleOfDisplay)(NSWindow *, SEL);

static CGFloat scaleOf(NSWindow *self, SEL _cmd) {
    NSNumber *driven = objc_getAssociatedObject(self, SCALE);
    return driven ? driven.doubleValue : scaleOfDisplay(self, _cmd);
}

static void tellScale(NSView *view) {
    [view viewDidChangeBackingProperties];
    for (NSView *each in view.subviews) tellScale(each);
}

// As if the window moved to a display with this scale, in thousandths.
void breact_host_drive_scale(uint64_t handle, uint32_t scale) {
    @autoreleasepool {
        NSWindow *window = viewOf(handle).window;
        if (!window) return;
        if (!scaleOfDisplay) {
            // The class of the window, not one that the system puts over it to observe it.
            SEL name = @selector(backingScaleFactor);
            scaleOfDisplay = (CGFloat(*)(NSWindow *, SEL))class_getMethodImplementation(window.class, name);
            class_replaceMethod(window.class, name, (IMP)scaleOf, "d@:");
        }
        objc_setAssociatedObject(window, SCALE, @(scale / 1000.0), OBJC_ASSOCIATION_RETAIN);
        tellScale(window.contentView);
    }
}

uint32_t breact_host_drive_is_key(uint64_t handle) {
    @autoreleasepool { return viewOf(handle).window.isKeyWindow; }
}

uint32_t breact_host_drive_live_views(void) { return liveViews; }
uint32_t breact_host_drive_live_windows(void) { return liveWindows; }

// Keeps a view or a renderer alive, or lets it go again, as a mistake would.
void breact_host_drive_keep(uint64_t object, uint32_t isKept) {
    if (isKept) CFRetain((void *)object);
    else CFRelease((void *)object);
}

// The bytes that the process has on its heap and on the GPU. What the system counts against the process goes up and
// down by tens of MiB, as it takes memory back late.
uint64_t breact_host_drive_memory(uint32_t isGpu) {
    @autoreleasepool {
        if (isGpu) return MTLCreateSystemDefaultDevice().currentAllocatedSize;
        malloc_statistics_t heap;
        malloc_zone_statistics(NULL, &heap);
        return heap.size_in_use;
    }
}

// Whether the Mac is a virtual one, by the name of its GPU ("Apple Paravirtual device").
uint32_t breact_host_drive_is_virtual_gpu(void) {
    @autoreleasepool { return [MTLCreateSystemDefaultDevice().name containsString:@"Paravirtual"]; }
}
