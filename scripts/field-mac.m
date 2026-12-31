// Runs the cases of text/v1/field-cases.json through an NSTextView and writes what it did after each command.
//
//   clang -fobjc-arc -framework AppKit -o "$TMPDIR/field-mac" scripts/field-mac.m
//   "$TMPDIR/field-mac" text/v1/field-cases.json text/v1/field-mac.json
//
// The view is in no window. The program shows nothing, takes no focus and sends no events.

#import <AppKit/AppKit.h>

/// A text view asks its delegate for a list of what can be undone, as it has no window.
@interface Undoing : NSObject <NSTextViewDelegate>
@property (strong) NSUndoManager *manager;
@end
@implementation Undoing
- (NSUndoManager *)undoManagerForTextView:(NSTextView *)view { (void)view; return self.manager; }
@end

static NSTextView *viewFor(NSString *text, NSUInteger columns, BOOL isNew) {
    NSFont *font = [NSFont fontWithName:@"Menlo-Regular" size:16];
    CGFloat letter = [@"0" sizeWithAttributes:@{ NSFontAttributeName : font }].width;
    // Half a letter more, so that no rounding decides where a line ends.
    NSRect frame = NSMakeRect(0, 0, letter * (columns + 0.5), 2000);
    NSTextView *view;
    if (isNew) {
        view = [NSTextView textViewUsingTextLayoutManager:YES];
        view.frame = frame;
    } else {
        NSTextStorage *storage = [NSTextStorage new];
        NSLayoutManager *manager = [NSLayoutManager new];
        NSTextContainer *container = [[NSTextContainer alloc] initWithSize:NSMakeSize(frame.size.width, CGFLOAT_MAX)];
        [storage addLayoutManager:manager];
        [manager addTextContainer:container];
        view = [[NSTextView alloc] initWithFrame:frame textContainer:container];
    }
    view.textContainerInset = NSZeroSize;
    view.textContainer.lineFragmentPadding = 0;
    view.textContainer.widthTracksTextView = NO;
    view.textContainer.size = NSMakeSize(frame.size.width, CGFLOAT_MAX);
    view.verticallyResizable = YES;
    view.richText = NO;
    view.editable = YES;
    view.selectable = YES;
    view.allowsUndo = YES;
    view.smartInsertDeleteEnabled = NO;
    view.automaticQuoteSubstitutionEnabled = NO;
    view.automaticDashSubstitutionEnabled = NO;
    view.automaticTextReplacementEnabled = NO;
    view.automaticSpellingCorrectionEnabled = NO;
    view.automaticLinkDetectionEnabled = NO;
    view.automaticDataDetectionEnabled = NO;
    view.automaticTextCompletionEnabled = NO;
    view.continuousSpellCheckingEnabled = NO;
    view.grammarCheckingEnabled = NO;
    // Our texts always start from the left.
    NSMutableParagraphStyle *style = [NSMutableParagraphStyle new];
    style.baseWritingDirection = NSWritingDirectionLeftToRight;
    view.font = font;
    view.defaultParagraphStyle = style;
    NSDictionary *attributes = @{ NSFontAttributeName : font, NSParagraphStyleAttributeName : style };
    view.typingAttributes = attributes;
    [view.textStorage setAttributedString:[[NSAttributedString alloc] initWithString:text attributes:attributes]];
    return view;
}

/// The selection, what is composed, whether the caret is at the end of the line before, and the text.
static NSArray *stateOf(NSTextView *view) {
    NSRange selected = view.selectedRange, marked = view.markedRange;
    BOOL hasMarked = view.hasMarkedText && marked.location != NSNotFound;
    return @[
        @(selected.location), @(NSMaxRange(selected)), hasMarked ? @(marked.location) : @(-1), hasMarked ? @(NSMaxRange(marked)) : @(-1),
        @(view.selectionAffinity == NSSelectionAffinityUpstream), [view.string copy]
    ];
}

/// The start and the end that stand at `i` in a command, or no range.
static NSRange rangeAt(NSArray *command, NSUInteger i) {
    if (command.count <= i) return NSMakeRange(NSNotFound, 0);
    NSUInteger from = [command[i] unsignedIntegerValue];
    return NSMakeRange(from, [command[i + 1] unsignedIntegerValue] - from);
}

