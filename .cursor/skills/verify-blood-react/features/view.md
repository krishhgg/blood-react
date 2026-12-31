# View

Contributors can check what the host makes of a tree before it draws: the resolved style and the box of each node, the answers to measures, and what pointing, typing and scrolling do. [React app](./react-app.md) shows it in a window.

## Sub-features

- `view-values` sets each of the properties of layout, text and paint in a real commit and reads it back, also with `inherit`, `initial`, values that the contract does not know, and no value at all.
- `view-inherit` checks what children take: lengths from percentages, `line-height` as a number, `currentcolor`, `visibility` and the cursor.
- `view-changes` applies random commits, compares every style with one from nothing, and expects exactly the nodes that changed to be reported.
- `view-layout` checks boxes, texts and text fields of small trees in px, also after another size, font or scale and after a resync.
- `view-texts` finds the texts among strings, spans and boxes, also after a text changed while it was out of the tree.
- `view-layout-changes` applies random commits and sizes, also to spans in spans, and compares every measure and the scene with those of a layout from nothing.
- `view-pointer` sends moves, enter and leave, down and up to the node under the pointer, keeps moves with the pressed node or what is left around it while a button is down, and sets the cursor.
- `view-focus` moves the focus by click, Tab and Shift+Tab, with its events, also when the node goes away, is disabled or is hidden. Tab goes on from there, and scrolls to what gets the focus.
- `view-keys` sends keys, and waits for the answer of JavaScript if it may prevent one. A paste that waits behind a cut gets what was cut, unless somebody else wrote to the clipboard in between.
- `view-typing` types into fields without waiting for React: caret, selection by mouse and keys, compositions, copy, cut, paste and undo.
- `view-between` gives input after a commit and before its frame: into new, hidden, disabled and read-only fields, to nodes that are gone, and after a rebuild.
- `view-look` checks where the caret, the selection, the line below a composition and the placeholder are.
- `view-wheel` scrolls the text of a field or the scroller under the pointer, and shows its bars.
- `view-page` runs a small React app in `pkg/page` without a window: clicks, measures, animation frames, a hidden window, closing, and no work when nothing happens. It also types without a pause while React is slow, into fields that turn the text to upper case, keep only digits or five letters, or become empty with Enter.
- `view-page-races` lets a random React app and a random user work on one page, and compares the page after each turn with one that is made from the same tree without a past, for the size that the window has. React must also hear of each press, scroll and change of the focus, at the right node. What the user types, cuts and pastes is compared with a small model.

## How to get to it (user POV)

Run the tests from the checkout root. The [style contract](../../../../docs/architecture/style-contract.md) says what the values mean.

## Driving it with Blood

Preconditions: Use Blood 0.0.23. No packages and no GPU are needed.

- **All of it:** Run `BLOOD_NO_VERDICT_CACHE=1 blood test --timeout 60 pkg/view/`. Expect all tests to pass, with zero skips and refusals.
- **When a frame goes out:** Run `blood test --timeout 60 pkg/page/`. It checks the table of the clock, and a page whose JavaScript is played by the test: new sizes, a held font, a hidden page, a rejected commit, and a frame that takes long.
- **A React app:** Install React as in [Bridge recovery](./bridge-recovery.md), and run `node adapters/quickjs/run-page.mjs` in `packages/reconciler`. Expect `ok: react18 in a page` and `ok: react19 in a page`. It also clicks into a field, presses an arrow key and types a letter, and `onChange` must run once. A text that React sets meanwhile must stay. Add `--asan` or `--tsan` for a sanitizer.
- **Input against React:** `run-races.mjs` in [JavaScript thread](./javascript-thread.md) uses the real view in a third of its runs.
- **A random app and user:** Run `node adapters/quickjs/run-page-races.mjs` in `packages/reconciler`. Expect `ok: 400 seeds from 1` and how often each thing happened. Use `--seeds` for more, and `--asan` or `--tsan` for a sanitizer, with 40 seeds. A failure names the last inputs and the command that repeats it. A run that goes on for ever fails after 40 seconds, and one that hangs after 90. The tool stops after 10 failures. The threads meet as they like, so the same seed can need many tries, for example with `for i in $(seq 40)`.

## Gotchas

- With `--engine vm`, leave out the tests that are tagged `native` (`--skip-tag native`), because they need more memory than the VM allows.
- The text comes from a simple font of the tests, in which each letter is 8 px wide at 16 px. Real fonts need a Mac.
- The place of a `sticky` box is the one without scrolling, also in a measure.
- Style tables, `hover` and other conditions are not there yet. A node has only the values that `OP_SET_STYLE` gives it.
- The names of font families are not checked.
- [Native bridge](../../../../docs/architecture/native-bridge.md#limits) lists what works differently from a browser.
- `pkg/page_check` fails if nothing wakes its loop within 20 seconds, although the right picture comes then. So a failure can take that long.
- The random app uses the renderer of the tests, and not the one of `packages/core`. Its fields are left out of the comparison of typed text while React hides them in a `Suspense`, because React then puts the old text back.
