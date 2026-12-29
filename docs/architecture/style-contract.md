# Style value contract

**Data:** [`style/v1/contract.json`](../../style/v1/contract.json)

**Generated:** [`pkg/style/src/constants.blood`](../../pkg/style/src/constants.blood), [`style/v1/constants.ts`](../../style/v1/constants.ts) and the tables in this file (`node scripts/gen-style-contract.mjs --check`)

[Wire V1](./wire-v1-spec.md#57-op_set_style-7--21--overrides-bytes) numbers 60 style properties and the kinds of their values. This contract says what the values mean, so that the layout engine and the Tailwind compiler agree. It follows CSS, and section 9 lists each place where it does not. "The compiler" below is whatever turns CSS or class names into wire values.

Of CSS, this page repeats only rules that are easy to miss. What it does not say is as in the specifications, and where they leave a choice, as in Chromium 159: [CSS 2](https://drafts.csswg.org/css2/), [Flexbox](https://drafts.csswg.org/css-flexbox-1/), [Grid](https://drafts.csswg.org/css-grid-2/), [Box Alignment](https://drafts.csswg.org/css-align-3/), [Sizing](https://drafts.csswg.org/css-sizing-3/), [Position](https://drafts.csswg.org/css-position-3/), [Overflow](https://drafts.csswg.org/css-overflow-3/), [Backgrounds](https://drafts.csswg.org/css-backgrounds-3/), [Text](https://drafts.csswg.org/css-text-4/), [Fonts](https://drafts.csswg.org/css-fonts-4/), [Color](https://drafts.csswg.org/css-color-4/), [Values](https://drafts.csswg.org/css-values-4/) and [Cascade](https://drafts.csswg.org/css-cascade-5/).

## 1. Values

A property accepts the value kinds in its row of section 8, within the given range.

- **A value outside the contract is ignored.** The next layer of section 2 then applies. The commit is still valid, because Wire V1 allows the bytes. This covers a kind that the property does not take, an unknown keyword number, a number out of range, NaN and infinity. The compiler should report such a value instead of sending it. An ignored inline override has still replaced the earlier one, so the earlier value does not come back. CSS would keep it.
- **`opacity` clamps.** A finite number below 0 counts as 0 and one above 1 counts as 1, as in CSS.
- **Keywords** are `ENUM` values, numbered from 1 for each property. 0 is never a keyword. The first row of section 8 has two more that work for every property. The compiler turns `unset` into one of them. A number never changes its meaning. It belongs to one property, and equal numbers in two properties mean nothing. A new keyword takes the next number and needs no change of the wire.
- **Numbers too large for the wire** are moved to the nearest one that fits by the compiler, as CSS allows. `rounded-full` is `calc(infinity * 1px)` and becomes 2,147,483,647 milli-px. In a `calc()`, NaN becomes 0, and a result outside the range of the property becomes the nearest value in it.
- **Arithmetic** on lengths and percentages uses `i64` or wider, so that no step overflows. Only a length that is stored is limited to the `i32` range.
- **Rounding.** The compiler rounds lengths to the nearest milli-px, halves away from zero. It cuts percentages toward zero, so `w-1/6` is 16666. Rounded up, six of them would be 100.002% wide and the last would wrap. The layout engine also cuts the length that a percentage gives toward zero.
- **Colors** are sRGB with straight alpha, not premultiplied. `transparent` is `[0, 0, 0, 0]` and not a keyword. The compiler converts other color spaces to sRGB, clamps each channel to 0..1 and rounds it to 8 bits, halves up. So an alpha of 0.3 is 77.
- **Font families** are a comma-separated CSS list. A name is a quoted string without escapes or line breaks, or identifiers with spaces between them. `""` is a valid name that no font has. Unquoted, `inherit`, `initial`, `unset`, `revert`, `revert-layer`, `revert-rule` and `default` are not names, and a longer name cannot start with `serif`, `sans-serif`, `monospace`, `cursive`, `fantasy`, `system-ui` or `math`. The compiler resolves escapes and writes such names in quotes.
- **1rem is 16px**, fixed when compiling, also in breakpoints. A changed root font size has no effect, which section 10 lists as a gap.

## 2. Where a value comes from

For each property, the first layer with an accepted value wins:

1. **Inline:** an override from `OP_SET_STYLE`.
2. **Variants:** the rules of the style table whose conditions all hold, in the order of section 3.
3. **Base:** the entry of the style table without conditions.
4. **Inherited:** the computed value of the parent, for properties that inherit.
5. **Initial.**

`STYLE_VAL_UNSET` removes the inline override, so the layers below apply again. It is not the `unset` of CSS and has no meaning in a style table. The keywords `inherit` and `initial` are values, so they stop the search in whichever layer they are.

A child inherits the computed value. Keywords and numbers are inherited as they are. A percentage of `font-size`, `line-height` or `letter-spacing` is inherited as the length it gives. Every other percentage stays one: `width: inherit` in a parent of 50% is 50% of that parent. This is why `line-height: 1.5` follows the font size of each child, while 150% and 24px do not. `normal` also stays `normal` and uses the font of each child. `visibility` is inherited and a child can become visible again. `opacity` is not inherited: it fades the box together with its children.

A root inherits from nothing, so `inherit` gives it the initial value. Preflight's rules for `html`, such as `line-height: 1.5`, are ordinary styles that the root has to be given.

## 3. Variant conditions

<!-- generated: conditions -->
- **state:** `group-checked`, `group-hover`, `group-focus`, `group-focus-visible`, `group-active`, `group-disabled`, `group-aria-*`, `group-data-*`, `checked`, `hover`, `focus`, `focus-visible`, `active`, `disabled`, `aria-*`, `data-*`
- **media:** `sm` (640px), `md` (768px), `lg` (1024px), `xl` (1280px), `2xl` (1536px), `dark`
<!-- end -->

A rule with several conditions, such as `dark:hover:`, applies when all of them hold. Of the rules that apply:

1. The rule with more **state** conditions wins. A state adds to the specificity of a CSS selector and a media query does not. So `hover:` beats `dark:` and `md:`, although Tailwind writes those later.
2. Otherwise the later rule in the table wins. The compiler writes the rules in the order of Tailwind's CSS, in which `px-*` follows `p-*`.

What the conditions mean:

- `hover` and `active` also hold on the ancestors of the node under the pointer. `hover` needs a pointer that can hover, so touch does not set it.
- `focus` is the focused node only. `focus-visible` holds when the focus should be shown, as after a key press, and always for text inputs.
- `disabled` and `checked` read the properties of a control, not its `aria-*` attributes.
- `data-*` and `aria-*` read attributes of the node. They compare the text that React would write, so `true` is `"true"`. `data-[x]` holds when the attribute is there and not null, `data-[x=y]` when it has that value, and `aria-checked` when it is `true`.
- `group-*` holds when any ancestor marked `group` meets the condition, not only the nearest. `group/name` limits it to ancestors with that name.
- A breakpoint holds when the viewport is at least as wide as the number above.
- `dark` follows the host's color scheme.

## 4. Boxes

- Every box is `border-box`: width and height include padding and border. If they need more than that, the box grows, so its content is never smaller than 0 in either direction.
- `block` stacks its children, and their margins do not collapse. [The limits document](../compatibility/browser-and-platform-limits.md) rules that out.
- Neighboring `inline-block`, `inline-flex` and `inline-grid` children of a `block` or `inline-block` stand in rows.
  - Each has the size that CSS gives it. It does not grow or shrink, flex properties and gaps do nothing, and `auto` margins are 0.
  - A box that does not fit into the row starts a new one, unless the parent's `white-space` is `nowrap` or `pre`.
  - The boxes of a row stand on their baselines. [CSS 2](https://drafts.csswg.org/css2/#leading), [Flexbox](https://drafts.csswg.org/css-flexbox-1/#flex-baselines) and [Grid](https://drafts.csswg.org/css-grid-2/#grid-baselines) say where those are. Of the two directions of `overflow`, only `overflow-y` counts here: an `inline-block` where it is `hidden`, `scroll` or `auto`, also where `visible` becomes `auto`, stands on its bottom margin edge.
  - `text-align` places each row. A row that is too wide starts at the left edge.
  - Children that are `none`, hidden by `OP_SET_HIDDEN`, `absolute` or `fixed` do not interrupt the rows. Text and every other child do.
- A root lays out its children like a `block`.
- A child of a flex or grid container and an `absolute` or `fixed` box become block-level: `inline-block`, `inline-flex` and `inline-grid` act as `block`, `flex` and `grid`.
- `none` removes the box and its children from layout, drawing, input and accessibility. `OP_SET_HIDDEN` does the same without touching the style, and wins over any `display`.
- A box can scroll in one direction and clip in the other: `overflow-x: clip` stays `clip` next to `overflow-y: auto`. The current [CSS Overflow draft](https://drafts.csswg.org/css-overflow-3/#overflow-properties) and Chromium 159 say so. Older versions of the draft turned that `clip` into `hidden`.
- Borders are solid. Their width takes up space and is a whole number of device pixels: rounded down, but at least 1 if it is above 0.
- Where the corners of `border-radius` would overlap, all radii shrink by the same factor, as in CSS Backgrounds. So `rounded-full` on a box of 100px gives 50px.
- There is no writing direction yet, so `start` in `text-align` is left. Logical names such as `padding-inline-start` become sides when compiling (`aliases` in the data).

## 5. Percentages

The table of section 8 names the size that a percentage refers to. It is the same in block and flex containers.

- The **containing block** is the content box of the parent, or the grid area of a grid item.
- For `absolute` it is the padding box of the nearest ancestor whose `position` is not `static` or whose `transform` is not `none`, and the viewport if there is none.
- For `fixed` it is the viewport, or the padding box of the nearest ancestor with a `transform`.
- For `sticky`, `top` and `bottom` refer to the content box of the nearest ancestor whose `overflow-y` is `hidden`, `scroll` or `auto`, and `left` and `right` to that of the nearest one whose `overflow-x` is. Without such an ancestor they refer to the viewport. The box sticks at that distance from the edge of the same content box, so the padding of the ancestor counts as well.
- The height that `absolute` and `fixed` boxes refer to is always known, also where it depends on the content, because they are placed after the box around them has its size. The same goes for `top` and `bottom` of `sticky`.
- Margins and paddings refer to its **width**, also at the top and bottom.
- A height can be **unknown** while it depends on the content. The percentage then acts as the value given in the table. A flex item whose `height` acts as `auto` this way does not stretch. CSS makes the height of some items known although they have none of their own:
  - A stretched item of a flex row or a grid, as soon as its row has a height. The container's height can be unknown.
  - A flex item in a column of known height.
  - A flex item in any column whose `flex-basis` is known, or its `height` if `flex-basis` is `auto`. The known height is the one after growing and shrinking.
  - An `absolute` or `fixed` box with both a `top` and a `bottom`.
- The height of a **grid area** is known as soon as its row has a height, also in a grid of unknown height and for items that are not stretched. Only while the height of the row is being found, percentages of the area act as the table says. The row does not change when they are resolved.
- While a width is being found from the content, percentages that refer to it count as 0 for margins, paddings, gaps and minimum sizes, as `auto` for `width`, as `content` for `flex-basis` and as `none` for `max-width`. They are resolved once the width is known.

## 6. Stacking

`z-index` works on positioned boxes and on children of flex and grid containers. A number, also 0, starts a stacking context. `auto` does not, so the children can go above or below boxes outside it. A positioned box with `auto` is painted together with those at level 0. A child of a flex or grid container that is not positioned is painted like an ordinary box then, below them. On other boxes `z-index` does nothing. A stacking context also starts with `fixed`, `sticky`, an `opacity` below 1 and a `transform`.

## 7. Text

- `font-size: 0` is valid. Such text has no width, whatever its `letter-spacing`, and is not measured, because Wire V1 asks for sizes above 0. Its lines keep the height that a `line-height` in px gives them. There is no smallest font size.
- `letter-spacing` percentages carry Tailwind's `em`: `tracking-wide` is 0.025em, which is 2500.
- `max-lines` is `-webkit-line-clamp`. In a browser that needs `display: -webkit-box`. Here it does not, so the compiler drops the `display` and `-webkit-box-orient` of `line-clamp-*`.

## 8. The 60 properties

Ranges are in wire units: 1000 milli-px are 1px, and 1000 milli-percent are 1%.

<!-- generated: properties -->
| # | Property | Accepts | Initial | Inherits | A percentage refers to | Notes |
| --- | --- | --- | --- | --- | --- | --- |
|  | every property | `inherit` 1000, `initial` 1001 |  |  |  |  |
| 1 | `display` | `none` 1, `flex` 2, `block` 3, `grid` 4, `inline-block` 5, `inline-flex` 6, `inline-grid` 7 | `block` | no |  |  |
| 2 | `flex-direction` | `row` 1, `row-reverse` 2, `column` 3, `column-reverse` 4 | `row` | no |  |  |
| 3 | `flex-wrap` | `nowrap` 1, `wrap` 2, `wrap-reverse` 3 | `nowrap` | no |  |  |
| 4 | `justify-content` | `normal` 1, `stretch` 2, `flex-start` 3, `flex-end` 4, `center` 5, `start` 6, `end` 7, `safe center` 8, `safe flex-end` 9, `space-between` 10, `space-around` 11, `space-evenly` 12 | `normal` | no |  |  |
| 5 | `align-items` | `normal` 1, `stretch` 2, `flex-start` 3, `flex-end` 4, `center` 5, `start` 6, `end` 7, `safe center` 8, `safe flex-end` 9, `baseline` 10, `last baseline` 11 | `normal` | no |  |  |
| 6 | `align-self` | `normal` 1, `stretch` 2, `flex-start` 3, `flex-end` 4, `center` 5, `start` 6, `end` 7, `safe center` 8, `safe flex-end` 9, `baseline` 10, `last baseline` 11, `auto` 12 | `auto` | no |  | auto takes align-items of the parent. |
| 7 | `align-content` | `normal` 1, `stretch` 2, `flex-start` 3, `flex-end` 4, `center` 5, `start` 6, `end` 7, `safe center` 8, `safe flex-end` 9, `space-between` 10, `space-around` 11, `space-evenly` 12, `baseline` 13 | `normal` | no |  |  |
| 8 | `flex-grow` | FLOAT64 >= 0 | 0 | no |  |  |
| 9 | `flex-shrink` | FLOAT64 >= 0 | 1 | no |  |  |
| 10 | `flex-basis` | `auto` 1, `min-content` 2, `max-content` 3, `fit-content` 4, `content` 5; MILLI_PX >= 0; PERCENT_MILLI >= 0 | `auto` | no | flex container main size; if unknown, `content` | auto takes width or height, whichever is the main size. |
| 11 | `row-gap` | `normal` 1; MILLI_PX >= 0; PERCENT_MILLI >= 0 | `normal` | no | own content height; if unknown, `0px` | normal is 0 in flex and grid containers. In a grid of unknown height a percentage is 0 only while that height is found, and then refers to it. |
| 12 | `column-gap` | `normal` 1; MILLI_PX >= 0; PERCENT_MILLI >= 0 | `normal` | no | own content width | normal is 0 in flex and grid containers. |
| 13 | `width` | `auto` 1, `min-content` 2, `max-content` 3, `fit-content` 4; MILLI_PX >= 0; PERCENT_MILLI >= 0 | `auto` | no | containing block width |  |
| 14 | `height` | `auto` 1, `min-content` 2, `max-content` 3, `fit-content` 4; MILLI_PX >= 0; PERCENT_MILLI >= 0 | `auto` | no | containing block height; if unknown, `auto` |  |
| 15 | `min-width` | `auto` 1, `min-content` 2, `max-content` 3, `fit-content` 4; MILLI_PX >= 0; PERCENT_MILLI >= 0 | `auto` | no | containing block width | auto is 0, except for two kinds of items whose overflow-x is visible or clip: a flex item in the main axis (CSS Flexbox 4.5) and a grid item in auto tracks (CSS Grid 6.6), but not in minmax(0, 1fr). |
| 16 | `min-height` | `auto` 1, `min-content` 2, `max-content` 3, `fit-content` 4; MILLI_PX >= 0; PERCENT_MILLI >= 0 | `auto` | no | containing block height; if unknown, `0px` | auto as for min-width, but with overflow-y. |
| 17 | `max-width` | `none` 1, `min-content` 2, `max-content` 3, `fit-content` 4; MILLI_PX >= 0; PERCENT_MILLI >= 0 | `none` | no | containing block width |  |
| 18 | `max-height` | `none` 1, `min-content` 2, `max-content` 3, `fit-content` 4; MILLI_PX >= 0; PERCENT_MILLI >= 0 | `none` | no | containing block height; if unknown, `none` |  |
| 19 | `margin-top` | `auto` 1; MILLI_PX; PERCENT_MILLI | 0px | no | containing block width |  |
| 20 | `margin-right` | `auto` 1; MILLI_PX; PERCENT_MILLI | 0px | no | containing block width |  |
| 21 | `margin-bottom` | `auto` 1; MILLI_PX; PERCENT_MILLI | 0px | no | containing block width |  |
| 22 | `margin-left` | `auto` 1; MILLI_PX; PERCENT_MILLI | 0px | no | containing block width |  |
| 23 | `padding-top` | MILLI_PX >= 0; PERCENT_MILLI >= 0 | 0px | no | containing block width |  |
| 24 | `padding-right` | MILLI_PX >= 0; PERCENT_MILLI >= 0 | 0px | no | containing block width |  |
| 25 | `padding-bottom` | MILLI_PX >= 0; PERCENT_MILLI >= 0 | 0px | no | containing block width |  |
| 26 | `padding-left` | MILLI_PX >= 0; PERCENT_MILLI >= 0 | 0px | no | containing block width |  |
| 27 | `border-top-width` | MILLI_PX >= 0 | 0px | no |  |  |
| 28 | `border-right-width` | MILLI_PX >= 0 | 0px | no |  |  |
| 29 | `border-bottom-width` | MILLI_PX >= 0 | 0px | no |  |  |
| 30 | `border-left-width` | MILLI_PX >= 0 | 0px | no |  |  |
| 31 | `border-radius` | MILLI_PX >= 0; PERCENT_MILLI >= 0 | 0px | no | own border box | One value for all four corners. A percentage takes the width for the horizontal radius and the height for the vertical one. |
| 32 | `border-color` | `currentcolor` 1; COLOR_RGBA8 | `currentcolor` | no |  | One color for all four sides. |
| 33 | `background-color` | `currentcolor` 1; COLOR_RGBA8 | [0, 0, 0, 0] | no |  |  |
| 34 | `color` | `currentcolor` 1; COLOR_RGBA8 | [0, 0, 0, 255] | yes |  | currentcolor is the inherited color. |
| 35 | `opacity` | FLOAT64, clamped to 0..1 | 1 | no |  |  |
| 36 | `overflow-x` | `visible` 1, `hidden` 2, `clip` 3, `scroll` 4, `auto` 5 | `visible` | no |  | visible becomes auto when overflow-y is hidden, scroll or auto. clip stays clip. |
| 37 | `overflow-y` | `visible` 1, `hidden` 2, `clip` 3, `scroll` 4, `auto` 5 | `visible` | no |  | visible becomes auto when overflow-x is hidden, scroll or auto. clip stays clip. |
| 38 | `position` | `static` 1, `relative` 2, `absolute` 3, `fixed` 4, `sticky` 5 | `static` | no |  |  |
| 39 | `top` | `auto` 1; MILLI_PX; PERCENT_MILLI | `auto` | no | containing block height; if unknown, `auto` |  |
| 40 | `right` | `auto` 1; MILLI_PX; PERCENT_MILLI | `auto` | no | containing block width |  |
| 41 | `bottom` | `auto` 1; MILLI_PX; PERCENT_MILLI | `auto` | no | containing block height; if unknown, `auto` |  |
| 42 | `left` | `auto` 1; MILLI_PX; PERCENT_MILLI | `auto` | no | containing block width |  |
| 43 | `z-index` | `auto` 1; INT32 | `auto` | no |  | A number, also 0, starts a stacking context, and auto does not. |
| 44 | `font-family` | STRING, a font family list | sans-serif | yes |  |  |
| 45 | `font-size` | MILLI_PX >= 0; PERCENT_MILLI >= 0 | 16px | yes | parent font size | A percentage is inherited as the length it gives. 0 is valid. |
| 46 | `font-weight` | INT32 1..1000 | 400 | yes |  |  |
| 47 | `line-height` | `normal` 1; MILLI_PX >= 0; PERCENT_MILLI >= 0; FLOAT64 >= 0 | `normal` | yes | own font size | normal and a number are inherited as they are, so each element applies them to its own font. A percentage is inherited as the length it gives. |
| 48 | `letter-spacing` | `normal` 1; MILLI_PX; PERCENT_MILLI | `normal` | yes | own font size | normal is 0. 100% is 1em. A percentage is inherited as the length it gives. |
| 49 | `text-align` | `start` 1, `end` 2, `left` 3, `right` 4, `center` 5 | `start` | yes |  |  |
| 50 | `white-space` | `normal` 1, `nowrap` 2, `pre` 3, `pre-wrap` 4, `pre-line` 5, `break-spaces` 6 | `normal` | yes |  |  |
| 51 | `text-overflow` | `clip` 1, `ellipsis` 2 | `clip` | no |  | Works only when overflow-x is not visible. |
| 52 | `max-lines` | `none` 1; INT32 >= 1 | `none` | no |  | The last line kept ends in an ellipsis when text was cut, whatever text-overflow says. It needs no special display. |
| 53 | `grid-template-columns` | `none` 1; INT32 1..10000 | `none` | no |  | A number N is repeat(N, minmax(0, 1fr)). |
| 54 | `grid-template-rows` | `none` 1; INT32 1..10000 | `none` | no |  | A number N is repeat(N, minmax(0, 1fr)). |
| 55 | `grid-column` | `auto` 1 | `auto` | no |  | Lines and spans are a gap. |
| 56 | `grid-row` | `auto` 1 | `auto` | no |  | Lines and spans are a gap. |
| 57 | `visibility` | `visible` 1, `hidden` 2, `collapse` 3 | `visible` | yes |  | A visible child of a hidden parent is drawn. collapse acts as hidden. |
| 58 | `cursor` | `auto` 1, `default` 2, `none` 3, `context-menu` 4, `help` 5, `pointer` 6, `progress` 7, `wait` 8, `cell` 9, `crosshair` 10, `text` 11, `vertical-text` 12, `alias` 13, `copy` 14, `move` 15, `no-drop` 16, `not-allowed` 17, `grab` 18, `grabbing` 19, `all-scroll` 20, `col-resize` 21, `row-resize` 22, `n-resize` 23, `e-resize` 24, `s-resize` 25, `w-resize` 26, `ne-resize` 27, `nw-resize` 28, `se-resize` 29, `sw-resize` 30, `ew-resize` 31, `ns-resize` 32, `nesw-resize` 33, `nwse-resize` 34, `zoom-in` 35, `zoom-out` 36 | `auto` | yes |  |  |
| 59 | `pointer-events` | `auto` 1, `none` 2 | `auto` | yes |  |  |
| 60 | `transform` | `none` 1 | `none` | no |  | Transform functions are a gap. |
<!-- end -->

These CSS keywords have no number. The compiler writes those that stand for a value, such as 700 for `bold`, and reports the others:

<!-- generated: omitted -->
| Property | CSS keywords left out |
| --- | --- |
| `display` | `inline`, `contents`, `flow-root`, `list-item`, `table`, `inline-table`, `table-caption`, `table-cell`, `table-column`, `table-column-group`, `table-footer-group`, `table-header-group`, `table-row`, `table-row-group` |
| `justify-content` | `left`, `right` |
| `align-items` | `self-start`, `self-end` |
| `align-self` | `self-start`, `self-end` |
| `flex-basis` | `stretch` |
| `width` | `stretch` |
| `height` | `stretch` |
| `min-width` | `stretch` |
| `min-height` | `stretch` |
| `max-width` | `stretch` |
| `max-height` | `stretch` |
| `border-top-width` | `thin`, `medium`, `thick` |
| `border-right-width` | `thin`, `medium`, `thick` |
| `border-bottom-width` | `thin`, `medium`, `thick` |
| `border-left-width` | `thin`, `medium`, `thick` |
| `font-size` | `xx-small`, `x-small`, `small`, `medium`, `large`, `x-large`, `xx-large`, `xxx-large`, `smaller`, `larger` |
| `font-weight` | `normal`, `bold`, `bolder`, `lighter` |
| `text-align` | `justify` |
| `grid-template-columns` | `subgrid`, `auto`, `min-content`, `max-content` |
| `grid-template-rows` | `subgrid`, `auto`, `min-content`, `max-content` |
| `pointer-events` | `all`, `fill`, `stroke`, `painted`, `visible`, `visiblefill`, `visiblestroke`, `visiblepainted`, `bounding-box` |
<!-- end -->

## 9. Chosen differences from CSS

- `display` starts as `block`, not `inline`. There is no inline layout and no browser style sheet that turns containers into blocks.
- `border-*-width` starts as 0, not `medium`. CSS hides that width behind `border-style: none`, which V1 cannot say. Tailwind's Preflight sets 0 too.
- `font-family` starts as `sans-serif`. CSS leaves it to the browser.
- `letter-spacing` percentages are inherited as a length, not as a percentage. Tailwind writes tracking in `em`, which is inherited that way. V1 has no `em`, so the percentage takes its place.
- Every box is `border-box`, and every border is solid. CSS starts with `content-box` and `none`.
- `max-lines` works with every `display` and without `overflow: hidden`. The last line ends in an ellipsis whatever `text-overflow` says.
- An ignored inline override has replaced the earlier one. CSS keeps the earlier declaration.
- `visibility: collapse` acts as `hidden`. CSS Flexbox removes the item but keeps its height, and Chromium does not do that either.
- Margins do not collapse.
- Rows of `inline-block` and the like have no space between the boxes and no height of their own, and text cannot stand in them. CSS places the boxes in a line of text.
- Text with `font-size: 0` has no width. CSS still adds a `letter-spacing` in px between its letters.
- `sticky` measures from the content box of the box that scrolls. The [CSS Position draft](https://drafts.csswg.org/css-position-3/#stickypos-insets) says the padding box, but Chromium 159 and 161 use the content box.
- A grid has at most 10,000 columns and 10,000 rows. CSS Grid lets an implementation set such a limit.
- Font names in the wire have no escapes, and only spaces separate their words.

Values without a form in V1 are in sections 8 and 10.

## 10. What V1 cannot carry

Wire V1 is frozen: its 60 numbers, its value kinds and its reserved byte. A new property needs a number above 60. It, a new kind, a mark or a flag can start in the style table, whose form is not fixed yet, and become an inline override in the next wire version. The list was compared with all properties that the utilities of Tailwind 4.3.5 set. Names with a `-webkit-` prefix are left out when the plain name is listed.

<!-- generated: gaps -->
| CSS | How to add it |
| --- | --- |
| `order` | int32, initial 0 |
| `box-sizing` | enum. Until then every box is border-box |
| `aspect-ratio` | enum auto, or float64 for width / height |
| `justify-items`, `justify-self`, `place-content`, `place-items`, `place-self` | enum with the numbers of align-items and align-self. The place-* names are shorthands of these and align-* |
| `grid-auto-columns`, `grid-auto-rows` | the form of grid tracks |
| `grid-auto-flow` | enum |
| `grid-column-start`, `grid-column-end`, `grid-row-start`, `grid-row-end` | four properties: enum auto, int32 for a line, and a new kind for a span. grid-column and grid-row then set two each |
| `direction` | enum, inherited. Until then start is left and logical names are turned into sides when compiling |
| `object-fit` | enum |
| `object-position`, `background-position`, `transform-origin` | two properties each, for x and y: milli_px or percent_milli |
| `vertical-align` | enum, for spans in text |
| `isolation` | enum |
| `border-top-left-radius`, `border-top-right-radius`, `border-bottom-right-radius`, `border-bottom-left-radius`, `border-start-start-radius`, `border-start-end-radius`, `border-end-end-radius`, `border-end-start-radius` | four properties with the values of border-radius, which then sets all four |
| `border-top-color`, `border-right-color`, `border-bottom-color`, `border-left-color`, `border-inline-color`, `border-block-color`, `border-inline-start-color`, `border-inline-end-color`, `border-block-start-color`, `border-block-end-color` | four properties with the values of border-color, which then sets all four |
| `border-style`, `border-top-style`, `border-right-style`, `border-bottom-style`, `border-left-style`, `border-inline-style`, `border-block-style`, `border-inline-start-style`, `border-inline-end-style`, `border-block-start-style`, `border-block-end-style` | four enums with initial solid. Until then borders are solid, and the compiler turns none and hidden into width 0 |
| `outline`, `outline-width`, `outline-style`, `outline-color`, `outline-offset` | milli_px, enum, color and milli_px |
| `box-shadow` | a list, as a new kind or an entry of the style table. Tailwind's ring and inset ring are shadows too |
| `text-shadow` | the form of box-shadow |
| `background-image` | a gradient: angle, stops and color space, as a new kind or an entry of the style table |
| `background-size`, `background-repeat` | enum, once images can be backgrounds |
| `font-style` | enum, inherited |
| `font-stretch` | percent_milli, inherited |
| `font-variant-numeric` | int32 used as a set of bits, inherited. tabular-nums needs it |
| `font-feature-settings`, `font-variation-settings` | string, inherited |
| `text-decoration-line`, `text-decoration-style`, `text-decoration-color`, `text-decoration-thickness`, `text-underline-offset` | int32 used as a set of bits, enum, color, milli_px and milli_px. Not inherited, but drawn through descendants |
| `text-transform`, `hyphens`, `word-break`, `overflow-wrap`, `text-wrap` | enum, inherited. The compiler can already turn text-wrap: nowrap into white-space when nothing else sets white-space |
| `text-indent` | milli_px or percent_milli, inherited |
| `tab-size` | float64, inherited. Tailwind sets 4 and CSS starts at 8 |
| `user-select` | enum |
| `fill`, `stroke`, `stroke-width` | color, color and milli_px, inherited, for SVG nodes |
| `caret-color`, `accent-color` | enum auto or color, inherited |
| `color-scheme` | enum, inherited. It picks the colors of scroll bars and controls |
| `translate`, `scale`, `rotate` | x and y as milli_px or percent_milli, x and y as float64, degrees as float64. Tailwind v4 sets these, not transform |
| `transition-property`, `transition-duration`, `transition-timing-function`, `transition-delay`, `transition-behavior` | an entry of the style table that names properties, times and a curve |
| `backdrop-filter`, `filter` | one float64 or milli_px property for each function, such as blur |
| `overscroll-behavior`, `overscroll-behavior-x`, `overscroll-behavior-y`, `scroll-behavior`, `scrollbar-gutter`, `scrollbar-width`, `scrollbar-color`, `touch-action` | enum, two colors for scrollbar-color |
| `scroll-snap-align`, `scroll-snap-stop`, `scroll-snap-type` | enum |
| `scroll-margin`, `scroll-margin-inline`, `scroll-margin-block`, `scroll-margin-inline-start`, `scroll-margin-inline-end`, `scroll-margin-block-start`, `scroll-margin-block-end`, `scroll-margin-top`, `scroll-margin-right`, `scroll-margin-bottom`, `scroll-margin-left`, `scroll-padding`, `scroll-padding-inline`, `scroll-padding-block`, `scroll-padding-inline-start`, `scroll-padding-inline-end`, `scroll-padding-block-start`, `scroll-padding-block-end`, `scroll-padding-top`, `scroll-padding-right`, `scroll-padding-bottom`, `scroll-padding-left` | milli_px for each side |
| `appearance`, `field-sizing`, `resize` | enum, if native-looking controls are wanted |
| vw, vh and the svh, lvh and dvh family | a new kind with a unit and an amount, resolved in layout. w-screen and h-screen need it |
| em, ex, ch, lh | the same new kind. em works today only where a percentage refers to the font size: font-size, line-height and letter-spacing |
| calc() that mixes units | a pair of milli_px and percent_milli, which covers the simple linear case |
| currentcolor with an alpha, as in border-current/50 | a color kind that holds an alpha for currentcolor |
| colors outside sRGB, or finer than 8 bits | a color kind with four floats and a color space |
| lengths over 2,147,483.647 px | a 64-bit length. A million rows of 32 px in one box are 15 times too tall, so such lists need virtual scrolling |
| root font scaling | a scale that the host applies to lengths written in rem, which needs a mark on those lengths |
| !important, as in p-4! | a layer above inline in the style table |
| letter-spacing percentages that each descendant resolves | a flag. Tailwind only uses em |
| rules for children, as in space-*, divide-* and the variants * and ** | a mark in the style table for rules that apply to the children of a node |
| variants outside the list of conditions, such as peer-*, first, odd, max-md and container queries | new names in the list |
| CSS variables | not decided. Until then the compiler replaces theme variables by their values |
<!-- end -->

Tailwind also sets these, which are not planned:

<!-- generated: unsupported -->
`-moz-osx-font-smoothing`, `-webkit-box-orient`, `-webkit-font-smoothing`, `animation`, `backface-visibility`, `background-attachment`, `background-blend-mode`, `background-clip`, `background-origin`, `border-collapse`, `border-spacing`, `box-decoration-break`, `break-after`, `break-before`, `break-inside`, `caption-side`, `clear`, `clip-path`, `columns`, `contain`, `container-name`, `container-type`, `content`, `float`, `forced-color-adjust`, `list-style-image`, `list-style-position`, `list-style-type`, `mask-clip`, `mask-composite`, `mask-image`, `mask-mode`, `mask-origin`, `mask-position`, `mask-repeat`, `mask-size`, `mask-type`, `mix-blend-mode`, `perspective`, `perspective-origin`, `table-layout`, `transform-box`, `transform-style`, `will-change`, `zoom`.
<!-- end -->

## 11. Not decided here

- How style tables are encoded, uploaded and combined.
- The byte form of grid tracks, `calc()`, shadows, gradients, transforms and transitions.
- CSS variables.
- Whether an `aria-*` condition reads the property or the accessibility field that React's attribute became.
