# Layout engine

**Status: design, with a first part built.** [`pkg/layout`](../../pkg/layout/src/style.blood) says what layout reads and has the arithmetic of sizes. There is no engine yet. The end of this page lists [what is missing](#what-is-missing). Nothing calls it but tests.

The [style contract](style-contract.md) says which properties exist. What they mean is in the CSS specifications: [Flexbox](https://drafts.csswg.org/css-flexbox-1/), [Grid](https://drafts.csswg.org/css-grid-2/), [Box Alignment](https://drafts.csswg.org/css-align-3/) and [Sizing](https://drafts.csswg.org/css-sizing-3/). This page only says how the engine gets there.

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

**`vw` and `vh`** stay in `Style`, as the contract asks. They are not built yet, and the test driver refuses them.

## How it is checked

- [`layout-pages.mjs`](../../scripts/layout-pages.mjs) defines test pages as data and makes random ones from seeds. [`layout-chromium.mjs`](../../scripts/layout-chromium.mjs) asks Chromium for the boxes and records them in [`chromium.json`](../../layout/v1/chromium.json). All characters of its font are equally wide. The engine will be compared with that.
- What the engine cannot do is refused by [`css.blood`](../../pkg/layout_check/src/css.blood) with its name.

## What is missing

In this order: the engine, text, flex containers, laying out again only what changed, rows of inline boxes, images, grids, the connection to the retained tree and to resolved styles, boxes outside of the flow and full grid tracks. Until then the test driver refuses what a style cannot do yet by its name.
