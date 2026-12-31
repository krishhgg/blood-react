# Text engine

**Status: design, with a first part built.** [`pkg/text`](../../pkg/text/src/paragraph.blood) breaks shaped text into lines and says where fragments, glyphs, carets and selections are, in both directions. It also has the state of a text field. `pkg/view` uses it for the texts of a tree, and [`pkg/coretext`](coretext.md) is its `Shaper` on the Mac. An experiment that shapes with HarfBuzz comes in a pull request of its own. Numbers on this page that name HarfBuzz are from it. The end of this page lists [what is missing](#what-is-missing).

What the properties mean is in [CSS Text](https://drafts.csswg.org/css-text-3/), [CSS Inline](https://drafts.csswg.org/css-inline-3/) and the [style contract](style-contract.md). This page says how the engine gets there, and where it chooses.

## The idea

A text goes through three steps, and only the second one needs the system:

| Step | In | Out | Where |
| --- | --- | --- | --- |
| `Content` | the strings of the spans, `white-space` | the text as it is shaped, and the way back to the original | `pkg/text` |
| Shaping | words with their font | clusters and font metrics | the system |
| `Paragraph` | text, spans, clusters | widths, lines, fragments, carets, selections | `pkg/text` |

Shaping is the slow step, and its answer does not depend on the width. So a word is shaped once and kept, and another width only adds numbers.

### The border

A **cluster** is `{from, advance, metrics}`: the text from `from` to the next cluster moves the pen by `advance`. `metrics` is a place in a list of `{ascent, descent, line_gap}`, counted from 1, and 0 is the first font of the span. That is all that lines need. Glyphs come beside them. `Paragraph` keeps each at the left end of its cluster, and `glyphs` says where they are drawn, with the hyphens and ellipses that the text does not have. Those are shaped together with the text, so drawing never calls the shaper. A browser draws the text itself and gives none.

A **span** brings what the shaper knows of its font: ascent, descent and line gap in whole device px, and the advances of a space, a hyphen and the least tab. Its `font` is one number for all that changes shapes: families, size, weight, style and `letter-spacing`.

`letter-spacing` is part of the advances. Only the shaper can add it: it turns ligatures off, and Chromium gives none to cursive scripts such as Arabic.

**On the web** a browser is the shaper, and it answers later. `Words.clusters` therefore gives either the clusters or the words that are missing. The caller shapes them, adds them and asks again. In a browser that is one round for a whole commit, and layout sees `Pending` until then. On desktop it happens at once: [`Shaper`](../../pkg/text/src/shaper.blood) is the service that a system implements, and everything is shaped before layout starts. A browser may answer with one cluster for a whole word. Only a caret inside of a word needs more, and asks for it then.

## The texts of a tree

[`Texts`](../../pkg/view/src/text_nodes.blood) in `pkg/view` keeps the paragraphs of a tree. React makes a node for each string and each inline element, and CSS says which of them are one text:

- **In a block container**, neighbours that are strings or inline spans are one text. What is out of the flow or not displayed does not end it.
- **In a flex or grid container**, only neighbouring strings are. Each span is a box of its own, with its content as a text.
- **A span is no inline span** if it has a `display` or holds something other than text. Then it is a box in a block container too.
- **White space** that is all gone after collapsing makes no box.

The first node of a text stands for it in layout, and layout passes over the others. The container is the first span of the paragraph, with its line height, `white-space` and `text-align`. Each string and each span is a span of its own, so a color is looked up only when it is drawn, and a click finds its node.

`update` runs between the styles and layout. It looks at the containers of the nodes that changed and makes only those texts again that have another string, font or order. The lines of the last width are kept for drawing.

`Input` and `TextArea` answer layout here too: one or two lines of their font, 20 zeros wide.

Not there yet: boxes and pictures between the letters of an inline span, the backgrounds, borders and paddings of inline spans, and a `white-space` of their own.

## White space and lines

**White space** follows CSS Text 4.1. Spaces collapse across spans, and a space belongs to the span in which it starts. Two choices where the draft leaves one or browsers agree against it:

- A line end between two CJK characters stays a space, as in Chromium. Firefox removes it.
- `\r` is white space. In `pre` it has no width, and ends a line only together with the `\n` after it. After a space or a tab it belongs to them, so in `pre-wrap` a line can end after it.

At the end of a line, white space that collapses is dropped. In `pre-wrap` it hangs: it does not count for the smallest width, and moves the line only before a line end. With `break-spaces` it takes room and wraps.

**Line breaks** follow [UAX 14](https://www.unicode.org/reports/tr14/) of Unicode 17, changed as in Chromium 159 and 161:

- After spaces a line may always end.
- Two ASCII characters have a table of their own: no break in `and/or`, but one after `?` in a URL, and between `-` and a letter. Firefox has other exceptions, so there is no common answer.
- Small kana may start a line.

Other choices:

- **Soft hyphen:** A line can end there only if the hyphen has room too. If not, it ends earlier. White space may stand between the two: `ab\u00AD cd` shows the hyphen too, but not with `break-spaces`. A soft hyphen at the end of a text shows none. Chromium still counts one for the smallest and the largest width there, and we don't.
- **The separators** U+2028, U+2029 and U+0085 end no line, but a line may end after them. A line never ends between one of them or a letter and a vertical tab, a form feed or a line end. After white space it may end before a vertical tab or a form feed, as in Chromium. Several of these in a row are not exact: in `pre-wrap`, Chromium counts a form feed between white space as white space, and we don't.
- **Tabs** go to the next multiple of 8 spaces. If less than half a `0` is left, they take the one after. That is the draft, Firefox and Chromium 161. Chromium 159 takes half a space. A tab at the end of a line hangs. At the end of a text that is centered or at the right, Chromium 159 leaves the white space out of the width of the line if the tab starts outside of the box, and counts it otherwise. We always count it, so such a line can start further left than in Chromium.
- **The ideographic space** hangs at the end of a line, as in the draft and Firefox. In Chromium it takes room. It is never dropped, and it counts for the smallest and the largest width, as in both browsers.
- **Other wide spaces**, such as U+2003, take room at the end of a line. The draft lets them hang, but neither browser does.
- **Long words** stick out. The contract has no `overflow-wrap`, and without it that is what CSS asks for. A `TextArea` [cuts them](#text-fields).

**Clusters** follow [UAX 29](https://www.unicode.org/reports/tr29/). A line never ends inside of one. All this and the directions below need 23,316 bytes of tables for 205 kinds of characters, in three levels. A lookup reads four arrays: one for each level, and the kinds.

**Checked against data:** `LineBreakTest.txt` has 19,338 strings. 3,173 of them have a control character (general category Cc), which CSS treats in its own way. Of the others, 504 have a letter of a script that needs a dictionary (class SA without marks). The 15,661 that are left were broken with `pre-wrap` in a box without width, and 15,524 break as in Chromium 159, if a cluster is never cut. In 122 of the 137 others there is an ideographic space after a space or a mark, where Chromium does not end a line. The rest have a mark after a zero width space or an ideographic space, or `£(`.

### Heights

A line is as high as the highest span in it, and at least as high as the text itself. All spans around a fragment count, also an outer one without letters there. So does a span of which nothing is left, such as an empty one or a line end that collapsed: it is on the line of what stands before it, or after a line end in the text on the next line, as in Chromium. A span that starts inside of a cluster, such as one with only a mark, counts for the line of that cluster too. What `line-height` adds is halved, and the upper half is rounded down to whole px, as in Chromium.

**Other fonts:** With `line-height: normal`, each font that a line uses counts, as in Chromium and Firefox: `abc` in DejaVu Sans at 16px is 19 px high, and 24 px with `日本` from Noto Sans CJK beside it. The first font of a span always counts. With a `line-height` in px only the first one does. The line gap of another font counts as in Chromium, but not in Firefox. The font of an ellipsis or a hyphen does not count.

A text of which the white-space rules leave nothing has no lines and no height. White space that `pre` keeps does make lines. A line end at the end of the text does not start another line. Both are so in browsers, but wire V1 §8.6 says otherwise, see [proposals](#proposals).

## Spans, fallback, emoji

A word goes on across spans if they have the same `font`. So a color inside of a word breaks no ligature and no joined Arabic letter. A span with another font ends the word, as in Chromium and Firefox.

**Fallback** is the shaper's work: each cluster takes the first font of the list that has all of it. The experiment shapes with the first font and gives what is missing to the next, neighbors together. HarfBuzz makes one cluster of an emoji with its joiners, so it stays whole.

**Arabic at a line end:** A line ends only between words, so no joined letters are cut. If `overflow-wrap` comes, the letters keep their joined shapes, as CSS asks.

## Right to left

A text always has a base direction from left to right, because the contract has no `direction`. Inside of it, [UAX 9](https://www.unicode.org/reports/tr9/) gives each part a level: an odd one runs from right to left. `Content` does this once, and cuts the runs where the level changes. So a word has one direction, and the shaper is told which.

The order of a line comes last, from its levels (rules L1 and L2). Widths and line ends need no order. A line is cut into **fragments** where the span or the direction changes, and the painter draws each from its left end. The hyphen of a soft hyphen is at the left of letters from right to left.

White space at the end of a line follows the base direction, so it is at the right. With `break-spaces` it keeps its direction at the end of a wrapped line. The rules say otherwise, but Firefox does that, and Chromium most of the time.

**Checked against data:** For our base direction, all 256,747 cases of `BidiTest.txt` and all 45,866 of `BidiCharacterTest.txt` are right.

## Ellipsis

`lines(width, max_lines)` stops after that many lines and says if there were more. Then the last one ends in an ellipsis, whatever `text-overflow` says. With `text-overflow: ellipsis`, so does each line that is too long. Only `fragments` knows of that, so layout needs `max-lines` alone.

- What does not fit beside the ellipsis goes, from the right, in either direction of the text. The ellipsis follows what is left.
- The first character always stays. A ligature stays whole, and the hyphen of a soft hyphen goes before the letters beside it. From right to left it is at the left, so there it stays, even without its letters. Chromium does the same.
- The ellipsis has the font of the text itself, without `letter-spacing`, and changes no height.
- White space that hangs does not make a line too long.
- Carets and selections stay where they are without an ellipsis, as in Chromium.

Chromium and Firefox agree on nearly all of this, also that the line stays in its place in centered text. If a line to the right has room for the ellipsis, but only at its left, Chromium lets it stick out, where nobody sees it. Firefox cuts letters, and so do we. If there is no room at all, Firefox shows no ellipsis, and we follow Chromium.

## What is kept

`measure(at, space)` in the `Source` of the layout engine is answered from a `Paragraph` that each text node keeps:

- `MinContent` and `MaxContent` come from `widths()`,
- `Width(w)` from `lines(w)`: the height, and the baselines of the first and the last line.

Nothing else has to change in layout. A text without lines answers with 0 for all.

| Kept | Key | Dropped |
| --- | --- | --- |
| Words | `font` and the exact text | when no text used them for a while |
| `Paragraph` | the text node | when its text, a span or a font changes |
| Lines | the text node | when the width changes |

**Words** end at spaces, and between two ideographs, because CJK has no spaces. There are two maps. When the first one has more than 32,768 clusters, it takes the place of the second one, and what that had is gone. A word that is found in the second one moves back. That is at most about 0.5 MB of clusters and as much again for the texts and the maps (an estimate). A single text can go over the limit, but only until the next one.

A shaper that sees single words cannot kern a letter with a space. In 81 comparisons with real fonts this changed no width. Firefox does the same, and shapes whole runs only for fonts that have rules for the space. That exception is open.

**One keystroke** makes a new `Content` and a new `Paragraph`, and shapes one word. All but the shaping is linear in the text, except for thousands of soft hyphens between letters without a width, and that is fast enough: 0.62 ms for 10,000 characters, and 0.65 ms with 1,000 spans. That is less than 4% of a frame at 60 Hz. An incremental version would save half a millisecond and need a second way to every result.

## Carets and selection

A **stop** is a place for a caret: the start of a cluster. The letters of a ligature share its advance. `place(caret)` gives line, x and baseline. `caret_at(x, y)` gives the nearest one.

A **caret** is an offset and a side, because one offset can have two places. `Before` stays with the character before it, `After` with the one after it. That decides between the end of a line and the start of the next one.

Where the direction changes, browsers differ. In `ab אבג`, the offset after the space has a place right of the space and one at the far right, beside א:

- **Chromium** has one place for each offset: beside the part from left to right. The ends of a line count as such a part. A click at the other place gives the offset that belongs there.
- **Firefox** gives the offset of the clicked letter, and draws the caret beside it.

The draft leaves this open, so we do as Chromium does. The side decides only between two parts that run in the same direction, such as a number and the end of the line.

Offsets inside are UTF-8. `utf16_offset` and `utf8_offset` translate for JavaScript, and `source_offset` and `text_offset` lead through collapsed white space.

**Selection:** `selection(from, to)` gives one rectangle for each fragment that has a part of it, as high as the line. A selection across a change of direction has a gap, as in browsers.

## Text fields

[`Editor`](../../pkg/text/src/editor.blood) is the state of an `Input` or a `TextArea`: the text, the selection, what an input method composes, and what can be undone. [`FieldLayout`](../../pkg/text/src/field.blood) is its text on the screen. Neither knows a window or a clipboard. An `Input` is a text with `pre`, and a `TextArea` one with `pre-wrap`. An empty text and one that ends with a line end get a zero width space, so that the caret has a line to stand on.

**Long words** are cut in a `TextArea`, as in browsers, where `overflow-wrap: break-word` is the default there. A word that does not fit in a line of its own starts on a new line and goes on in the next ones, cut between clusters and never inside of a ligature. The kept paragraph is only for one width then. The tests have 17 texts that are cut where Chromium 159 cuts them. The caret after white space that sticks out stays inside of the line.

The rules are those of the Mac. [`compare-field.mjs`](../../scripts/compare-field.mjs) compares the text, the selection and the caret after each command with what an `NSTextView` of macOS 26.2.0 did ([record](../../text/v1/field-mac.json)). The record has 912 cases with 3,924 commands. 3,849 of these are compared, because the 19 cases that differ on purpose stop at their first difference. The system has two halves for text, TextKit 1 and 2, which differ in 553 of the cases, mostly in the side of a caret where a line wraps. Ours has to be as one of them. Those 19 differ from both, and the script names them with a reason.

- **Without shift**, left and right go to the edge of a selection. Longer motions start from that edge, but down goes on below the start of the selection.
- **With shift**, the end of the selection moves. A motion to the edge of a line, a paragraph or the text only makes a selection larger, also over several lines: Shift+Cmd+Left and then Shift+Cmd+Right select the line. That is TextKit 1's rule, and Chromium's on the Mac. TextKit 2 can make it smaller. A selection that ends after a line end is at the end of that line. By words and paragraphs, the end stops where the selection started before it grows on the other side. A click with shift moves the nearer end.
- **Up** on the first line goes to the start of the text, and down on the last one to its end. Several in a row keep their column, also when a selection ends or there is no line to go to.
- **A caret never stands inside of a character.** One that is set there goes to its start. An edit can join what stands around it, as when a letter is typed before a mark or what stood between two halves of a flag is deleted. The caret is then before the new character.
- **The system can name a part of the text** that a new one takes the place of, as when it corrects a word. Such a part is taken as it is, also if it starts or ends inside of a character, as the Mac does, because an input method can change a part of one. The caret still goes to an edge. If it was at another place, it stays with its text.
- **Left and right** follow the screen. In a line with both directions they pass one letter at each step, whatever its direction. With shift, the first step takes the letter that is passed. The next ones stay in its direction, and where they leave a part that runs the other way, the whole part is selected. So a selection never jumps back. By words they follow the text.
- **Deleting** to the end of a line or a paragraph deletes one character if the caret is there already. So Ctrl+K joins two lines. Deleting to the start then does nothing. Symbols such as `=` are words when they are deleted, but not when the caret moves.
- **A double click** selects the word under the pointer, a triple click a paragraph with its line end. The caret is then on the next line. Dragging then goes on by words or paragraphs.
- **Undo:** What is typed at one place is one step: letters, line ends, what is composed, and what backspace takes back. A step ends when something is typed at another place, after undo and redo, or when a word or a selection is deleted or replaced, or a text is pasted. Each character that is deleted forward is a step. There are at most 1,000 steps and 16 MB of text.

**React's value wins.** `set_text` does nothing if the text is the same, so what is typed is shown at once and stays. Another value takes its place, the caret goes to the end as in browsers, and nothing can be undone. A line end becomes `\n`. An `Input` drops line ends in a value, and makes spaces of those that are pasted.

Different from the Mac on purpose:

- Words of Chinese and Japanese are single ideographs, because their words need a dictionary.
- Where the direction of a text changes, a selection still goes on letter by letter. The one of the Mac jumps or stands still.
- A motion to an edge never makes a selection smaller, and the end that it moved goes on. After it, TextKit 1 can move the other end. Shift+Down from the end of a wrapped line goes on by one line, and in TextKit 2 by two.
- When a selection by words shrinks to nothing, the next motion goes on from there. TextKit 2 does not stop there, and TextKit 1 still knows the other end.
- A double click within half a letter of the outer edge of a line from the right selects the word there. TextKit 1 selects the one at the other end of the line, and TextKit 2 both. No case has that, because the record has no clicks.
- A selection takes whole characters at both ends. On the Mac, one that starts at the edge of a character can end inside of one, and typing then takes that apart.
- A motion ends a composition. The keys that move in it go to the input method.
- Undo gives back the caret as it was before a character was deleted forward. The Mac puts it after the character.

Not there yet:

- Ctrl+Y, which puts back what Ctrl+K deleted, and Ctrl+T.
- A selection that shows line ends.

## Numbers

Advances are 1/1000 px in `i32`, sums are `i64`. Nothing is a float.

**A text always fits in the width it reports.** Three rules give that:

1. The shaper rounds running totals of a word, not single glyphs. So a word is off by at most half a thousandth, however long it is.
2. Widths and lines add the same whole numbers.
3. A line fits if its length, rounded up to 1/64 px, is at most 1/64 px more than the space, rounded down. That is Chromium's rule: it gave the exact limit in 52 of 52 tries. What fits exactly always fits by this rule too.

**This is a rule for layout too:** a box that measures itself with a text has to use it. `width + 1000/64` is the same for a space of whole 1/64 px. For others it lets a line be up to 1/64 px longer than Chromium does, because Chromium rounds the space down first.

Chromium rounds each span of a line up, and we round the line once. So a line with several spans can end elsewhere if it is within a few 1/64 px of its space.

**Device pixels:** The painter gets x of a fragment and adds the advances of the glyphs in 1/1000 px. Only then it multiplies with the scale. Baselines go to whole device pixels, and x to a quarter of one, so each glyph has at most four pictures in the atlas. Advances are not hinted, so a text has the same lines at each scale.

## Fonts and memory

At the start only the first family is opened, and only when a text asks for it. Other fonts of a list are opened when a character needs them. The files are mapped, not read.

- **A missing family** is skipped. The end of each list is the default font of the system, then the ones the system names for a character.
- **Weight and size:** the nearest weight by the rules of [CSS Fonts](https://drafts.csswg.org/css-fonts-4/#font-style-matching). A bold or italic that a family doesn't have is not faked at first.
- **Fonts of an app** come as `.ttf` or `.otf`. The compiler unpacks `.woff2`, because doing it in the app needs the whole font in memory: 37 MB for one CJK font, above the budget for the whole app.
- **Glyph pictures:** one atlas with 1 byte per pixel that starts at 512×512 and grows to 2048×2048 (4 MB). Color emoji get a second one when the first is drawn.

Measured on Linux, Arm: HarfBuzz and the first font with its metrics take 0.66 ms and 168 KB. Fontconfig takes about 4 ms to start and find a family (5 runs, 3.8 to 4.3 ms, 22 fonts). A machine with many fonts was not tried. Both are inside of the 30 ms, but Fontconfig should start on another thread, beside the JavaScript.

## On Wasm

`compare-text.mjs --wasm` gives the record to the engine as a Wasm module. All answers are the same bytes as on native.

**Speed:** `compare-text.mjs --measure`, on an Arm server with 16 cores that did other work, at a load of about 10. Letters have fixed advances here, so this is our own work without a shaper. Medians in microseconds, each the middle one of three runs:

| Text | Step | Native | Chromium 159 | the same, small build |
| --- | --- | --- | --- | --- |
| a word | from nothing | 0.69 | 1.9 | 2.3 |
| | other width | 0.07 | 0.30 | 0.55 |
| 100 characters | one keystroke | 6.5 | 12 | 11 |
| 10,000 characters | from nothing | 631 | 960 | 908 |
| | other width | 21 | 32 | 41 |
| | one keystroke | 616 | 903 | 839 |
| 10,000 in 1,000 spans | one keystroke | 649 | 954 | 910 |

The small build is made with `--opt z --lto full`, the other with `--release` alone. Native has 1,000 samples in each run. Chromium has 31 batches, because its clock is coarse, and the small build had only one run, at twice the load. Node 22 has an older V8 and takes up to 30% longer than Chromium.

**Size** in bytes. Each module also has the test program of `tree_check`, about 88,000 bytes of code in the normal build. These sizes are older than the current code, and CI does not check them. The last changes to `pkg/core` came later and add about 26,000 bytes to each module of the normal build. The word classes came later too, with 2,960 bytes of tables, and so did the last changes to `pkg/text` and `pkg/layout`.

| Module | `--release` | gzip | Brotli | `--opt z --lto full` | gzip | Brotli |
| --- | --- | --- | --- | --- | --- | --- |
| `pkg/core` | 375,186 | 123,126 | 95,605 | 218,843 | 85,033 | 69,836 |
| and `pkg/text` | 475,567 | 161,893 | 125,503 | 298,575 | 117,529 | 95,958 |
| and `pkg/layout` | 531,037 | 183,278 | 141,625 | 323,716 | 129,329 | 106,215 |
| and both | 631,224 | 221,799 | 171,538 | 402,949 | 161,896 | 131,887 |

Text adds 100,381 bytes to the normal build: about 41,000 of code of its own, 20,356 of tables at that time, and most of the rest is code of `std` for its types. All three leave 368,776 of the 1,000,000 bytes, and 597,051 in the small build. On long texts it is as fast but for another width, so it is the better one for the web. Smaller tables would save at most 13,000 bytes, or 1,100 after Brotli, and need work at the start and 19 KB of memory. That is not worth it.

## The oracle

[`text-chromium.mjs`](../../scripts/text-chromium.mjs) asks Chromium for the advances of each cluster, the lines, heights, widths and offsets at points, the boxes of selected parts and where a line is cut. [`compare-text.mjs`](../../scripts/compare-text.mjs) gives `pkg/text` the same advances, so only our rules are compared. The record has 150 cases and 300 random texts with 4,055 lines. They agree within 0.1 px and 1/10,000 of the width, and 1/64 px more for each part after the sixth, because Chromium rounds each part up. 12,000 more random texts agree with Chromium 159, and 6,000 with 161. Offsets with `line-height: normal` and the lines of selections were added later, and agree in 2,700 more texts with 159 and 1,800 with 161. After a check of offsets at the start of a text was made stricter, 7,000 new texts agreed with 159 and 8,000 with 161. CI uses the record. The page finds out which font a character has by the height of a line with only this character. A third of the random texts has `line-height: normal`. The record keeps a hash of what the page asks and of the fonts, so a page that asks something else needs a new record.

**What it leaves out.** Lines, heights and widths are compared in all texts but those of the first two rows.

| Left out | Why |
| --- | --- |
| texts where up to 6/64 px more or less space gives Chromium's answer (23 of the first 18,000) | a line or a tab exactly fits, and Chromium rounds each part |
| the smallest width, if a hyphen starts a span, or if a text from right to left has one anywhere | in `waffle<span>-1</span>` Chromium's lines can break after the hyphen, but its smallest width does not count that. Ours does, as CSS asks |
| offsets within 0.7 px of the next one | Chromium seems to round the ends of parts to whole px |
| offsets in texts with spans, or with letters higher than the line | letters reach into other lines, and Chromium takes the one drawn last |
| `break-spaces`, right to left, more than one line, also if `max-lines` hides it: offsets, selections, ellipses | the side of the last space seems to depend on what comes next. We keep its direction, as Firefox does |
| `pre-wrap`, right to left: offsets but on the last line, selections that start or end between two spaces | Chromium has the order of spaces that stick out the other way around |
| selections beside a soft hyphen; right to left, in all of the text | Chromium gives the box of the hyphen to characters near it |
| soft hyphens in texts that can end in an ellipsis, and ligatures there | Chromium does not say where the hyphen is, or which letters are one |
| ellipses that are not inside of a part with one span, direction and script | a cut between two parts cannot be seen in the page |
| the ellipsis of `max-lines` in a line that does not start at the left | Chromium's sticks out, see [above](#ellipsis) |
| `pre-wrap`: tabs in centered lines and in lines to the right, which the random texts do not have | Chromium moves a line whose white space with a tab sticks out. Firefox and the draft do not |
| offsets inside of a Devanagari syllable | Chromium can put a caret there, and for UAX 29 it is one character |
| an ellipsis in a line that has room, if the line and the space dropped after it are as wide as the box within 2/64 px | Chromium cuts such a line. With 1/64 px more or less space it does not |
| an ellipsis that fits after the whole line | nothing is cut then, so the page cannot see it |
| the ideographic space where it has no room | in Chromium it does not hang |
| the font of a hyphen, if it is another one than the first | no recorded text has one. A page of its own showed that it changes no height |

Offsets and selections are asked for only in texts without an ellipsis. Tests in Blood hold our rule in the rows that are choices.

### Firefox

Measured once, with Firefox 162.0.1 and 1,000 random texts (seeds 9500001 to 9501000) in a changed copy of the page. It is not part of any check. Ellipses are not compared, because Firefox does not show where it cuts. 179 texts agree with ours in all numbers, 821 differ. A text can have several causes. For each one we gave our engine Firefox's rule, or allowed the difference, and counted the texts that agree only with it:

| Cause | Texts |
| --- | --- |
| Firefox does not round half of what `line-height` adds to whole px | 603 |
| a line can end after `/` before a letter: `and/or`, URLs | 173 |
| `pre-wrap`: white space that hangs is cut at the edge, or counts for `text-align` | 146 |
| advances are whole 1/60 px, so long lines differ by up to 1 px | 135 |
| no line end after a Hebrew hyphen: `בית־ספר` | 44 |

Five smaller causes have 2 to 34 texts each. 76 texts are not explained.

**Where both browsers agree against us:** We asked Chromium 159 the same 1,000 texts, and both browsers the 134 cases and 127 texts with wide spaces and stray marks. In the random texts and the cases there was nothing. The other texts showed the two rules for [wide spaces](#white-space-and-lines), which we took over, and one thing that we left: browsers end a line between a space and a combining mark after it. For UAX 29 the two are one character.

## Rejected

- **Shaping whole paragraphs and again at each line end**, as Chromium does. It is exact with kerning around spaces, but a keystroke shapes everything, and each width needs the shaper. On the web that would be a round trip for each width.
- **HarfBuzz in Wasm for the web.** The browser draws the text, and only its own widths match that. It would also need the font files.
- **Text layout of the system** (CoreText lines, DirectWrite layouts). Each breaks lines in its own way, and the web would have none.
- **ICU.** Its data alone has about 30 MB in Ubuntu, and Chromium changes its rules anyway.

## What is missing

Thai, Lao, Khmer and Burmese need a dictionary to find words. Without one, their lines end only at spaces and other sure places, and `needs_dictionary` says so.

Steps 1 to 7 are what this page describes, and they exist.

| Step, each a pull request | Check |
| --- | --- |
| 8. `Source.measure` for text in the tree, with `Pending` | layout pages with real text against Chromium |
| 9. The Linux shaper: Fontconfig, fallback, `letter-spacing`, glyphs for the painter | widths against Chromium, memory and start time |
| 10. CoreText, then DirectWrite | the same widths with the same font files |
| 11. The browser as shaper | the oracle's texts, in the page |
| 12. `overflow-wrap` as a style, and the fields in a window | with the slice for editing |

**Open questions:**

- An empty span with a padding. We ignore the padding.
- Fonts with rules for the space, such as some Arabic ones in Nastaliq.

## Proposals

They change other pages. The first two go there with step 8:

1. **Wire V1 §8.6** gives a text that ends in a line end one more, empty line. Browsers don't. Proposal: only for TextArea.
2. **Wire V1 §8:** say that measured advances contain `letter-spacing`.
3. **The next wire version:** add `overflow-wrap`, because TextArea needs `break-word` and Tailwind has `break-words`. The 60 properties of V1 stay as they are. `word-break` and `hyphens` can wait.
