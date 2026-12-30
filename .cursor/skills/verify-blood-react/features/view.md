# View

Contributors can check what the host makes of a tree before it draws: the resolved style and the box of each node, the answers to measures, and what pointing, typing and scrolling do. [React app](./react-app.md) shows it in a window.

## Sub-features

- `view-values` sets each of the properties of layout, text and paint in a real commit and reads it back, also with `inherit`, `initial`, values that the contract does not know, and no value at all.
- `view-inherit` checks what children take: lengths from percentages, `line-height` as a number, `currentcolor`, `visibility` and the cursor.
- `view-changes` applies random commits, compares every style with one from nothing, and expects exactly the nodes that changed to be reported.
- `view-layout` checks boxes, texts and text fields of small trees in px, also after another size, font or scale and after a resync.
- `view-layout-changes` applies random commits and sizes, and compares every measure with one of a layout from nothing.
- `view-pointer` sends moves, enter and leave, down, up and click to the node under the pointer, keeps them there while a button is down, and sets the cursor.
- `view-focus` moves the focus by click, Tab and Shift+Tab, with its events, also when the node goes away. Tab goes on from there, and scrolls to what gets the focus.
- `view-keys` sends keys, and waits for the answer of JavaScript if it may prevent one.
- `view-typing` types into fields without waiting for React: caret, selection by mouse and keys, compositions, copy, cut, paste and undo.
- `view-look` checks where the caret, the selection, the line below a composition and the placeholder are.
- `view-wheel` scrolls the text of a field or the scroller under the pointer, and shows its bars.
- `view-page` runs a small React app in `pkg/page` without a window: clicks, measures, animation frames, a hidden window, closing, and no work when nothing happens. It also types without a pause while React is slow, into fields that turn the text to upper case, keep only digits or five letters, or become empty with Enter.
- `view-page-races` lets a random React app and a random user work on one page, and compares the page after each turn with one that is made from the same tree without a past.

## How to get to it (user POV)

Run the tests from the checkout root. The [style contract](../../../../docs/architecture/style-contract.md) says what the values mean.

## Driving it with Blood

Preconditions: Use Blood 0.0.23. No packages and no GPU are needed.

- **All of it:** Run `BLOOD_NO_VERDICT_CACHE=1 blood test --timeout 60 pkg/view/`. Expect all tests to pass, with zero skips and refusals.
- **When a frame goes out:** Run `blood test --timeout 60 pkg/page/`. It is a table of cases without a window.
- **A React app:** Install React as in [Bridge recovery](./bridge-recovery.md), and run `node adapters/quickjs/run-page.mjs` in `packages/reconciler`. Expect `ok: react18 in a page` and `ok: react19 in a page`. Add `--asan` for the address sanitizer.
- **Input against React:** `run-races.mjs` in [JavaScript thread](./javascript-thread.md) uses the real view in a third of its runs.
- **Random runs of a whole page:** Run `node adapters/quickjs/run-page-races.mjs` there. An app with fields, scrollers, spans, components that measure and Suspense changes at random, while a user points, types, composes, scrolls and uses Tab. Expect `ok: 400 seeds from 1` and how often each thing happened. None may be 0. It takes about a minute. The threads meet as they like, so repeat a failure a few times with the command that it prints. Known until layout is fixed, in about 1 of 450 seeds: a string in a span that keeps an old rectangle (`the box … is at`), and a group for something out of sight (`the scene has … groups`). That is why CI does not run it yet.

- **A random app and user:** Run `node adapters/quickjs/run-page-races.mjs` in `packages/reconciler`. Expect `ok: 400 seeds from 1` and how often each thing happened. Use `--seeds` for more, and `--asan` or `--tsan` for a sanitizer, with 40 seeds. A failure names the last inputs and the command that repeats it. The threads meet as they like, so the same seed can need many tries, for example with `for i in $(seq 40)`.

## Gotchas

- With `--engine vm`, leave out the tests that are tagged `native` (`--skip-tag native`), because they need more memory than the VM allows.
- The text comes from a simple font of the tests, in which each letter is 8 px wide at 16 px. Real fonts need a Mac.
- The place of a `sticky` box is the one without scrolling, also in a measure.
- Style tables, `hover` and other conditions are not there yet. A node has only the values that `OP_SET_STYLE` gives it.
- The names of font families are not checked.
- [Native bridge](../../../../docs/architecture/native-bridge.md#limits) lists what works differently from a browser.
- The random app uses the renderer of the tests, and not the one of `packages/core`. Its fields are left out of the comparison of typed text while React hides them in a `Suspense`, because React then puts the old text back.
- `pkg/page_check` fails if nothing wakes its loop within 20 seconds, although the right picture comes then. So a failure can take that long.
