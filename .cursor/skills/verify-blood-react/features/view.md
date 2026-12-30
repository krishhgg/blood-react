# View

Contributors can check what the host makes of a tree before it draws: the resolved style of each node. No window shows it yet.

## Sub-features

- `view-values` sets each of the properties of layout, text and paint in a real commit and reads it back, also with `inherit`, `initial`, values that the contract does not know, and no value at all.
- `view-inherit` checks what children take: lengths from percentages, `line-height` as a number, `currentcolor`, `visibility` and the cursor.
- `view-changes` applies random commits, compares every style with one from nothing, and expects exactly the nodes that changed to be reported.

## How to get to it (user POV)

Run the tests from the checkout root. The [style contract](../../../../docs/architecture/style-contract.md) says what the values mean.

## Driving it with Blood

Preconditions: Use Blood 0.0.23. No packages and no GPU are needed.

- **Styles:** Run `BLOOD_NO_VERDICT_CACHE=1 blood test --timeout 60 pkg/view/`. Expect all tests to pass, with zero skips and refusals.

## Gotchas

- With `--engine vm`, the test with random commits needs more memory than the VM allows and is refused.
- Style tables, `hover` and other conditions are not there yet. A node has only the values that `OP_SET_STYLE` gives it.
- The names of font families are not checked.
