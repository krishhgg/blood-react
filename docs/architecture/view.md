# From a tree to a scene

[`pkg/view`](../../pkg/view/src) turns the tree that React's commits build into the [scene](scene-and-paint.md) of a frame. It resolves styles, finds the texts, runs layout, and puts boxes and glyphs in the order in which CSS paints them. No window calls it yet.

```text
Tree (pkg/core) ── changes ──▶ Styles ──▶ Texts ──▶ Layout (pkg/layout) ──▶ Maker ──▶ Scene (pkg/scene)
                               └──────────── Boxes ────────────┘
```

`Boxes.update` does all but the last step. It only does again what changed. The scene is made from nothing each time, because that costs little for what fits in a window, and a list that is patched can be wrong.

## What changed

The tree notes each position that a commit or a typed text changed, once, from the undo journal of the commit ([`tree_changes.blood`](../../pkg/core/src/tree_changes.blood)). A commit that is rolled back notes nothing, and noting can't fail for lack of memory. The host clears the notes when it has used them.

| Note | Styles | Texts | Layout |
| --- | --- | --- | --- |
| `CHANGED_NODE`, a new node | from nothing | from nothing | `forget` |
| `CHANGED_PLACE`, one that was moved or taken out | again when it is in the tree, for what it inherits | its containers | `forget`, if its parent is another one |
| `CHANGED_CHILDREN`, at the old and at the new parent | | its texts | `mark_content` |
| `CHANGED_CONTENT` | again | again, if it is a string | |

Styles and texts have lists of their own of what became another one, and layout gets those as `mark_style` and `mark_content`. A new color is in neither, as it moves nothing.

After a resync, or with another font or scale, nothing is kept.

## Styles

[`Styles`](../../pkg/view/src/styles.blood) has the values that count for each node: its own, what it inherits, and initial ones, as the [style contract](style-contract.md) says. A node is done again if it changed, or if something that it inherits did. Borders are whole device px here already, because layout needs their widths.

## Texts

As in CSS, neighbours that are strings or inline spans are one text ([`text_nodes.blood`](../../pkg/view/src/text_nodes.blood)). Its first node stands for it in layout, and the others are no boxes. A span with a box in it that is displayed, at any depth, is a block itself. Such a box can also be another span, with `display: block` or out of the flow. In a flex or grid container a span is a box with a text of its own. All texts are shaped before layout asks, so none is pending. An `Input` or a `TextArea` has the size of an empty field in its font. What is typed is not there yet.

## Scene

[`Maker`](../../pkg/view/src/scene.blood) goes over the tree once and finds where each box is, what cuts it off and in which list it is painted. A [second walk](../../pkg/view/src/paint_order.blood) goes over the lists in the order of [CSS 2, appendix E](https://drafts.csswg.org/css2/#elaborate-stacking-contexts). Neither recurses, so a deep tree is no problem.

- **What is far away** is left out with all that is in it. Around the visible part of a scroller the scene has a margin of 300 px, so it can be moved without a new one.
- **Scrolling** changes the origin of one group ([`bars.blood`](../../pkg/view/src/bars.blood)). `sticky` boxes move along until the next scene, and so do `fixed` ones in a group with an opacity.
- **Scroll bars** lie over the content, as on the Mac. They come right after the last thing that their box cuts off, as in Chromium, so what covers the box covers them too. So does what is in the box in the tree but not cut off by it, such as a `fixed` box, if it is painted later. Those of the page are over all.
- **Under a point** are boxes only. A text has a clear box for each of its parts, so a pointer finds the string there, and goes through a string that can't be hit.

## Measuring

`Boxes.rect_of` gives the border box of a node from the top left of the window, less what is scrolled. For a string or an inline span it is the box around its letters.

## The checks

- **Styles, texts, boxes and scenes** are changed by random commits, and must be the ones that the same tree gives from nothing. In half of the runs most nodes are spans in spans. The lists of what changed must name exactly that.
- **[`compare-scene.mjs`](../../scripts/compare-scene.mjs)** makes random pages with positioned boxes, `z-index`, opacity, `overflow`, scrolling and `sticky`, and asks which boxes are under 300 points, in their order. The answers must be the ones of Chromium's `elementsFromPoint`. Of a box with lines in it only the presence is compared, because Chromium names it where one of its lines is. 60 pages are recorded, so CI needs no browser.
- **Fixed cases** in [`pkg/view_check`](../../pkg/view_check/src/made_tests.blood) check what a point can't tell: where the content of a text is, groups, radii, scroll bars and what is left out.

## Limits

- **Styles** come only from `OP_SET_STYLE`. Style tables, `hover` and other conditions are missing.
- **Inline spans** have no background, border or padding of their own, and no boxes or pictures between their letters.
- **A box in a group with an opacity,** whose containing block is outside of it, is cut off by a scroller between the two. In CSS it is not. `compare-scene.mjs` leaves such pages out.
- **Round corners are circles.** A percentage of a box that is not square takes the shorter side. If only one axis clips, the clip has no round corners.
- **Where a box scrolls on one axis and clips on the other,** a row takes its bottom edge as baseline. In Chromium only a box that scrolls down does that. For `sticky` boxes in it, see the [layout engine](layout-engine.md#sticky-boxes).
- **An empty `relative` box** counts for how far one can scroll only where it is moved to. In Chromium its place without the insets counts too.
- **Images** are empty boxes.
- **`order`** for flex items is not in the wire format.
- **A box that is entirely left of the page** still counts for how far one can scroll down.
- **The shift of a `sticky` box** is not in the answer to a measure.
- **Fonts** need a `Shaper` of the system, which no system has yet. The tests have one with letters of one width.
