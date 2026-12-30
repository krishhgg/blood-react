# An app in a window

The program `breact.app.main` runs the file of an app in a window of macOS. The user clicks in it, sees its answers, and closes it. Errors of the app go to standard error with their stack.

## Sub-features

- `app-window-start` opens the window with the first picture, and ends with 1 if the file can't be read or throws while it loads.
- `app-window-clicks` counts in the first app, with the colors for hover and press.
- `app-window-entries` types entries, adds them with the button and with Enter, scrolls the list, and removes entries. The text can come from an input method, and from the clipboard with ⌘A, ⌘X and ⌘V.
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
- **The first app.** Run `BLOOD_NO_VERDICT_CACHE=1 BREACT_FIRST_APP="$PWD/demos/first-app/dist/app.js" BREACT_PICTURES="$EVIDENCE_DIR/app" blood test --timeout 60 -k "the first app" pkg/app > "$EVIDENCE_DIR/app/first-app.txt"`. The last line has `passed=1`. `1-start.png` shows the title, the counter at 0 and an empty list, and in `2-pressed.png` the button `+` is darker. `3-typed.png` has "Eggs" in the field and "Milk" in the list, `4-added.png` has three entries, `5-scrolled.png` ends with entry 20, and in `6-removed.png` "Milk" is gone. The clipboard of the user stays as it is. The window stays hidden. With `BREACT_RUN_VISIBLE_TESTS=1` it is on the screen for some seconds.
- **The command.** Run `node packages/cli/test/start-on-mac.mjs`. It shows a window for a moment, so CI runs it. The last line starts with `ok`.
- **Exit codes.** Run the program without an argument, with a file that is not there, and with a file that has only `throw new Error('no')`. Each ends with 1 and a message on standard error. The last message has the name of the file and the line.

## Gotchas

- Without `BREACT_FIRST_APP` the test of the first app ends at once and counts as passed.
- Two clicks on Remove in the same instant hit the same entry: the window moves the rows once React has answered.
- A color for selections that the user changes in the settings of the system shows after the next start of the app.
- Known limit: while the user drags an edge, the old picture stays at the top left, not stretched. The app gets its new size when the drag ends. [`native-bridge.md`](../../../../docs/architecture/native-bridge.md#8-what-stays-of-pkghost-and-the-renderer) has the reason and the fix.
- Other systems than macOS have no window yet. The program says so and ends with 1.
