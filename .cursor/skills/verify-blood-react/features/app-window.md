# An app in a window

The program `breact.app.main` runs the file of an app in a window of macOS. The user clicks in it, sees its answers, and closes it. Errors of the app go to standard error with their stack.

## Sub-features

- `app-window-start` opens the window with the first picture, and ends with 1 if the file can't be read or throws while it loads.
- `app-window-clicks` counts in the first app, with the colors for hover and press.
- `app-window-output` writes what the app gives to `console`, and errors that come later, without ending.
- `app-window-size` gives the root the size of the window, also after it changed.
- `app-window-rest` wakes for timers, animation frames and the user, and for nothing else.
- `app-window-memory` opens and closes an app 40 times without leaving memory.
- `app-window-close` ends with 0 when the user closes the window, also while JavaScript runs in a loop.

## How to get to it (user POV)

Run `demos/first-app/build.sh`, then `blood build breact.app.main -o PROGRAM --release` and `PROGRAM demos/first-app/dist/app.js` on a Mac.

## Driving it with blood test

Preconditions:

- `EVIDENCE_DIR` is exported for the current `RUN_ID`.
- The machine is a Mac whose user is logged in.
- `demos/first-app/build.sh` has run.

- **The program without the first app.** Run `mkdir -p "$EVIDENCE_DIR/app" && BLOOD_NO_VERDICT_CACHE=1 blood test --timeout 60 pkg/app > "$EVIDENCE_DIR/app/tests.txt"`. The last line has `failed=0` and `refused=0`.
- **The first app.** Run `BLOOD_NO_VERDICT_CACHE=1 BREACT_FIRST_APP="$PWD/demos/first-app/dist/app.js" BREACT_PICTURES="$EVIDENCE_DIR/app" blood test --timeout 60 -k "the first app" pkg/app > "$EVIDENCE_DIR/app/first-app.txt"`. The last line has `passed=1`. `1-start.png` shows the title, the counter at 0 and an empty list, and in `2-pressed.png` the button `+` is darker. The window stays hidden. With `BREACT_RUN_VISIBLE_TESTS=1` it is on the screen for a second.
- **Exit codes.** Run the program without an argument, with a file that is not there, and with a file that has only `throw new Error('no')`. Each ends with 1 and a message on standard error. The last message has the name of the file and the line.

## Gotchas

- Without `BREACT_FIRST_APP` the test of the first app ends at once and counts as passed.
- Text fields can't be typed into yet. So adding, removing and scrolling entries are not checked.
- Known limit: while the user drags an edge, the old picture stays at the top left, not stretched. The app gets its new size when the drag ends. [`native-bridge.md`](../../../../docs/architecture/native-bridge.md#8-what-stays-of-pkghost-and-the-renderer) has the reason and the fix.
- Other systems than macOS have no window yet. The program says so and ends with 1.
