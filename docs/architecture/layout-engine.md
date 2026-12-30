# Layout engine

**Status: design, with a first part built.** [`pkg/layout`](../../pkg/layout/src/engine.blood) lays out blocks and flex containers, with text that may be pending. The end of this page lists [what is missing](#what-is-missing). Nothing calls it but tests.

The [style contract](style-contract.md) says which properties exist. What they mean is in the CSS specifications: [Flexbox](https://drafts.csswg.org/css-flexbox-1/), [Grid](https://drafts.csswg.org/css-grid-2/), [Box Alignment](https://drafts.csswg.org/css-align-3/) and [Sizing](https://drafts.csswg.org/css-sizing-3/). This page only says how the engine gets there.

## The idea

A node never decides its own size. Its parent asks it questions, and there are only three:

| Question | Answer |
| --- | --- |
| `Widths` | The smallest and the largest useful width of the content |
| `Height(width)` | The height that the content gives at this width |
| `Place(width, height)` | Places the children. The height and the baselines |

An answer depends on nothing but the question, the style of the node and what is below it. Each node keeps its widths and two more answers. Everything else on this page follows from this:

- **Speed:** An answer is looked up instead of computed again, so nesting does not multiply the work.
- **Pending text:** Answers from a run that had to stop are good in the next one.
- **No recursion:** Questions that wait for others are a list, not a call stack.

The height in `Place` says how percentages of children see it: `Content` (from the content), `Definite` or `Loose`. `Loose` is a height that was set, for example by `min-height`, while percentages of children still see an unknown one. If a padding has a percentage, the width comes with the width that the percentage refers to.

## How a question is answered

`Layout.run` puts `Place` of the root on a list of tasks. To work on the last task, a node goes over its children and looks for their answers. If some are missing, it puts those questions on the list and stops. When they are answered, the node starts again from the beginning. When nothing is missing, it stores its answer.

Starting again sounds wasteful, but it is bounded. A flex container asks in at most four steps: widths, heights at the final widths, baselines, and places. So it starts at most five times, and each start is one pass over its children. A container keeps no state between starts, so there is none that could be wrong.

A flex container follows the steps of Flexbox 9 in their order, in [`flex.blood`](../../pkg/layout/src/flex.blood) and [`flex_space.blood`](../../pkg/layout/src/flex_space.blood). A row asks `Widths`, finds the main sizes, then asks `Height`, then `Place` with the stretched heights. A column asks `Height` at the final widths and then `Place`.

### Baselines

`Place` answers with two baselines:

- **The first and the last one** are for `baseline` and `last baseline` of a flex container around the box. A flex container takes them from the first and the last line that one sees. In a row, items that are aligned at a baseline come before the others there. In a column, a baseline is the left border edge of an item.

A box without a baseline stands on its bottom border edge.

### Text with room

`align-content` moves the lines of a text that is lower than its box, and its baselines, as it moves the children of a block. The measured answer stays the same, so the parent adds the shift. The box does not say where the lines are: whoever paints them has to add the padding and this shift. There is no public call for that yet.

## Numbers

All lengths are thousandths of a CSS px. Lengths that are stored are `i32`, as the contract says. Arithmetic is `i64`. There are no floats. Tests check that native and VM give the same bits. Wasm has not been tried yet.

CSS needs fractions in few places:

- **Flex factors** are rounded to 1/2^20 and are at most 2^22. This happens once, where a style is resolved. A factor of 0.001 is therefore off by up to 0.05%, and one below 0.0000005 counts as 0.
- **Shares of free space** come from running totals: item *n* gets `space * sum(1..n) / total` minus what came before. The shares differ by at most one thousandth and add up to the space exactly, so a row of `flex-1` items never leaves a gap.
- **Shrinking** multiplies factor and size, which can take 73 bits. A weight keeps 42 of them, counted from the largest one in the line. What is lost is less than a millionth of a millionth of the space for each item.
- **Precision of shares:** Sums of factors or weights are cut to 31 bits before the division. So a share is off by at most two thousandths of a px, plus a billionth of the space that is shared. Only the second part can be seen, and only if items are far too large: 1,000 items of 99,999px in 100,000px are 100,000,000px too wide, so each gets its 100px to within 0.1px.
- **Percentages** are cut toward zero, as the contract says. A result that is larger than the largest length becomes that one.

Chromium counts in 1/64 px and cuts each length to that. Up to 0.02 px of difference are therefore normal.

**Line breaks** are the one place where such a difference is visible: three items of 33.34px fit in 100px in Chromium, because each counts as 33.328px. So for this decision alone, `find_lines` cuts sizes, margins and gaps to 1/64 px too. What fits exactly never breaks. In a sweep of 8,612 rows whose items nearly fill them, with sizes in px and percent, gaps and margins, 15 break elsewhere than in Chromium 159 and 161. Without the cut it was 1,202. The rest are percentages that lost their last digits before. For text, `measure` has to do what Chromium does: a line fits if its length, rounded up to 1/64 px, is at most 1/64 px longer than the width, cut to 1/64 px. Otherwise a text of 40px breaks in 30% of a third of 400px, which is 39.999px here.

**The largest length** is 2,147,483 px, 15 times less than in Chromium, because the contract stores `i32`. A list that scrolls with one high spacer, as many libraries do, ends at 67,000 rows of 32px. Our own virtual list must not use such a spacer. It has to place its rows relative to the part that is visible.

**Device pixels:** Layout does not round. Painting adds the offsets up to the window, multiplies with the scale and rounds each *edge* to the nearest device pixel. Boxes that touch then still touch, and a size can differ by one pixel depending on its place. Rounding inside of layout would change where lines break when the window moves to another screen. Border widths are the exception. The contract asks for whole device pixels, so they are rounded when a style is resolved, and count as part of the box.

## The border to styles and to the tree

Layout reads everything through one trait, [`Source`](../../pkg/layout/src/style.blood):

```text
count, parent, first_child, next    the tree, by position
style(at) -> view Style             the resolved style
kind(at), measure(at, space)        text
```

`Style` has the values that count, after layers, inheritance, `inherit` and `initial`. It has only what layout needs. It keeps `auto`, percentages and content sizes, because only layout can resolve those. A node hidden by `OP_SET_HIDDEN` has `display: none`. How style tables look and who resolves them can change without a change here. The step before can keep a `Style` for each node, or share one between all nodes with the same table entry, because `style` returns a view.

The engine copies nothing from the tree and does not change it. Its own data is a list of cells beside it, one for each position. `pkg/core` has to add functions that read the links, the kind, the flags and the text at a position.

**What is in the tree.** A text node and its spans are one thing for layout. Fragments and portals have no box: `Source` shows the children of a fragment as children of the node above, and those of a portal as children of its target.

**What `rect` means:** the border box, relative to the border box of the parent. It contains padding, border and later the offset of `position: relative`. It does not contain margins, scroll offsets, the shift of `sticky` or transforms. Whoever needs a place in the window, such as `measure()` in JavaScript, adds up the way to the root with those.

**`vw` and `vh`** are not built yet. The contract asks to keep them in the resolved style. The test driver refuses them.

## Pending text

`measure` returns `Ready` with a size and the baselines of the first and the last line, or `Pending`. In a browser JavaScript measures text, and the answer comes later.

A node whose text is pending has no answer in this run. The nodes that wait for it don't either, but their other children are still asked. From the first pending text on, nodes also ask what they would ask only later or not at all, such as the widths in an item with a fixed width. So one run asks for most of the text, and the host can send the questions together. This adds about 11% more questions, and none if all text is ready. The run returns `Pending`. When the answers are there, the owner calls `run` again.

From nothing, most pages take at most three runs: one for the widths, one for the lines, and one that finishes. Of 20,000 random pages of blocks and flex containers, 1,506 take four runs, 110 take five and 6 take six. A run is added where text was not asked for early: a box of fixed width inside another box does not ask for the widths of its content if no text was pending before. There is no proof of a largest number, so the limit below is needed.

Wire V1 allows six rounds of questions (`MAX_TEXT_MEASURE_ROUNDS`), which is seven runs, and asks for a fallback after that. The engine needs nothing special for it: after the sixth round, `measure` returns `Ready` with an estimate instead of `Pending`, and the run finishes.

Until a run returns `Done`, the boxes are a mix of old and new. The owner keeps painting the last frame.

## Memory and the stack

Nothing calls itself. The list of tasks is on the heap and has at most the open questions of one path with its siblings.

Blood 0.0.23 ends the process if memory runs out. Layout takes memory in these places:

| List | Grows with | When |
| --- | --- | --- |
| Cells | Positions in the tree | At the start of `run` |
| Tasks | Open questions | In `run` |
| Items and lines | Children of the largest flex container | In `run` |

All of them stay allocated between runs. The host cannot reserve them before a run: there is no public call for it yet. The list of tasks has no useful bound that is smaller than the number of nodes.

## Where browsers differ from the drafts

Where Chromium and Firefox agree with each other but not with the drafts, we do what they do, because pages are written for browsers. So far this is about flex items:

- **Padding and `flex-basis: 0`:** An item starts from no less than its padding and border, in rows and columns. In a row of 300px, `flex: 1 1 0` with a padding of 50px on both sides beside `flex: 1 1 0` gives 200px and 100px. Flexbox 9.2 would give 150px and 150px.
- **The width that a row takes from its items:** An item adds what it would add to a block: its `width` if it has one, else its content, within its limits. There is one exception. If its basis is a length, and it can't grow or shrink from there to that width, it adds the basis within its limits. `width` is the basis if `flex-basis` is `auto`. Any other basis, such as a percentage or `content`, changes nothing.
- **The smallest width of a row that wraps** does not have this exception.

The exception was found by asking Chromium 159 and 161 for about 41,000 combinations of sizes, limits and flex properties. The rule gives the same width for all of them. Firefox ignores the basis there in some cases. Where the two differ, we follow the draft, or Chromium if the draft leaves a choice. They also differ here:

- **Content keywords in `min-height` and `max-height`:** Here `min-content`, `max-content` and `fit-content` mean the height that the content gives at this width, before any limit. Firefox 162 ignores them. Chromium finds the height in another way in some cases. With `height:100px; min-height:min-content`, a child of 30px and one of `height:50%` with 150px inside, we get 180px, because the percentage has no height to refer to, and Chromium gets 100px. A flex container with `height:200px; max-height:max-content` around one line of text becomes 20px high here and 200px in Chromium.
- **A line with both `baseline` and `last baseline` items in a container with `wrap-reverse`:** As the first baseline of the container, Chromium takes the one of the `last baseline` items, and Firefox the one of the others. The draft does not say which.

## How it is checked

- [`layout-pages.mjs`](../../scripts/layout-pages.mjs) defines test pages as data and makes random ones from seeds. [`layout-chromium.mjs`](../../scripts/layout-chromium.mjs) asks Chromium for the boxes and records them in [`chromium.json`](../../layout/v1/chromium.json). All characters of its font are equally wide, and [`page.blood`](../../pkg/layout_check/src/page.blood) measures text the same way.
- [`compare-layout.mjs`](../../scripts/compare-layout.mjs) compares `pkg/layout` with the record. All boxes agree within 0.02 px. With `--chromium` it compares more random pages with a live browser, within 0.1 px, and counts the ones that need it.
- For each page the program also lays out the page with delayed text. The boxes must be the same.
- The boxes of the cases are also a Blood fixture. Tests compare them exactly, on native and in the VM.
- What the engine cannot do is refused by [`css.blood`](../../pkg/layout_check/src/css.blood) with its name. A recorded page that is refused fails. Random ones are counted by name.

## Rejected

- **Recursion**, as in Yoga and Taffy: a deep tree ends the process.
- **Tasks that remember where they stopped** instead of starting again: saves at most three passes over the children, but each algorithm becomes a state machine, and grid has more steps than flex.
- **Asking for the width of text with a guess while it is pending:** boxes would jump, and all guesses have to be done again.
- **Floats for flexing:** the results can differ between targets, and shares need a correction at the end.

## Scrollbars

Scrollbars take no space on any system. They are drawn over the content, so a page has the same layout everywhere. `scrollbar-gutter` can reserve space later.

## What is missing

In this order: laying out again only what changed, rows of inline boxes, images, grids, the connection to the retained tree and to resolved styles, boxes outside of the flow and full grid tracks. Until then the test driver refuses what a style cannot do yet by its name.

**Not planned: columns that wrap and take their width or height from their content.** Their width depends on where they wrap, so `Widths` would need a layout. The engine lays them out as if they had one line for that. It does not say so: only the test driver refuses them. It takes a wrapping column only if its width and height are in px, and neither a limit nor an automatic minimum can replace them with a size from the content.
