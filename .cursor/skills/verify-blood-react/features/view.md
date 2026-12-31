# View

Contributors can check what the host makes of a tree before it draws: the resolved style and the box of each node, and the answers to measures. No window shows it yet.

## Sub-features

- `view-values` sets each of the properties of layout, text and paint in a real commit and reads it back, also with `inherit`, `initial`, values that the contract does not know, and no value at all.
- `view-inherit` checks what children take: lengths from percentages, `line-height` as a number, `currentcolor`, `visibility` and the cursor.
- `view-changes` applies random commits, compares every style with one from nothing, and expects exactly the nodes that changed to be reported.
- `view-layout` checks boxes, texts and text fields of small trees in px, also after another size, font or scale and after a resync.
- `view-texts` finds the texts among strings, spans and boxes, also after a text changed while it was out of the tree.
- `view-layout-changes` applies random commits and sizes, also to spans in spans, and compares every measure and the scene with those of a layout from nothing.

## How to get to it (user POV)

Run the tests from the checkout root. The [style contract](../../../../docs/architecture/style-contract.md) says what the values mean.

## Driving it with Blood

Preconditions: Use Blood 0.0.23. No packages and no GPU are needed.

- **All of it:** Run `BLOOD_NO_VERDICT_CACHE=1 blood test --timeout 60 pkg/view/`. Expect all tests to pass, with zero skips and refusals.

## Gotchas

- With `--engine vm`, leave out the tests with random commits (`--skip-tag native`), because they need more memory than the VM allows.
- The text comes from a simple font of the tests, in which each letter is 8 px wide at 16 px. Real fonts need a Mac.
- The place of a `sticky` box is the one without scrolling, also in a measure.
- Style tables, `hover` and other conditions are not there yet. A node has only the values that `OP_SET_STYLE` gives it.
- The names of font families are not checked.
