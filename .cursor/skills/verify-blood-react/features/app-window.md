# An app in a window

The program `breact.app.main` runs the file of an app in a window of macOS. The user clicks in it, sees its answers, and closes it. Errors of the app go to standard error with their stack.

## Sub-features

- `app-window-start` opens the window with the first picture, and ends with 1 if the file can't be read, throws while it loads, or if the first picture can't be drawn.
- `app-window-clicks` counts in the first app, with the colors for hover and press.
- `app-window-entries` types entries, adds them with the button and with Enter, scrolls the list, and removes entries. The text can come from an input method, and from the clipboard with ⌘A, ⌘X and ⌘V.
- `app-window-clipboard` pastes what was cut or copied last, by the app or by another program, also if ⌘X and ⌘V come before JavaScript has answered.
- `app-window-output` writes what the app gives to `console`, and errors that come later, without ending.
- `app-window-size` gives the root the size of the window, also after it changed.
- `app-window-rest` wakes for timers, animation frames and the user, and for nothing else.
- `app-window-memory` opens and closes an app 500 times, and it leaves no more memory than empty windows do.
- `app-window-close` ends with 0 when the user closes the window, also while JavaScript runs in a loop.

## How to get to it (user POV)

Run `demos/first-app/build.sh`, then `blood build breact.app.main -o PROGRAM --release` and `PROGRAM demos/first-app/dist/app.js` on a Mac.

## Driving it with blood test

Preconditions:

- `EVIDENCE_DIR` is exported for the current `RUN_ID`.
- The machine is a Mac whose user is logged in.
- `demos/first-app/build.sh` has run, and then `node packages/cli/dist/packages/cli/src/main.js build demos/first-app/test/full-list.tsx --out demos/first-app/dist/full-list.js`.

- **The program without the first app.** Run `mkdir -p "$EVIDENCE_DIR/app" && BLOOD_NO_VERDICT_CACHE=1 blood test --timeout 60 pkg/app > "$EVIDENCE_DIR/app/tests.txt"`. The last line has `failed=0` and `refused=0`.
- **The first app.** Run `BLOOD_NO_VERDICT_CACHE=1 BREACT_FIRST_APP="$PWD/demos/first-app/dist/app.js" BREACT_FULL_LIST="$PWD/demos/first-app/dist/full-list.js" BREACT_PICTURES="$EVIDENCE_DIR/app" blood test --timeout 60 -k "the first app" pkg/app > "$EVIDENCE_DIR/app/first-app.txt"`. The last line has `passed=3`. `list-added.png` has three entries, `list-end.png` ends with entry 20, and in `list-removed.png` "Milk" is gone. The clipboard of the user stays as it is. The window stays hidden. With `BREACT_RUN_VISIBLE_TESTS=1` it is on the screen for some seconds.
- **Memory.** Run `BLOOD_NO_VERDICT_CACHE=1 BREACT_FIRST_APP="$PWD/demos/first-app/dist/app.js" blood test --timeout 60 "breact.app.opening and closing an app many times takes no more memory" > "$EVIDENCE_DIR/app/memory.txt"`. The last line has `passed=1`. Without `BREACT_FIRST_APP` the app draws nothing, so what stays of glyphs and pictures doesn't show.
- **The same as Chromium.** After that, run `node scripts/compare-window.mjs CHROMIUM "$EVIDENCE_DIR"/app/[1-5]-*.png` with the path of Chrome or Chromium. It compares ten pictures, at 1x and 2x: the start, a pressed button, a typed text, a scrolled list and a narrow window. The last line starts with `ok: 10 pictures`. The px under texts don't count.
- **The command.** Run `node packages/cli/test/start-on-mac.mjs`. It shows a window for a moment, so CI runs it. The last line starts with `ok`.
- **Exit codes.** Run the program without an argument, with a file that is not there, and with a file that has only `throw new Error('no')`. Each ends with 1 and a message on standard error. The last message has the name of the file and the line.

## Gotchas

- Without `BREACT_FIRST_APP` the tests of the first app end at once and count as passed. The one that takes the pictures for Chromium also needs `BREACT_FULL_LIST` and `BREACT_PICTURES`.
- When a wait of the first app fails, the message says whether the window was covered and had the focus, at the start of the wait and at its end. Around the clicks on Remove it also has the state right before the click and the inputs that came. A covered window draws nothing. A click needs a `press` and a `release`. A `cancel` or `leave` between them, or none of them, says that something outside the app took it.
- Known limit: a click goes to what is on the screen when its turn comes, and doesn't wait for React to answer the click before. Two clicks on Remove in the same instant remove one entry here. In Chrome 159 they removed two in 5 of 5 tries, as Chrome lays the list out again before the second click. A user can only see this while JavaScript is busy.
- While nobody can see the window, because it is minimized or covered or the screen is locked, it draws nothing and `requestAnimationFrame` waits. Timers and React go on. So a program started behind a locked screen draws one frame, and the rest once the screen is unlocked.
- Known limit: with no text in the clipboard, a ⌘V that comes before JavaScript has answered the ⌘X does nothing. What was cut is in the clipboard after that, so the next ⌘V pastes it.
- A color for selections that the user changes in the settings of the system shows after the next start of the app.
- Known limit: while the user drags an edge, the old picture stays at the top left, not stretched. The app gets its new size when the drag ends. [`native-bridge.md`](../../../../docs/architecture/native-bridge.md#8-the-program) has the reason and the fix.
- Other systems than macOS have no window yet. The program says so and ends with 1.
