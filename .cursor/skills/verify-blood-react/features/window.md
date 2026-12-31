# Window

A window opens with a size and a title, reports each click, key and typed text once, copies and pastes, has its new size after the user dragged an edge, and closes. It uses no CPU while nothing happens.

## Sub-features

- `window-input` checks clicks with their count, drags, the wheel with its phases, keys, modifiers in their order, and shortcuts of the menu.
- `window-clipboard` checks that a paste gets what the clipboard holds when its turn comes, and that the window notices each write of another program and keeps it.
- `window-text` checks typed text, dead keys, and an input method that composes, replaces and ends.
- `window-size` checks the size, the px of displays with 1x and 2x, a dragged edge, closing, and calls after closing.
- `window-visible` checks a window with the focus: each click, turn of the wheel, key and shortcut comes once, and the display sets the pace of the frames.
- `window-frames` checks that frames come only while they are wanted, and that another thread can wake the window.
- `window-closed` checks that a closed window leaves no view, renderer or window of the system behind, and that the count notices each view or renderer that something keeps.

## How to get to it (user POV)

- Run `blood test pkg/host`. The windows stay hidden and never take the focus.
- Run `BREACT_RUN_VISIBLE_TESTS=1 blood test -k "a visible window" pkg/host` at a Mac whose screen is on and unlocked.

## Driving it with blood test

Preconditions:

- `EVIDENCE_DIR` is exported for the current `RUN_ID`.
- The machine is a Mac whose user is logged in, with the U.S. keyboard layout.

- **Hidden windows.** Run `mkdir -p "$EVIDENCE_DIR/window" && BLOOD_NO_VERDICT_CACHE=1 blood test --timeout 60 pkg/host > "$EVIDENCE_DIR/window/hidden.txt"`. The last line has `failed=0` and `refused=0`.
- **A visible window.** Run `BLOOD_NO_VERDICT_CACHE=1 BREACT_RUN_VISIBLE_TESTS=1 BREACT_PICTURE="$EVIDENCE_DIR/window/visible.png" blood test --timeout 60 -k "a visible window" pkg/host > "$EVIDENCE_DIR/window/visible.txt"`. The last line has `passed=1`. The picture has a blue button on light gray, and `visible.png.txt` says how many frames came and how long they took. A window is on the screen and has the focus for about three seconds, so do not type then. The macOS job of CI runs this too and keeps the picture.

## Gotchas

- Without `BREACT_RUN_VISIBLE_TESTS=1` the visible test ends at once and counts as passed.
- With a locked or sleeping screen the visible test fails, because macOS gives no window the focus and the display sends no frames. Do not wake or unlock it.
- With another keyboard layout the test of real keys fails and says so. Do not change the layout of the user.
- macOS drops events for a window without the focus, so in a hidden window the tests hand them on in its place. In the visible window, clicks and keys go the whole way. Known limit: the wheel takes the same queue, but its last step, from macOS to the view under the pointer, is not tested. A test can't make a wheel event that has a place in a window. Turn a real wheel over a list to check it. The same holds for the middle button and those after it.
- Linux and Windows have no window of ours yet. There most of these tests return at once and check nothing, and those of `pkg/host_ime_check` are skipped.
