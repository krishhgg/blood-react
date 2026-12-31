# From a tree to a scene, and from the user to React

[`pkg/view`](../../pkg/view/src) turns the tree that React's commits build into the [scene](scene-and-paint.md) of a frame. It resolves styles, finds the texts, runs layout, and puts boxes and glyphs in the order in which CSS paints them. It also takes what the user does, and sends events to JavaScript. The [native bridge](native-bridge.md) says when a page calls it.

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

As in CSS, neighbours that are strings or inline spans are one text ([`text_nodes.blood`](../../pkg/view/src/text_nodes.blood)). Its first node stands for it in layout, and the others are no boxes. A span with a box in it that is displayed, at any depth, is a block itself. Such a box can also be another span, with `display: block` or out of the flow. In a flex or grid container a span is a box with a text of its own. All texts are shaped before layout asks, so none is pending. An `Input` or a `TextArea` has the size of an empty field in its font, whatever is typed.

## Scene

[`Maker`](../../pkg/view/src/scene.blood) goes over the tree once and finds where each box is, what cuts it off and in which list it is painted. A [second walk](../../pkg/view/src/paint_order.blood) goes over the lists in the order of [CSS 2, appendix E](https://drafts.csswg.org/css2/#elaborate-stacking-contexts). Neither recurses, so a deep tree is no problem.

- **What is far away** is left out with all that is in it. Around the visible part of a scroller the scene has a margin of 300 px, so it can be moved without a new one.
- **Scrolling** changes the origin of one group ([`bars.blood`](../../pkg/view/src/bars.blood)). `sticky` boxes move along until the next scene, and so do `fixed` ones in a group with an opacity.
- **Scroll bars** lie over the content, as on the Mac. They come right after the last thing that their box cuts off, as in Chromium, so what covers the box covers them too. So does what is in the box in the tree but not cut off by it, such as a `fixed` box, if it is painted later. Those of the page are over all.
- **Under a point** are boxes only. A text has a clear box for each of its parts, so a pointer finds the string there, and goes through a string that can't be hit.

## Measuring

`Boxes.rect_of` gives the border box of a node from the top left of the window, less what is scrolled. For a string or an inline span it is the box around its letters.

## One root

[`View`](../../pkg/view/src/view.blood) is all of this for one root, with what the user did to it. The host calls it and nothing below it:

| Call | Needs | Does |
| --- | --- | --- |
| `draw`, `measure` | the tree, lent by the lane | styles, layout, the scene |
| `take(input)` | the lane | finds the target in the last scene, and puts steps into a queue |
| `go_on` | the lane | sends as many steps as it can, and keeps the rest |
| `lay_out_fields` | nothing | lays out the text of fields that changed |

`Lane.lend_tree` takes a tree out of the lane, so that layout and drawing need no lock while JavaScript goes on. It neither copies nor allocates. A commit waits until `return_tree`. If the root closes meanwhile, the host gets the tree back and frees it.

## Events

**What a node may do now** comes from the tree with all its commits ([`usable.blood`](../../pkg/view/src/usable.blood)): whether it can have the focus, is only for reading, or is still there. The last scene only says where things are. So a commit counts from the next input on, also if no frame has shown it yet.

**The target** is what the *last scene* shows under the pointer, because the user aims at what is on the screen. It is a node ID with its generation, in the epoch of that scene. If the node is gone, the event goes to nobody.

**Nothing is lost and nothing overtakes.** Each input becomes steps in a queue ([`interaction.blood`](../../pkg/view/src/interaction.blood)). It stops where the lane has no room for an event, or where JavaScript may still prevent what a key does.

- **Moves:** only the newest one waits, and the next one goes out when JavaScript has read the last.
- **A paste** that waits behind a cut or a copy gets the text of that. The window read the clipboard when the paste came, which was too early. If somebody else wrote to the clipboard in between, the pastes after that keep their text, and the clipboard keeps its own. Only the window can know this, from the count of the clipboard, so it sends `ClipboardChanged`.
- **Hover** is computed again after each new frame and after the wheel too, because content can move under a pointer that rests.
- **A pressed node** gets the moves until all buttons are up. If it goes away, the next one around it that is still there gets them and hears of the end.
- **A field that no frame has shown** can have the focus already. What the user types into it waits for the frame.
- **A node that can no longer have the focus,** because it is disabled or hidden, takes no text any more. With the next frame it loses the focus and hears of it, as in Chromium. One that is shown again by then keeps it.
- **Focus** goes to the pressed node or the next one around it that can have it. Tab goes in the order of the tree and around at the end, from the focus or from where the user pressed last. If that node is gone, it goes on from its place. It selects all of an `Input` and keeps the caret of a `TextArea`.
- **The new focus** is scrolled to by the next scene ([`reveal.blood`](../../pkg/view/src/reveal.blood)), as in Chromium: to the middle if nothing of it showed, else no further than needed.
- **The wheel** scrolls the text of a field first, then the innermost box that can go on. A gesture stays with the box that it began in.

## Text fields

[`Fields`](../../pkg/view/src/fields.blood) has an [`Editor`](text-engine.md) for each field with the undo list and the composition. The text itself is in the tree. An edit is an event and `record_local_edit` in one step, so it is drawn without waiting for React. A new selection alone is an event too, but no new edit: its `edit_rev` stays, so what React had sent before still counts. A caret never stands inside of a character. If React stored one there, JavaScript hears with the next input where it is. What React stores wins over what the field had, also in the middle of a composition, which then ends. The input method is told of each composition that ends without it.

After a rebuild all nodes are other ones, also with the same IDs. The view then lets go of focus, hover, scroll offsets, editors and all steps that wait.

The caret, the selection and the line below a composition have the places and sizes of Chrome on the Mac ([`field_look.blood`](../../pkg/view/src/field_look.blood)). [Text on the Mac](coretext.md) compares them with it.

## The checks

- **Styles, texts, boxes and scenes** are changed by random commits, and must be the ones that the same tree gives from nothing. In half of the runs most nodes are spans in spans. The lists of what changed must name exactly that.
- **[`compare-scene.mjs`](../../scripts/compare-scene.mjs)** makes random pages with positioned boxes, `z-index`, opacity, `overflow`, scrolling and `sticky`, and asks which boxes are under 300 points, in their order. The answers must be the ones of Chromium's `elementsFromPoint`. Of a box with lines in it only the presence is compared, because Chromium names it where one of its lines is. 60 pages are recorded, so CI needs no browser.
- **Fixed cases** in [`pkg/view_check`](../../pkg/view_check/src/made_tests.blood) check what a point can't tell: where the content of a text is, groups, radii, scroll bars and what is left out.
- **Input** is checked on a real lane without JavaScript: the tests commit, draw, give input, and read what JavaScript would get, also with a lane that is full.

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
- **Fonts** need a `Shaper` of the system. Only the Mac has one. The tests here have one with letters of one width.
- **Selecting:** only text in fields can be selected and copied.
- **Compositions:** JavaScript gets their text as edits, and no events for their start and end.
- **A shortcut that JavaScript prevents** gives up a paste from the menu too, until the next key event, press or change of the window.
- **A key that JavaScript never answers,** although it could prevent it, holds all later input of the root. Meanwhile `text_target` says where the caret was before.
- **Scroll bars** can't be dragged. Where Tab scrolls to, the shift of `sticky` boxes does not count. Dragging past the edge of a field scrolls only while the pointer moves.
- **A text over 4 MiB** doesn't fit into a message, so an edit that makes one is refused.
