# Layout engine

**Status: design, with a first part built.** [`pkg/layout`](../../pkg/layout/src/engine.blood) lays out blocks, rows of inline boxes, flex containers, grids with equal tracks, images, and boxes outside of the flow, with text that may be pending. The end of this page lists [what is missing](#what-is-missing). Nothing calls it but tests.

The [style contract](style-contract.md) says which properties exist. What they mean is in the CSS specifications: [Flexbox](https://drafts.csswg.org/css-flexbox-1/), [Grid](https://drafts.csswg.org/css-grid-2/), [Box Alignment](https://drafts.csswg.org/css-align-3/), [Sizing](https://drafts.csswg.org/css-sizing-3/) and [Position](https://drafts.csswg.org/css-position-3/). This page only says how the engine gets there.

## The idea

A node never decides its own size. Its parent asks it questions, and there are only three:

| Question | Answer |
| --- | --- |
| `Widths(height)` | The smallest and the largest useful width of the content. The height may be unknown |
| `Height(width)` | The height that the content gives at this width |
| `Place(width, height)` | Places the children. The height and the baselines |

An answer depends on nothing but the question, the style of the node and what is below it. Each node keeps two answers for widths and two more. Everything else on this page follows from this:

- **Speed:** An answer is looked up instead of computed again, so nesting does not multiply the work.
- **Relayout:** If a node gives the same answers as before, nothing above it can change.
- **Pending text:** Answers from a run that had to stop are good in the next one.
- **No recursion:** Questions that wait for others are a list, not a call stack.

The height in `Place` says how percentages of children see it: `Content` (from the content), `Definite`, `Loose` or `Flexed`. `Loose` is a height that was set, for example by `min-height`, while percentages of children still see an unknown one. `Flexed` is the same from a flex container that shared its space, and only grids care about the difference. If a padding has a percentage, the width comes with the width that the percentage refers to.

## How a question is answered

`Layout.run` puts `Place` of the root on a list of tasks. To work on the last task, a node goes over its children and looks for their answers. If some are missing, it puts those questions on the list and stops. When they are answered, the node starts again from the beginning. When nothing is missing, it stores its answer.

Starting again sounds wasteful, but it is bounded. A flex container asks in at most four steps: widths, heights at the final widths, baselines, and places. So it starts at most five times, and each start is one pass over its children. A grid asks in at most six steps. A container keeps no state between starts, so there is none that could be wrong.

A flex container follows the steps of Flexbox 9 in their order, in [`flex.blood`](../../pkg/layout/src/flex.blood) and [`flex_space.blood`](../../pkg/layout/src/flex_space.blood). A row asks `Widths`, finds the main sizes, then asks `Height`, then `Place` with the stretched heights. A column asks `Height` at the final widths and then `Place`.

### Baselines

`Place` answers with three baselines, because CSS asks for them in three ways:

- **The first and the last one** are for `baseline` and `last baseline` of a flex container around the box. A flex container takes them from the first and the last line that one sees. In a row, items that are aligned at a baseline come before the others there. In a column, a baseline is the left border edge of an item.
- **The one of an inline box.** An `inline-block` stands on its last line of text. But if its last part is a flex container, it stands on the *first* baseline of that, and a block inside that scrolls counts with the bottom of its margin.

A box without a baseline stands on its bottom edge: the border in a flex container, the margin in a row of inline boxes.

### Rows of inline boxes

A block puts `inline-block`, `inline-flex` and `inline-grid` boxes that follow each other in rows, in [`rows.blood`](../../pkg/layout/src/rows.blood). It breaks them with the function that breaks lines of a flex container with `wrap`, and aligns each row at the baselines. `text-align` moves the row, and `white-space` can forbid breaks. Any other box ends the row. In a flex container these boxes are ordinary items.

A row has nothing in it but these boxes, so no font gives it a height. Text beside them is one text node with spans for the contract, and belongs to `measure`.

### Grids

The style contract has `none` and `repeat(N, minmax(0, 1fr))` for columns and rows, and no way to put an item in a certain cell. So the items fill row after row, one in each cell, and nobody has to search for a place. [`grid.blood`](../../pkg/layout/src/grid.blood) uses the items and lines of flex containers, with a row as a line:

1. **Columns:** N columns share the width and need no question. With `none` there is one column, and the items say how wide it can be.
2. **Rows as high as their content:** Each item gives its height at the width of its column, and its baseline. The rows of `repeat(N, ...)` are all as high as the highest of them.
3. **Rows in the height of the grid:** The rows of `repeat(N, ...)` share what the others leave. The others shrink if they have to, down to what their items allow, and stretch if `align-content` says so. A percentage of the row gap counts from here on.
4. **The column again:** An image in an item can turn the height of its row into a width. If there is such an item, a `none` column is sized a second time.
5. **Items:** The cell is the container of the item, also for percentages of heights.

The rows are not sized again after step 4, although Grid 12.1 does that. It would need the height of a child at two widths for one answer, and a node keeps one. `Layout.gaps` says if a tree meets this or another case in which the boxes can be wrong. [What is missing](#what-is-missing) lists them.

An item without a baseline of its own can't share one if its height has a percentage. It stands at the start or the end of its cell instead.

### Text with room

`align-content` moves the lines of a text that is lower than its box, and its baselines, as it moves the children of a block. The measured answer stays the same, so the parent adds the shift. The box does not say where the lines are: whoever paints them has to add the padding and this shift. There is no public call for that yet.

### Images

An image has a size of its own and keeps its ratio. So its width can come from its height, and that from a container: with `height: 50%` or when a row stretches it. The image itself always answers with its own size, and its parent does the rest, in [`sizes.blood`](../../pkg/layout/src/sizes.blood).

This is why `Widths` has a height. A container passes the height of its content on, if it knows it. Each node notes whether something in it follows that height. If not, one answer is good for all heights, so trees without images never answer twice. A node that follows keeps the widths for two heights, because a column can need both for one answer: the ones without a height to find out how high the content is, and then the ones for its final height.

The source gives an image that has not loaded a size of 0 and marks it when the real one is there. `aspect-ratio` for other boxes is not in the style contract yet.

### The bound

For a layout from nothing, each node computes `Widths` once, because they depend on no size from above. In most containers it also computes `Height` and `Place` once: the parent asks for the height only at the final width, and for the places only with the final height. Text is then measured three times: for the smallest width, the largest, and the lines at the final width. All of this together is linear.

Four containers ask a child twice. A row that aligns baselines needs them before the final heights. A block with rows of inline boxes needs them to know its own height. A column with several lines needs heights before the final widths. A grid needs the heights of its items before its rows have one, so a percentage or a stretched item is asked again. Around images, a height that becomes known can also lead to other widths, and those to other lines of text. This adds up or multiplies:

- If the height of the child does not depend on its container, one more answer is all. 60 rows with baselines inside each other stay linear.
- If each one hands its height on, for example with `height: 100%`, the work can double with each such container inside another. A review measured this on the version with one kept answer: 14 wrapping columns and 14 rows with baselines, inside each other, took 26,100 places for 30 nodes and 9 ms.

Browsers have the same growth there. In the same review, Chromium 159 took 45 ms for those 30 nodes. `check_counts` in [`pkg/layout_check`](../../pkg/layout_check/src/main.blood) computes the limit for each test page with these rules. A test shows that it notices one needless pass in a small page. Where nodes are hidden, or an answer was given up, the limit is looser.

One loop is not covered: finding flexible lengths (Flexbox 9.7) takes one round for each group of items that hits a limit. That can be as many rounds as a line has items, as in browsers. The same holds for rows of a grid that grow to their limits.

## Numbers

All lengths are thousandths of a CSS px. Lengths that are stored are `i32`, as the contract says. Arithmetic is `i64`. There are no floats. Tests check that native and VM give the same bits. Wasm has not been tried yet.

CSS needs fractions in few places:

- **Flex factors** are rounded to 1/2^20 and are at most 2^22. This happens once, where a style is resolved. A factor of 0.001 is therefore off by up to 0.05%, and one below 0.0000005 counts as 0.
- **Shares of free space** come from running totals: item *n* gets `space * sum(1..n) / total` minus what came before. The shares differ by at most one thousandth and add up to the space exactly, so a row of `flex-1` items never leaves a gap.
- **Shrinking** multiplies factor and size, which can take 73 bits. A weight keeps 42 of them, counted from the largest one in the line. What is lost is less than a millionth of a millionth of the space for each item.
- **Precision of shares:** Sums of factors or weights are cut to 31 bits before the division. So a share is off by at most two thousandths of a px, plus a billionth of the space that is shared. Only the second part can be seen, and only if items are far too large: 1,000 items of 99,999px in 100,000px are 100,000,000px too wide, so each gets its 100px to within 0.1px.
- **Percentages** are cut toward zero, as the contract says. A result that is larger than the largest length becomes that one.

Chromium counts in 1/64 px and cuts each length to that. Up to 0.02 px of difference are therefore normal. In random pages many of them can add up. The most we saw is 0.06 px, and [`compare-layout.mjs`](../../scripts/compare-layout.mjs) names each recorded page above 0.02 px with the reason.

**Line breaks** are the one place where such a difference is visible: three items of 33.34px fit in 100px in Chromium, because each counts as 33.328px. So for this decision alone, `find_lines` cuts sizes, margins and gaps to 1/64 px too. What fits exactly never breaks. In a sweep of 8,612 rows whose items nearly fill them, with sizes in px and percent, gaps and margins, 15 break elsewhere than in Chromium 159 and 161. Without the cut it was 1,202. The rest are percentages that lost their last digits before. For text, `measure` has to do what Chromium does: a line fits if its length, rounded up to 1/64 px, is at most 1/64 px longer than the width, cut to 1/64 px. Otherwise a text of 40px breaks in 30% of a third of 400px, which is 39.999px here.

**The largest length** is 2,147,483 px, 15 times less than in Chromium, because the contract stores `i32`. A list that scrolls with one high spacer, as many libraries do, ends at 67,000 rows of 32px. Our own virtual list must not use such a spacer. It has to place its rows relative to the part that is visible.

**Device pixels:** Layout does not round. Painting adds the offsets up to the window, multiplies with the scale and rounds each *edge* to the nearest device pixel. Boxes that touch then still touch, and a size can differ by one pixel depending on its place. Rounding inside of layout would change where lines break when the window moves to another screen. Border widths are the exception. The contract asks for whole device pixels, so they are rounded when a style is resolved, and count as part of the box.

## The border to styles and to the tree

Layout reads everything through one trait, [`Source`](../../pkg/layout/src/style.blood):

```text
count, parent, first_child, next    the tree, by position
style(at) -> view Style             the resolved style
kind(at), measure(at, space) text and images
```

`Style` has the values that count, after layers, inheritance, `inherit` and `initial`. It has only what layout needs. It keeps `auto`, percentages and content sizes, because only layout can resolve those. A node hidden by `OP_SET_HIDDEN` has `display: none`. How style tables look and who resolves them can change without a change here. The step before can keep a `Style` for each node, or share one between all nodes with the same table entry, because `style` returns a view.

The engine copies nothing from the tree and does not change it. Its own data is a list of cells beside it, one for each position. `pkg/core` has to add functions that read the links, the kind, the flags and the text at a position.

**Who tells layout what changed.** Three functions are enough:

- `mark_content(at)`: the text or the list of children is another one.
- `mark_style(at)`: the resolved style is another one. Layout tells the parent, which reads the styles of its children.
- `forget(at)`: the position belongs to a new node, or the node has another parent. Layout tells the new parent. The old one has to be marked with `mark_content`.

The layer that resolves styles calls `mark_style`, not the undo journal of a commit. An inherited value, a moved subtree, a hover, an attribute or a breakpoint changes styles far from the node that the journal names. Only that layer knows which values became others, and whether layout reads them: a new color marks nothing. After a resync, a new `Layout` starts from nothing.

**What is in the tree.** A text node and its spans are one thing for layout. If a span changes, the text node is marked. Fragments and portals have no box: `Source` shows the children of a fragment as children of the node above, and those of a portal as children of its target.

**What `measure` gives for an image:** its own size. The ratio follows from that.

**What `rect` means:** the border box, relative to the border box of the parent. For a box with `absolute` or `fixed`, it is relative to the border box of its containing block, and `container(at)` says which node that is. `rect` contains padding, border and the offset of `position: relative`. It does not contain margins, scroll offsets, the shift of `sticky` or transforms. Whoever needs a place in the window, such as `measure()` in JavaScript, adds up the way to the root with those.

**What the display list reads:** `rect(at)` and `container(at)`, in one walk down the tree. The containing block of a box is always above it. So the walk keeps the origin and the clips of each node on its way, and takes the ones of the container for a box outside of the flow, but the ones of the parent for others. What lies between the box and its container does not clip it.

**`vw` and `vh`** are not built yet. The contract asks to keep them in the resolved style. They make even `Widths` depend on the window, so layout has to keep a list of the nodes that use them, and to treat those as marked when the window has another size. The test driver refuses them.

## What is done again after a commit

The answers of a marked node become *stale*, but stay. The next run works from the bottom up:

1. A stale node answers its old questions again.
2. If all answers are the same, its parent is still right, and it ends there.
3. If not, the parent becomes stale and is next. It waits until all changes below it have settled.
4. Then the root is asked as in the first run. All that did not change is looked up.

A text that changes from one line to another in a list ends at the row. A row that becomes higher makes its list move the rows below, but none of those is laid out again: they get the same questions.

This is only right if the answers of a node are exactly those that its parent rests on. Four rules see to that:

- **Users:** Each kept answer notes which answers of the parent rest on it. An answer without users is dropped. So after the window has another size, nothing is asked for the old one, and no text is measured for it. A note can be too old: if the parent goes on without a kind of question, for example because its items no longer align on their baselines, the child keeps the answer to it until the parent asks for something else of that kind. Widths have no notes. This costs work, but never leads to a wrong box: the old answer is found once more after a change, or it is pushed out as the next rule says.
- **Two answers:** Containers that ask twice need two. If a third one is needed, one is pushed out, also one that nobody needs anymore but still has a note. Then the node notes that comparing proves nothing anymore. Then changes in it and below it climb to its parent without being compared.
- **Hidden parts take no part:** A change below a hidden node only makes answers stale up to that node. Its text is not measured, and nobody waits for it.
- **Pending text stops the climb:** Nothing above a node that waits for text is asked in that run. So no old answer has to be remembered from one run to the next.

Which boxes are right is noted apart from this. A node laid out in two ways knows which one its children stand in now, and which one its parent wants.

A change that reaches the root would try every level on the way, and each try can fail. So after eight levels the distance between two tries doubles. All tries together then cost about as much as one pass over the path. If the window has another size, the old questions are not worth asking. The run only marks the path and starts from the root.

## Pending text

`measure` returns `Ready` with a size and the baselines of the first and the last line, or `Pending`. In a browser JavaScript measures text, and the answer comes later.

A node whose text is pending has no answer in this run. The nodes that wait for it don't either, but their other children are still asked. From the first pending text on, nodes also ask what they would ask only later or not at all, such as the widths in an item with a fixed width. So one run asks for most of the text, and the host can send the questions together. This adds about 11% more questions, and none if all text is ready. The run returns `Pending`. When the answers are there, the owner calls `run` again without marking anything.

From nothing, most pages take at most three runs: one for the widths, one for the lines, and one that finishes. Of 100,000 random pages, 71% take at most three, 28% take four or five, 1,084 take six, 106 take seven, 7 take eight and one takes nine. A run is added where text was not asked for early: a box of fixed width inside another box does not ask for the widths of its content if no text was pending before. A box with `absolute` or `fixed` asks for its widths early too, but it waits for its lines until the box that it is placed in has its size. There is no proof of a largest number, so the limit below is needed.

Wire V1 allows six rounds of questions (`MAX_TEXT_MEASURE_ROUNDS`), which is seven runs, and asks for a fallback after that. The engine needs nothing special for it: after the sixth round, `measure` returns `Ready` with an estimate instead of `Pending`, and the run finishes. The text stays dirty, as the wire asks. When its real size comes, the owner calls `mark_content`, as for any other change.

Until a run returns `Done`, the boxes are a mix of old and new. The owner keeps painting the last frame.

## Memory and the stack

Nothing calls itself. The list of tasks is on the heap and has at most the open questions of one path with its siblings. A tree of 100,000 levels works natively. Wasm has not been tried yet.

Blood 0.0.23 ends the process if memory runs out. Layout takes memory in these places:

| List | Grows with | When |
| --- | --- | --- |
| Cells, 144 bytes each | Positions in the tree | At the start of `run`, and when a new position is marked |
| Data for boxes outside of the flow, 52 bytes each | Those boxes, their containing blocks and the nodes between them | In `run` |
| Tasks | Open questions | In `run` |
| Items and lines | Children of the largest flex container | In `run` |
| Nodes to do again | Changed nodes and those above them | When a node is marked, and in `run` |

All but the last stay allocated between runs. The host cannot reserve cells before a run: there is no public call for it yet. The other lists have no useful bound that is smaller than the number of nodes.

## Where browsers differ from the drafts

Where Chromium and Firefox agree with each other but not with the drafts, we do what they do, because pages are written for browsers. So far this is about flex items:

- **Padding and `flex-basis: 0`:** An item starts from no less than its padding and border, in rows and columns. In a row of 300px, `flex: 1 1 0` with a padding of 50px on both sides beside `flex: 1 1 0` gives 200px and 100px. Flexbox 9.2 would give 150px and 150px.
- **The width that a row takes from its items:** An item adds what it would add to a block: its `width` if it has one, else its content, within its limits. There is one exception. If its basis is a length, and it can't grow or shrink from there to that width, it adds the basis within its limits. `width` is the basis if `flex-basis` is `auto`. Any other basis, such as a percentage or `content`, changes nothing.
- **The smallest width of a row that wraps** does not have this exception.

The exception was found by asking Chromium 159 and 161 for about 41,000 combinations of sizes, limits and flex properties. The rule gives the same width for all of them. Firefox ignores the basis there in some cases. Where the two differ, we follow the draft, or Chromium if the draft leaves a choice. They also differ here:

- **Content keywords in `min-height` and `max-height`:** Here `min-content`, `max-content` and `fit-content` mean the height that the content gives at this width, before any limit. Firefox 162 ignores them. Chromium finds the height in another way in some cases. With `height:100px; min-height:min-content`, a child of 30px and one of `height:50%` with 150px inside, we get 180px, because the percentage has no height to refer to, and Chromium gets 100px. A flex container with `height:200px; max-height:max-content` around one line of text becomes 20px high here and 200px in Chromium.
- **A line with both `baseline` and `last baseline` items in a container with `wrap-reverse`:** As the first baseline of the container, Chromium takes the one of the `last baseline` items, and Firefox the one of the others. The draft does not say which.
- **An `inline-block` that ends with a flex container whose first baseline lies outside of the `inline-block`:** The two give the row another height. We do what Chromium does.
- **A grid as a flex item with a smallest size:** Chromium starts to share the space from that size, as if it were the content. Firefox and the draft start from the content, and so do we. This is mostly about grids without tracks on the main axis.
- **How low a row can shrink around an item that is aligned at a baseline:** The distance to the shared baseline counts, as in Firefox and the draft. If the item has a smallest height of its own, Chromium leaves the distance out. Both browsers leave it out for an item that scrolls, and so do we.
- **Rows of a grid under `max-height`:** Rows without a track shrink in Chromium if there is also a row with one, but not in Firefox and the draft. With a percentage as the row gap, they shrink in Chromium and not in Firefox. The draft does not say, so there they shrink. Around an image with a percentage as `min-height`, Chromium lets a row shrink too, but not around a box with the same style. Here neither shrinks. In a grid with `max-height:40px`, the row of an image that is 60px high, with `min-height:75%`, stays 60px high here and is 30px high in Chromium, if another row takes 10px.
- **Items with `last baseline` and a percentage of the height that makes them higher than their row:** They start at the top of the row, as in Chromium and the draft. In Firefox they end at its bottom.
- **A grid under `max-height` in a column:** If its flex item has just this height, Firefox shrinks the rows and Chromium does not. We do what Chromium does. If the grid has a row with a track, both shrink the others.
- **A grid item with `width: max-content` and `min-width: fit-content`:** Chromium takes the largest width of the content as the smallest one, so a smaller `max-width` does nothing. In Firefox and the draft, `fit-content` is no more than the width of the column, and we do the same.
- **A `none` column whose items get their width from the height of the row:** Firefox does not size it again in all cases. Chromium and the draft do.
- **An image in a grid with `width: max-content` and a percentage as `max-width`:** In Chromium its `none` column stays as wide as the image. In Firefox and the draft it can shrink, as with any other width, and Chromium does that too in a block or a flex container.
- **An image with a percentage as `max-width` and a content keyword as `min-width`:** Chromium does not let its container become smaller than the `width` of the image, and we do the same. Without the keyword, the image can become as small as its container. We did not ask Firefox.
- **A margin in percent beside an image that gets its width from the height of the row:** The row becomes wider, and with it the margin. Chromium keeps the height that it gave the item with the old margin. In Firefox and here both fit in the row.
- **The largest width of a row of inline boxes with negative margins:** It is the sum of the boxes, as in Firefox and the draft. Chromium counts from 0 again when the sum becomes negative, and gives no less than the smallest width. For the smallest width, Firefox gives less in some rows with such margins. There we do what the draft and Chromium do.

And for boxes with `absolute` and `fixed`:

- **`safe` with a box that is too large for its spot:** It stands at the start, as in Firefox and the draft. Chromium ignores `safe` there. In `justify-content` both ignore it, and so do we.
- **`align-self` at a spot in a block:** The draft aligns the box to a line without height. We do that, and so does Chromium, but it takes the line of the row for an inline box. Firefox ignores `align-self` there, and so do we for an inline box.
- **Several boxes between a block and a row of inline boxes:** All inline ones among them stand at the start of the row, as in Firefox. In Chromium only the last one before the row does, but if they are added to a page that is shown already, it puts all of them there.
- **An inline box after a row that is too long:** It stands at the start of the next row, as in Chromium. In Firefox it stays behind the last box. The draft leaves that open.
- **The room for the content at a centered spot, or between insets with less than no room:** As in Chromium and the draft. Firefox gives other widths. The same holds for an image with `align-self: stretch`.
- **A box that is too high between two insets, in a containing block that scrolls:** An `align-self` moves it into the containing block, as in Firefox and the draft. Chromium lets it stand outside where one can scroll to it.

## How it is checked

- [`layout-pages.mjs`](../../scripts/layout-pages.mjs) defines test pages as data and makes random ones from seeds. [`layout-chromium.mjs`](../../scripts/layout-chromium.mjs) asks Chromium for the boxes and records them in [`chromium.json`](../../layout/v1/chromium.json). All characters of its font are equally wide, and [`page.blood`](../../pkg/layout_check/src/page.blood) measures text the same way.
- [`compare-layout.mjs`](../../scripts/compare-layout.mjs) compares `pkg/layout` with the record. All boxes agree within 0.02 px, except for three random pages that need up to 0.04 px. The script names them with their reasons. With `--chromium` it compares more random pages with a live browser, within 0.1 px, and counts the ones that need it. If a page differs, it is laid out again with up to 3/64 px more or less room for each line of text. If one of these agrees, a text just fits in Chromium and not here, or the other way, and the script names the page but does not count it as wrong. This is one page in about 50,000.
- Random pages are no proof for what they never have. [`layout-pages.test.mjs`](../../scripts/layout-pages.test.mjs) counts that against the style contract. They never have content sizes as heights, `clip`, `scroll` or `auto` as `overflow`, `pre`, `pre-line` or `break-spaces`, `align-content: baseline`, or a column that wraps. Cases cover some of these. They also leave out what browsers disagree about, or what layout refuses in most cases:
  - A limit in px beside a height in percent, on a grid item.
  - A negative margin on the left or right of an inline box.
  - A smallest width of `fit-content` beside a width of `max-content`, on a grid item.
  - A height or a padding in percent on an image in a grid.
  - A `max-content` width beside a largest width in percent, on an image in a grid.
  - A largest height on a grid with tracks for its rows.
  - A smallest height on a grid item that is aligned at a baseline.
  - A smallest size on the main axis of a flex container, on a grid.
  - A largest width in percent beside a smallest one from the content, on an image in a flex container that wraps. If its basis is another length than its `width`, both browsers take the `width` for the size of the container, and we take the basis.
  - An `align-self` on an `absolute` or `fixed` box with `top` and `bottom`, in something that scrolls.
  - `absolute` or `fixed` with a `safe` alignment, unless all four insets are set.
  - An `align-self` on an `absolute` or `fixed` box in a block, unless `top` and `bottom` are set.
- For each page the program also lays out the page with delayed text. Then it changes the page 24 times, with one to four edits at a time: texts, styles, moves to other parents, new nodes in old positions, hidden parts and the window. Some edits arrive while text is pending. After each finished run the boxes must be the ones of a layout from nothing, no hidden text may have been measured, and marking a node that did not change may cost at most four answers, or none if it is not displayed.
- To see what these random edits are worth, we broke the rules for relayout, for asking and for naming doubtful grids in 43 ways, one at a time, such as leaving out one comparison or not telling the parent of a new node. The tests notice each of them. Some need rare edits, so the tests also change four pages made for this: one whose containers are laid out in two ways, one with rows of inline boxes, one with images and one with grids. Of 1,200 seeds for each, the tests keep the ones that notice the rarest mistakes.
- For boxes outside of the flow we broke 42 more rules, such as the order of the lists or one side of an alignment. The tests or the recorded pages notice each of them.
- The boxes of the cases are also a Blood fixture. Tests compare them exactly, on native and in the VM.
- What the engine cannot do is refused by [`css.blood`](../../pkg/layout_check/src/css.blood) with its name. A recorded page that is refused fails. Random ones are counted by name.

### First numbers

`node scripts/compare-layout.mjs --measure`, on a shared ARM Linux machine, built with `--release --lto=full` as apps are. This is the third of three runs. The page is a list in a column that scrolls. Each row has seven nodes: a picture, two texts in a column, and a button. Times are microseconds and include the simple text measurement of the test. Real text costs more. Other work ran on the machine at the same time, which shows in p99 and in the maximum. It also interrupted more than half of the samples of the steps that take milliseconds, so there only the minimum says something.

| Nodes | Step | Samples | Min | Median | p99 | Max | Answers |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1,000 | from nothing | 500 | 379 | 381 | 3,393 | 3,405 | 2,274 |
| 1,000 | text of one row, same height | 5,000 | 0.83 | 0.88 | 0.95 | 87.1 | 5 |
| 1,000 | text of one row, other height | 5,000 | 27.6 | 28.1 | 31.8 | 353 | 9 |
| 1,000 | width of the window | 500 | 285 | 287 | 298 | 395 | 854 |
| 10,000 | from nothing | 500 | 3,844 | 9,964 | 18,389 | 33,163 | 22,850 |
| 10,000 | text of one row, same height | 5,000 | 0.83 | 0.90 | 1.17 | 6,012 | 5 |
| 10,000 | text of one row, other height | 5,000 | 272 | 276 | 9,312 | 41,319 | 9 |
| 10,000 | width of the window | 500 | 3,967 | 6,008 | 12,044 | 13,049 | 8,570 |

A tree of 100,000 levels took 139 to 255 ms from nothing and 165 to 315 ms after its lowest text changed (one sample in each of the three runs).

The next three comparisons are older than this table and were built without `--lto=full`, so their times are longer.

With rows of inline boxes and last baselines, layout became 7% to 12% slower in the median, and 17% to 24% for a text whose height changes: three runs of each version in turn, on the same machine. A second line of text moves the last baseline, so one node more has to answer. The version with one kept answer was 4% to 20% faster still, but could show wrong boxes after some edits.

Images made it 6% to 11% slower in the median, also in pages without images, because a node now keeps its widths for two heights: again three runs of each version in turn. Grids made no difference to these trees, which have none.

Then we looked for what costs most, again with both versions in turn, two runs each. Comparing sizes with `is` in place of `==`, a shorter way for answers of boxes that do not scroll, and leaving items alone that nothing stretches took off 5% to 16%, with the same boxes on 20,000 pages. The size of a cell hardly matters for the time: with 40 bytes more, layout took at most 1% longer. So the few fields that only images and baselines need stay in it. Skipping the search for baselines in lines without any, and the limits of a stretched item without any, gave only 1% to 3% together. We left that out.

**A canvas** has 2,000 boxes with `position: absolute`, each with a title, in a block of a fixed size. From the same run:

| Step | Samples | Min | Median | p99 | Max | Answers |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| from nothing | 500 | 836 | 851 | 9,862 | 16,857 | 8,003 |
| one box moves | 5,000 | 0.33 | 0.34 | 0.47 | 6,007 | 2 |
| text of one box, other width | 5,000 | 0.47 | 0.51 | 0.65 | 6,010 | 4 |
| the canvas moves | 500 | 0.34 | 0.34 | 0.38 | 1.29 | 2 |
| the canvas gets another size | 500 | 140 | 143 | 6,164 | 6,173 | 2 |

A box that moves is asked again, with its title. The other 1,999 and the flow do nothing. When the canvas moves, its boxes stay in it, so they do nothing either. When it gets another size, each of them is placed again, but no text is measured.

**Pages without such boxes:** Three runs of each version in turn, by their best minimum. From nothing layout became 2% faster, with a text of the same height 3% slower, and 14% slower where the height of a row changes, because each child is asked for its `position` when it gets another place. With another width of the window nothing changed.

Without `--lto=full` it was 11% slower in all steps, because the compiler no longer inlined functions that both passes call. `@inline(always)` on 16 of them repaired that. With `--lto=full` they gained at most 4% in one step and cost up to 4% in another, so we left them out.

The third line of each size shows the limit of this design: a list whose rows move goes over all its children, here about 1,400. It computes few answers but looks at many. For long lists the answer is virtual scrolling.

## Rejected

- **Recursion**, as in Yoga and Taffy: 100,000 levels end the process.
- **Tasks that remember where they stopped** instead of starting again: saves at most three passes over the children, but each algorithm becomes a state machine, and grid has more steps than flex.
- **More kept answers:** with three, a cell takes 180 bytes instead of 144. In 20,000 random pages with 279,015 nodes, two were too few for 27 nodes.
- **A fixed place for each kind of answer, without users:** answers for the last window size would stay, and each change would measure text for them again.
- **Asking for the width of text with a guess while it is pending:** boxes would jump, and all guesses have to be done again.
- **Starting again at the root after each change and skipping clean parts:** all nodes above a change are done again, also if nothing about their child differs.
- **Boundaries where a change stops by its style**, as in browsers (`contain`, fixed sizes): comparing answers stops at the same places and at more.
- **Floats for flexing:** the results can differ between targets, and shares need a correction at the end.

## Scrollbars

Scrollbars take no space on any system. They are drawn over the content, so a page has the same layout everywhere. `scrollbar-gutter` can reserve space later.

## Boxes outside of the flow

**`relative`** moves a box after `Place` of its parent has put it there. Its neighbors and the baselines don't see that. Percentages refer to the containing block, and `top: 50%` is `auto` if that height is unknown.

**`absolute` and `fixed`** affect no size around them, so the flow leaves them out. A pass of its own places them afterwards, in [`outside.blood`](../../pkg/layout/src/outside.blood), with the same three questions.

- **The spot:** `Place` of the parent only notes where the flow would put the box. A block notes two such spots, because a box with `display: inline-block` would stand in a row. With both insets of an axis `auto`, the box stands there, aligned as in its parent.
- **The containing block** is found on the way up from the box: the first node with a `position`, or with a transform (`holds_placed`), which is the only one that counts for `fixed`. Each containing block has a list of its boxes.
- **What makes a box due:** a change in it, a containing block of another size, another spot, or another style above it. A box that uses its spot also moves with all nodes between it and its containing block. Those are marked, so a rect that changes says which lists to go over.
- **Order:** Outer boxes come first, because they can contain others.
- **Changes stop at the box.** One inside it climbs no higher. In a canvas with 2,000 such boxes, one that moves takes two answers, for the box and its text, and none for the others or the flow.
- **Pending text** in a box does not hold up the flow. The run returns `Pending`, but the next one only looks at this box. While something waits for text, the boxes in it already ask for their widths.
- **Hidden boxes** are due when the hidden part appears. Until then nothing in them is measured.

**What has to come first.** Nothing is asked of a box while something in it still waits for text, because a question would replace the answers that a change is compared with. Such a box gets its place only after all boxes around it have theirs. `is_settled` and `is_ready` check this in one place for all callers.

Only nodes that take part in this have the data for it, 52 bytes: such a box, its containing block and what is between them. All others have an index that says that there is none.

The next two parts are a plan. None of it is built.

**What overflows.** `scrollWidth` and `scrollHeight` need the extent of everything inside, up to the next box that clips. It can change although a box between gives the same answers, so it can't be part of those. A last small pass goes up from each box whose rect or extent changed, and takes the extents of the children together, until nothing differs or a box clips. It asks no questions.

**`sticky` and scroll offsets** never run layout. Layout stores the place in the flow, the insets as numbers, and the box that limits the movement. When something scrolls, a small pass computes the shift of the sticky boxes in that scroller from these. Painting and hit tests add it, like the scroll offset.

## What is missing

In this order. Until then the test driver refuses each by its name.

1. **The connection** to the retained tree and to resolved styles.
2. **What overflows, and `sticky`**, as [above](#boxes-outside-of-the-flow).
3. **Full grid tracks.** Automatic placement is kept between runs, because it depends on the list of children and their styles but on no size.

**Gaps in grids.** An image can turn the height of its row into a width, and then browsers size columns and rows again. Layout does that only in part. It notices the cases in which its boxes can be wrong, and `Layout.gaps` returns them. The test driver refuses such a page by the name of the gap:

- **`GridWidth`:** The width of the grid comes from its content, and the height of the row is not known at that time, or it becomes another one. Firefox often does the same as we do here.
- **`RowsAgain`:** A `none` column got another width from the height of its row. The rows stay as they are, which is only wrong if the height of an item depends on its width. Layout does not know that, so the driver looks for text that can break, percentages and the like in the page. It lets an image pass only if its height is in px, or if nothing but the height of its row gives it a width. So it also refuses pages that would be right.
- **`PercentPadding`:** An item of a `none` column has a percentage as padding, and its width follows the height of the row. The column is not sized a second time.
- **`BaselineInLimit`:** The height of an item depends on its row, its limits make it another one than its content, and it shares its baseline. The baseline is the one that it has without the limits.

**Not planned: columns that wrap and take their width or height from their content.** Their width depends on where they wrap, so `Widths` would need a layout. The engine lays them out as if they had one line for that. It does not say so: only the test driver refuses them. It takes a wrapping column only if its width and height are in px, and neither a limit nor an automatic minimum can replace them with a size from the content.
