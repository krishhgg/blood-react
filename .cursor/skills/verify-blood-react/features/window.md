# Window

A window opens with a size and a title, reports each click, key and typed text once, copies and pastes, draws new sizes while the user drags an edge, and closes. It uses no CPU while nothing happens.

## Sub-features

- `window-input` checks clicks with their count, drags, the wheel with its phases, keys, modifiers and shortcuts of the menu.
- `window-text` checks typed text, dead keys, and an input method that composes, replaces and ends.
- `window-size` checks the size, live resize, the title, closing, and calls after closing.
- `window-frames` checks that frames come only while they are wanted, and that another thread can wake the window.

## How to get to it (user POV)

- Run `blood test pkg/host`. The windows stay hidden and never take the focus.
- Run `BREACT_RUN_VISIBLE_TESTS=1 blood test -k "a visible window" pkg/host` at a Mac whose screen is on and unlocked.

## Driving it with blood test

Preconditions:

- `EVIDENCE_DIR` is exported for the current `RUN_ID`.
- The machine is a Mac whose user is logged in, with the U.S. keyboard layout.

- **Hidden windows.** Run `mkdir -p "$EVIDENCE_DIR/window" && BLOOD_NO_VERDICT_CACHE=1 blood test --timeout 60 pkg/host > "$EVIDENCE_DIR/window/hidden.txt"`. The last line has `failed=0` and `refused=0`.
- **Frames of the display.** Run `BLOOD_NO_VERDICT_CACHE=1 BREACT_RUN_VISIBLE_TESTS=1 blood test --timeout 60 -k "a visible window" pkg/host > "$EVIDENCE_DIR/window/visible.txt"`. The last line has `passed=1`. A window is on the screen for about a second.

## Gotchas

- Without `BREACT_RUN_VISIBLE_TESTS=1` the visible test ends at once and counts as passed.
- With a locked or sleeping screen the visible test fails, because the display sends no frames.
- With another keyboard layout the test of real keys fails and says so. Do not change the layout of the user.
- macOS drops events for a window without the focus, so in a hidden window the tests hand them on in its place. Clicks and the wheel in a window with the focus are not covered here.
- Linux and Windows have no window of ours yet. There these tests only check that nothing opens.
