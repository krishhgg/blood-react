# Text engine

**Status: design, with a first part built.** [`pkg/text`](../../pkg/text/src/paragraph.blood) breaks shaped text into lines and says where fragments, carets and selections are, in both directions. An [experiment](../../spikes/text-shaping/src/shaper.blood) shapes with HarfBuzz on Linux. Nothing calls either but tests. The end of this page lists [what is missing](#what-is-missing).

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

A **cluster** is `{from, advance, metrics}`: the text from `from` to the next cluster moves the pen by `advance`. `metrics` is a place in a list of `{ascent, descent, line_gap}`, counted from 1, and 0 is the first font of the span. That is all that lines need. Glyph numbers and offsets stay with the shaper. The painter gives it a fragment and gets glyphs, so a layout in Wasm never sees one.

A **span** brings what the shaper knows of its font: ascent, descent and line gap in whole px, and the advances of a space, a hyphen and the least tab. Its `font` is one number for all that changes shapes: families, size, weight, style and `letter-spacing`.

`letter-spacing` is part of the advances. Only the shaper can add it: it turns ligatures off, and Chromium gives none to cursive scripts such as Arabic.

**On the web** a browser is the shaper, and it answers later. `Words.clusters` therefore gives either the clusters or the words that are missing. The caller shapes them, adds them and asks again. In a browser that is one round for a whole commit, and layout sees `Pending` until then. On desktop it happens at once. A browser may answer with one cluster for a whole word. Only a caret inside of a word needs more, and asks for it then.

## White space and lines

**White space** follows CSS Text 4.1. Spaces collapse across spans, and a space belongs to the span in which it starts. Two choices where the draft leaves one or browsers agree against it:

- A line end between two CJK characters stays a space, as in Chromium. Firefox removes it.
- `\r` is white space. In `pre` it has no width.

At the end of a line, white space that collapses is dropped. In `pre-wrap` it hangs: it does not count for the smallest width, and moves the line only before a line end. With `break-spaces` it takes room and wraps.

**Line breaks** follow [UAX 14](https://www.unicode.org/reports/tr14/) of Unicode 17, changed as in Chromium 159 and 161:

- After spaces a line may always end.
- Two ASCII characters have a table of their own: no break in `and/or`, but one after `?` in a URL, and between `-` and a letter. Firefox has other exceptions, so there is no common answer.
- Small kana may start a line.

Other choices:

- **Soft hyphen:** A line can end there only if the hyphen has room too. If not, it ends earlier.
- **Tabs** go to the next multiple of 8 spaces. If less than half a `0` is left, they take the one after. That is the draft, Firefox and Chromium 161. Chromium 159 takes half a space.
- **Other wide spaces**, such as the ideographic one, hang at the end of a line, as in the draft and Firefox. In Chromium they don't.
- **Long words** stick out. The contract has no `overflow-wrap`, and without it that is what CSS asks for.

**Clusters** follow [UAX 29](https://www.unicode.org/reports/tr29/). A line never ends inside of one.

All this and the directions below need 20,356 bytes of tables for 169 kinds of characters, in three levels. A lookup reads three arrays.

**Checked against data:** Of the 19,338 strings in `LineBreakTest.txt`, 3,301 have control characters or a space that hangs, and 504 have a script that we refuse. Of the 15,533 others, 15,433 break as in Chromium 159, if a cluster is never cut. The rest have a mark after a zero width space, an ideographic space or U+FFFC.

### Heights

A line is as high as the highest span in it, and at least as high as the text itself. All spans around a fragment count, also an outer one without letters there. What `line-height` adds is halved, and the upper half is rounded down to whole px, as in Chromium.

**Other fonts:** With `line-height: normal`, each font that a line uses counts, as in Chromium and Firefox: `abc` in DejaVu Sans at 16px is 19 px high, and 24 px with `日本` from Noto Sans CJK beside it. The first font of a span always counts. With a `line-height` in px only the first one does. The line gap of another font counts as in Chromium, but not in Firefox. The font of an ellipsis or a hyphen does not count.

A text without letters has no lines and no height. A line end at the end of the text does not start another line. Both are so in browsers, but wire V1 §8.6 says otherwise, see [proposals](#proposals).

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
- The first character always stays. A ligature stays whole, and the hyphen of a soft hyphen goes first.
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

**One keystroke** makes a new `Content` and a new `Paragraph`, and shapes one word. All but the shaping is linear in the text, and that is fast enough: 0.60 ms for 10,000 characters, and 0.64 ms with 1,000 spans. That is less than 4% of a frame at 60 Hz. An incremental version would save half a millisecond and need a second way to every result.

## Carets and selection

A **stop** is a place for a caret: the start of a cluster. The letters of a ligature share its advance. `place(caret)` gives line, x and baseline. `caret_at(x, y)` gives the nearest one.

A **caret** is an offset and a side, because one offset can have two places. `Before` stays with the character before it, `After` with the one after it. That decides between the end of a line and the start of the next one.

Where the direction changes, browsers differ. In `ab אבג`, the offset after the space has a place right of the space and one at the far right, beside א:

- **Chromium** has one place for each offset: beside the part from left to right. The ends of a line count as such a part. A click at the other place gives the offset that belongs there.
- **Firefox** gives the offset of the clicked letter, and draws the caret beside it.

The draft leaves this open, so we do as Chromium does. The side decides only between two parts that run in the same direction, such as a number and the end of the line.

Offsets inside are UTF-8. `utf16_offset` and `utf8_offset` translate for JavaScript, and `source_offset` and `text_offset` lead through collapsed white space.

**Selection:** `selection(from, to)` gives one rectangle for each fragment that has a part of it, as high as the line. A selection across a change of direction has a gap, as in browsers.

What builds on these, and is not there yet:

- **Up and down:** `caret_at` with the x of the first caret and the baseline of the next line. By character: the next stop. By word: the word rules of UAX 29, which need another property.
- **Input** is a text with `pre`, one line that scrolls. **TextArea** is one with `pre-wrap` and `overflow-wrap: break-word`. It has a last empty line after a line end.
- **IME:** the composed text is put into the value at the selection as a span with an underline. It has the same font, so the shapes don't change. Layout sees an ordinary text.

## Numbers

Advances are 1/1000 px in `i32`, sums are `i64`. Nothing is a float.

**A text always fits in the width it reports.** Three rules give that:

1. The shaper rounds running totals of a word, not single glyphs. So a word is off by at most half a thousandth, however long it is.
2. Widths and lines add the same whole numbers.
3. A line fits if its length, rounded up to 1/64 px, is at most 1/64 px more than the space, rounded down. That is Chromium's rule: it gave the exact limit in 52 of 52 tries. What fits exactly always fits by this rule too.

**This is a rule for layout too:** a box that measures itself with a text has to use it. `width + 1000/64` is the same for a space of whole 1/64 px. For others it lets a line be up to 1/64 px longer than Chromium does, because Chromium rounds the space down first.

Chromium rounds each span of a line up, and we round the line once. So a line with several spans can end elsewhere if it is within a few 1/64 px of its space.

**Device pixels:** The painter gets x of a fragment and adds the advances of the glyphs in 1/1000 px. Only then it multiplies with the scale. Baselines go to whole device pixels, and x to a quarter of one, so each glyph has at most four pictures in the atlas. Advances are not hinted. A text then has the same lines at each scale.

## Fonts and memory

At the start only the first family is opened, and only when a text asks for it. Other fonts of a list are opened when a character needs them. The files are mapped, not read.

- **A missing family** is skipped. The end of each list is the default font of the system, then the ones the system names for a character.
- **Weight and size:** the nearest weight by the rules of [CSS Fonts](https://drafts.csswg.org/css-fonts-4/#font-style-matching). A bold or italic that a family doesn't have is not faked at first.
- **Fonts of an app** come as `.ttf` or `.otf`. The compiler unpacks `.woff2`, because doing it in the app needs the whole font in memory: 37 MB for one CJK font, above the budget for the whole app.
- **Glyph pictures:** one atlas with 1 byte per pixel that starts at 512×512 and grows to 2048×2048 (4 MB). Color emoji get a second one when the first is drawn.

Measured on Linux, Arm: HarfBuzz and the first font with its metrics take 0.66 ms and 168 KB. Fontconfig takes about 4 ms to start and find a family (5 runs, 3.8 to 4.3 ms, 22 fonts). A machine with many fonts was not tried. Both are inside of the 30 ms, but Fontconfig should start on another thread, beside the JavaScript.

## What the experiment says

[`compare.mjs`](../../spikes/text-shaping/compare.mjs) asks HarfBuzz 8.3 and Chromium 159 for the widths of 27 texts at 3 sizes, with the same font files: DejaVu Sans, Noto Sans Devanagari, Noto Sans CJK and Noto Emoji. HarfBuzz reads advances from the font alone, without FreeType.

| How Chromium is asked | Within 0.02 px |
| --- | --- |
| `geometricPrecision`, no trimming of CJK punctuation | 79 of 81 |
| the same without kerning on both sides | 79 of 81 |
| the same, but HarfBuzz gets single words | 79 of 81 |
| single words with `letter-spacing: 1.3px` | 75 of 81 |
| the initial values | 4 of 81 |

The two texts that miss 0.02 px have parts in both directions, and Chromium rounds each up. They are off by 0.023 px at most.

**`letter-spacing`** turns off the ligatures (`liga`, `clig`, `calt`), and adds the same to each cluster but to joined letters. Latin with ligatures and Arabic words are as in Chromium. The six others are two texts with digits, commas or brackets beside Arabic letters. Chromium gives those no space either. Firefox does, and so does CSS, which only excepts letters that are joined. We follow CSS.

The last row has two reasons:

- **Hinting.** Chromium on Linux at scale 1 rounds each advance to whole px. That makes a sentence of 673 px 12 px wider. We don't do that. We expect no such difference on macOS, Windows or at higher scales, where Chromium uses fractions, but we have only tried Linux.
- **`text-spacing-trim`.** Chromium takes half of the space out of CJK punctuation that meets, 26 px in `「引用」、（注）` at 29.5px. We don't at first. It needs the feature `chws` or `halt` in the shaper, and no change behind the border.

Not tried: color fonts, variable weights, vertical text, CoreText and DirectWrite.

## Speed

`compare.mjs --measure`: 1,000 samples each on an Arm server with 16 cores that did other work, at a load of 25. From the string to the height, with HarfBuzz and DejaVu Sans, in microseconds. The largest values are other processes.

| Text | Step | min | median | p99 | max |
| --- | --- | --- | --- | --- | --- |
| a word | from nothing | 2.9 | 3.1 | 3.3 | 1,028 |
| | words kept | 2.0 | 2.1 | 2.3 | 1,083 |
| | other width | 0.07 | 0.08 | 0.09 | 0.12 |
| | one keystroke | 3.2 | 3.5 | 5.1 | 1,016 |
| 100 characters | from nothing | 19 | 19 | 27 | 3,032 |
| | words kept | 6.8 | 7.0 | 7.5 | 3,015 |
| | other width | 0.23 | 0.26 | 0.28 | 5.0 |
| | one keystroke | 9.0 | 9.4 | 15 | 3,022 |
| 10,000 characters | from nothing | 1,151 | 1,161 | 1,240 | 4,232 |
| | words kept | 496 | 503 | 515 | 1,095 |
| | other width | 18 | 20 | 23 | 26 |
| | one keystroke | 595 | 602 | 622 | 875 |
| 10,000 in one word | from nothing | 941 | 956 | 970 | 1,030 |
| | one keystroke | 931 | 945 | 1,009 | 1,102 |
| 10,000 in 1,000 spans | from nothing | 1,204 | 1,214 | 1,231 | 1,345 |
| | words kept | 539 | 543 | 550 | 603 |
| | other width | 30 | 33 | 37 | 40 |
| | one keystroke | 632 | 642 | 695 | 4,727 |

"From nothing" is without kept words. The font is open. The words come from a list of 2,000, so a long text repeats some. The spans have the same font, as in a code editor that only changes colors, and most start inside of a word.

## The oracle

[`text-chromium.mjs`](../../scripts/text-chromium.mjs) asks Chromium for the advances of each cluster, the lines, heights, widths and offsets at points, the boxes of selected parts and where a line is cut. [`compare-text.mjs`](../../scripts/compare-text.mjs) gives `pkg/text` the same advances, so only our rules are compared. The record has 128 cases and 300 random texts with 3,943 lines. They agree within 0.1 px and 1/10,000 of the width, and 1/64 px more for each part after the sixth, because Chromium rounds each part up. 12,000 more random texts agree with Chromium 159, and 6,000 with 161. CI uses the record.

The page finds out which font a character has by the height of a line with only this character. A third of the random texts has `line-height: normal`.

**What it leaves out.** Lines, heights and widths are compared in all texts but those of the first two rows.

| Left out | Why |
| --- | --- |
| texts where up to 6/64 px more or less space gives Chromium's answer (23 of the 18,000) | a line or a tab exactly fits, and Chromium rounds each part |
| the smallest width, if a hyphen starts a span or a part in another direction | in `waffle<span>-1</span>` Chromium's lines can break after the hyphen, but its smallest width does not count that. Ours does, as CSS asks |
| offsets within 0.7 px of the next one | Chromium seems to round the ends of parts to whole px |
| offsets in texts with spans, or with letters higher than the line | letters reach into other lines, and Chromium takes the one drawn last |
| `break-spaces`, right to left, more than one line: offsets, selections, ellipses | the side of the last space seems to depend on what comes next. We keep its direction, as Firefox does |
| `pre-wrap`, right to left: offsets but on the last line, selections that start or end between two spaces | Chromium has the order of spaces that stick out the other way around |
| selections beside a soft hyphen; right to left, in all of the text | Chromium gives the box of the hyphen to characters near it |
| soft hyphens in texts that can end in an ellipsis, and ligatures there | Chromium does not say where the hyphen is, or which letters are one |
| ellipses that are not inside of a part with one span, direction and script | a cut between two parts cannot be seen in the page |
| the ellipsis of `max-lines` in a line that does not start at the left | Chromium's sticks out, see [above](#ellipsis) |
| the font of a hyphen, if it is another one than the first | no recorded text has one. A page of its own showed that it changes no height |

Offsets and selections are asked for only in texts without an ellipsis. Tests in Blood hold our rule in the rows that are choices.

## Rejected

- **Shaping whole paragraphs and again at each line end**, as Chromium does. It is exact with kerning around spaces, but a keystroke shapes everything, and each width needs the shaper. On the web that would be a round trip for each width.
- **HarfBuzz in Wasm for the web.** The browser draws the text, and only its own widths match that. It would also need the font files.
- **Text layout of the system** (CoreText lines, DirectWrite layouts). Each breaks lines in its own way, and the web would have none.
- **ICU.** Its data alone has about 30 MB in Ubuntu, and Chromium changes its rules anyway.
- **Hinted advances.** Lines would break differently on each screen.

## What is missing

Refused by name: Thai, Lao, Khmer and Burmese, which need a dictionary to find words.

| Step, each a pull request | Check |
| --- | --- |
| 1. Unicode tables and break rules | `LineBreakTest`-like samples on native and VM |
| 2. White space, lines, carets | unit tests on both |
| 3. The oracle | 428 recorded texts, CI |
| 4. Kept words | unit tests |
| 5. The experiment | `compare.mjs` |
| 6. `text-overflow` and `max-lines` | more cases for the oracle, `-webkit-line-clamp` in Chromium |
| 7. UAX 9: order, carets with a side, selection | `BidiTest.txt`, and the Arabic and Hebrew texts of the oracle with places |
| 8. `Source.measure` for text in the tree, with `Pending` | layout pages with real text against Chromium |
| 9. The Linux shaper: Fontconfig, fallback, `letter-spacing`, glyphs for the painter | widths against Chromium, memory and start time |
| 10. CoreText, then DirectWrite | the same widths with the same font files |
| 11. The browser as shaper | the oracle's texts, in the page |
| 12. `overflow-wrap`, Input, TextArea and IME | with the slice for editing |

Steps 1 to 7 exist.

**Open questions:**

- An empty span with a padding or a larger `line-height`. We ignore it.
- Fonts with rules for the space, such as some Arabic ones in Nastaliq.

## Proposals

They change other pages. The first two go there with step 8:

1. **Wire V1 §8.6** gives a text that ends in a line end one more, empty line. Browsers don't. Proposal: only for TextArea.
2. **Wire V1 §8:** say that measured advances contain `letter-spacing`.
3. **The next wire version:** add `overflow-wrap`, because TextArea needs `break-word` and Tailwind has `break-words`. The 60 properties of V1 stay as they are. `word-break` and `hyphens` can wait.
