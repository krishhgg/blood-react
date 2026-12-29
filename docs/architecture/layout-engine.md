# Layout engine

**Status: design, with a first part built.** [`pkg/layout`](../../pkg/layout/src/engine.blood) lays out blocks without text. The end of this page lists [what is missing](#what-is-missing). Nothing calls it but tests.

The [style contract](style-contract.md) says which properties exist. What they mean is in the CSS specifications: [Flexbox](https://drafts.csswg.org/css-flexbox-1/), [Grid](https://drafts.csswg.org/css-grid-2/), [Box Alignment](https://drafts.csswg.org/css-align-3/) and [Sizing](https://drafts.csswg.org/css-sizing-3/). This page only says how the engine gets there.

## The idea

A node never decides its own size. Its parent asks it questions, and there are only three:

| Question | Answer |
| --- | --- |
| `Widths` | The smallest and the largest useful width of the content |
| `Height(width)` | The height that the content gives at this width |
| `Place(width, height)` | Places the children. The height |

An answer depends on nothing but the question, the style of the node and what is below it. Each node keeps its widths and two more answers. Everything else on this page follows from this:

- **Speed:** An answer is looked up instead of computed again, so nesting does not multiply the work.
- **No recursion:** Questions that wait for others are a list, not a call stack.

The height in `Place` says how percentages of children see it: `Content` (from the content), `Definite` or `Loose`. `Loose` is a height that was set, for example by `min-height`, while percentages of children still see an unknown one. If a padding has a percentage, the width comes with the width that the percentage refers to.

## How a question is answered

`Layout.run` puts `Place` of the root on a list of tasks. To work on the last task, a node goes over its children and looks for their answers. If some are missing, it puts those questions on the list and stops. When they are answered, the node starts again from the beginning. When nothing is missing, it stores its answer.

Starting again sounds wasteful, but it is bounded. A container asks in at most three steps: widths, heights at the final widths, and places. So it starts at most four times, and each start is one pass over its children. A container keeps no state between starts, so there is none that could be wrong.

## Numbers

All lengths are thousandths of a CSS px. Lengths that are stored are `i32`, as the contract says. Arithmetic is `i64`. There are no floats. Tests check that native and VM give the same bits. Wasm has not been tried yet.

CSS needs fractions in few places:

- **Percentages** are cut toward zero, as the contract says.

**The largest length** is 2,147,483 px, 15 times less than in Chromium, because the contract stores `i32`. A list that scrolls with one high spacer, as many libraries do, ends at 67,000 rows of 32px. Our own virtual list must not use such a spacer. It has to place its rows relative to the part that is visible.

**Device pixels:** Layout does not round. Painting adds the offsets up to the window, multiplies with the scale and rounds each *edge* to the nearest device pixel. Boxes that touch then still touch, and a size can differ by one pixel depending on its place. Rounding inside of layout would change where lines break when the window moves to another screen. Border widths are the exception. The contract asks for whole device pixels, so they are rounded when a style is resolved, and count as part of the box.

## The border to styles and to the tree

Layout reads everything through one trait, [`Source`](../../pkg/layout/src/style.blood):

```text
count, parent, first_child, next    the tree, by position
style(at) -> view Style             the resolved style
```

`Style` has the values that count, after layers, inheritance, `inherit` and `initial`. It has only what layout needs. It keeps `auto`, percentages and content sizes, because only layout can resolve those. A node hidden by `OP_SET_HIDDEN` has `display: none`. How style tables look and who resolves them can change without a change here. The step before can keep a `Style` for each node, or share one between all nodes with the same table entry, because `style` returns a view.

The engine copies nothing from the tree and does not change it. Its own data is a list of cells beside it, one for each position. `pkg/core` has to add functions that read the links at a position.

**What `rect` means:** the border box, relative to the border box of the parent. It contains padding, border and later the offset of `position: relative`. It does not contain margins, scroll offsets, the shift of `sticky` or transforms. Whoever needs a place in the window, such as `measure()` in JavaScript, adds up the way to the root with those.

**`vw` and `vh`** stay in `Style`, as the contract asks. They are not built yet, and the test driver refuses them.

## Memory and the stack

Nothing calls itself. The list of tasks is on the heap and has at most the open questions of one path with its siblings.

Blood 0.0.23 ends the process if memory runs out. Layout takes memory in these places:

| List | Grows with | When |
| --- | --- | --- |
| Cells | Positions in the tree | At the start of `run` |
| Tasks | Open questions | In `run` |

All of them stay allocated between runs. If the host must not fail in the middle of a run, it can only reserve cells before it. The list of tasks has no useful bound that is smaller than the number of nodes.

## How it is checked

- [`layout-pages.mjs`](../../scripts/layout-pages.mjs) defines test pages as data and makes random ones from seeds. [`layout-chromium.mjs`](../../scripts/layout-chromium.mjs) asks Chromium for the boxes and records them in [`chromium.json`](../../layout/v1/chromium.json). All characters of its font are equally wide. The engine will be compared with that.
- What the engine cannot do is refused by [`css.blood`](../../pkg/layout_check/src/css.blood) with its name.

## Rejected

- **Recursion**, as in Yoga and Taffy: a deep tree ends the process.
- **Tasks that remember where they stopped** instead of starting again: saves at most three passes over the children, but each algorithm becomes a state machine, and grid has more steps than flex.

## What is missing

In this order: text, flex containers, laying out again only what changed, rows of inline boxes, images, grids, the connection to the retained tree and to resolved styles, boxes outside of the flow and full grid tracks. Until then the test driver refuses what a style cannot do yet by its name.