static void run(NSTextView *view, id command) {
    if ([command isKindOfClass:NSString.class]) {
        SEL selector = NSSelectorFromString(command);
        if (![view respondsToSelector:selector]) {
            fprintf(stderr, "a text view has no %s\n", [command UTF8String]);
            exit(1);
        }
        [view doCommandBySelector:selector];
        return;
    }
    NSString *name = command[0];
    if ([name isEqual:@"insertText"]) {
        [view insertText:command[1] replacementRange:rangeAt(command, 2)];
    } else if ([name isEqual:@"setMarkedText"]) {
        [view setMarkedText:command[1] selectedRange:rangeAt(command, 2) replacementRange:rangeAt(command, 4)];
    } else if ([name isEqual:@"unmarkText"]) {
        [view unmarkText];
    } else if ([name isEqual:@"selectAll"]) {
        [view selectAll:nil];
    } else if ([name isEqual:@"select"]) {
        view.selectedRange = rangeAt(command, 1);
    } else if ([name isEqual:@"undo"]) {
        if (view.undoManager.canUndo) [view.undoManager undo];
    } else if ([name isEqual:@"redo"]) {
        if (view.undoManager.canRedo) [view.undoManager redo];
    } else if ([name isEqual:@"word"] || [name isEqual:@"paragraph"]) {
        NSSelectionGranularity unit = [name isEqual:@"word"] ? NSSelectByWord : NSSelectByParagraph;
        NSRange range = NSMakeRange([command[1] unsignedIntegerValue], 0);
        view.selectedRange = [view selectionRangeForProposedRange:range granularity:unit];
    } else {
        fprintf(stderr, "no command %s\n", name.UTF8String);
        exit(1);
    }
}

static NSArray *stepsOf(NSDictionary *test, BOOL isNew) {
    NSString *shown = test[@"text"];
    // Literal, because a mark in the text joins the `|` before it.
    NSUInteger caret = [shown rangeOfString:@"|" options:NSLiteralSearch].location, anchor = [shown rangeOfString:@"[" options:NSLiteralSearch].location;
    if (anchor == NSNotFound) anchor = caret;
    else if (anchor < caret) caret--;
    else anchor--;
    NSMutableString *text = [shown mutableCopy];
    for (NSString *mark in @[ @"|", @"[" ]) [text replaceOccurrencesOfString:mark withString:@"" options:NSLiteralSearch range:NSMakeRange(0, text.length)];
    NSTextView *view = viewFor(text, [test[@"columns"] unsignedIntegerValue], isNew);
    __attribute__((objc_precise_lifetime)) Undoing *undoing = [Undoing new];
    undoing.manager = [NSUndoManager new];
    view.delegate = undoing;
    // A selection that a program sets has no start for the system, so it is made letter by letter as by a user.
    view.selectedRange = NSMakeRange(anchor, 0);
    SEL extend = caret > anchor ? @selector(moveForwardAndModifySelection:) : @selector(moveBackwardAndModifySelection:);
    NSUInteger length = MAX(anchor, caret) - MIN(anchor, caret);
    for (NSUInteger i = 0; i < length && view.selectedRange.length < length; i++) [view doCommandBySelector:extend];
    NSMutableArray *steps = [NSMutableArray new];
    for (id command in test[@"commands"]) {
        @autoreleasepool {
            run(view, command);
            // Ends the event for the undo manager, as after a key.
            [NSRunLoop.currentRunLoop runMode:NSDefaultRunLoopMode beforeDate:[NSDate dateWithTimeIntervalSinceNow:0.001]];
            [steps addObject:stateOf(view)];
        }
    }
    view.delegate = nil;
    return steps;
}

static NSString *lineOf(id value) {
    NSData *data = [NSJSONSerialization dataWithJSONObject:value options:NSJSONWritingWithoutEscapingSlashes | NSJSONWritingSortedKeys error:nil];
    return [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
}

int main(int count, const char **arguments) {
    @autoreleasepool {
        if (count != 3) {
            fprintf(stderr, "usage: field-mac CASES RECORD\n");
            return 2;
        }
        [NSApplication sharedApplication].activationPolicy = NSApplicationActivationPolicyProhibited;
        NSData *data = [NSData dataWithContentsOfFile:@(arguments[1])];
        NSArray *cases = data ? [NSJSONSerialization JSONObjectWithData:data options:0 error:nil] : nil;
        if (!cases) {
            fprintf(stderr, "cannot read %s\n", arguments[1]);
            return 1;
        }
        NSMutableArray *lines = [NSMutableArray new];
        NSUInteger differing = 0;
        for (NSDictionary *test in cases) {
            NSMutableDictionary *found = [@{ @"name" : test[@"name"], @"steps" : stepsOf(test, YES) } mutableCopy];
            // TextKit 1 is the older half of the system, which many apps still use.
            NSArray *older = stepsOf(test, NO);
            if (![older isEqual:found[@"steps"]]) {
                found[@"older"] = older;
                differing++;
            }
            [lines addObject:[@"    " stringByAppendingString:lineOf(found)]];
        }
        NSOperatingSystemVersion version = NSProcessInfo.processInfo.operatingSystemVersion;
        NSString *out = [NSString stringWithFormat:@"{\n  \"system\": \"macOS %ld.%ld.%ld\",\n  \"cases\": [\n%@\n  ]\n}\n", (long)version.majorVersion,
                         (long)version.minorVersion, (long)version.patchVersion, [lines componentsJoinedByString:@",\n"]];
        NSError *error = nil;
        if (![out writeToFile:@(arguments[2]) atomically:YES encoding:NSUTF8StringEncoding error:&error]) {
            fprintf(stderr, "%s\n", error.localizedDescription.UTF8String);
            return 1;
        }
        printf("ok: %lu cases, and TextKit 1 differs from TextKit 2 in %lu\n", (unsigned long)cases.count, (unsigned long)differing);
    }
    return 0;
}
