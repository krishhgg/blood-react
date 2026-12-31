# Text on the Mac

**Status: shaping and drawing of glyphs work.** [`pkg/coretext`](../../pkg/coretext/src/shaper.blood) is the `Shaper` of the [text engine](text-engine.md) and the `GlyphSource` of the painter for macOS. The program in `pkg/app` uses both.

## How it works

- `Fonts.Opened` keeps the opened fonts until its `provide` block ends. `Shaper` and `Masks` need it, and must get the same one. Only one thread at a time may use them.
- A **font** is what was asked for: families, size, weight and `letter-spacing`. A **face** is a font of the system in one size. The painter only gets faces.
- Each word is one line of CoreText with a forced direction. CoreText finds the fallback fonts: first in the list of the families, then its own.
- A cluster starts only where no glyph before it belongs to later text, and never inside of a character with its marks. Invisible characters are clusters without glyphs and width.
- Totals are rounded to 1/1000 px and not single glyphs, so a word is off by at most half a thousandth.
- `letter-spacing` turns off ligatures. It is added after each cluster but joined letters and invisible characters.

## Families

As in Chrome: `system-ui` is the font of the system, `sans-serif` is Helvetica, `serif` is Times, `monospace` is Menlo, `cursive` is Apple Chancery and `fantasy` is Papyrus. Chrome doesn't know `ui-sans-serif`, `ui-serif`, `ui-monospace` and `ui-rounded`, so they are skipped. Tailwind lists go on with `system-ui` and Menlo.

If no family of a list is there, we take the font of the system. Chrome takes Times.

The weight of a family is the nearest one by the rules of CSS Fonts. The font of the system has every weight from 1 to 1000. Bold and italic are not faked.

Heights are rounded to device px, see below. Times, Helvetica and Courier get 15% more ascent, as in browsers on the Mac.

## Drawing glyphs

`Masks` draws one glyph at a time, at one of four places within a device px. The painter keeps the pixels in its atlas. A glyph that is wider or higher than 2048 device px is not drawn.

Chrome's smoothing on the Mac depends on the color of the text, but not on what is behind it. We measured it with 240 colors:

- The first two bits of each channel give a lightness with four steps, `shade` 1 to 4.
- CoreText draws the glyph in black on white with its smoothing, which makes it thicker.
- A curve for each step turns that into coverage. It undoes a gamma of 2, and then corrects for sRGB as if the text had a lightness of 0, 1/7, 2/7 or 3/7 on its opposite. This gives the measured curves to 1 of 255.
- `shade` 0 is the plain coverage. Chrome takes it for `-webkit-font-smoothing: antialiased`. **Not supported yet:** the class `antialiased` of Tailwind, and `-webkit-font-smoothing`. An app always gets smoothed text, and only the tests and the comparison use `shade` 0.

Emoji are drawn with the font in the size that they have on the screen, as small ones have other proportions.

## In a window

`window_tests.blood` in `pkg/coretext_check` takes a text through all parts: shaping, lines, scene, painter and the Metal renderer. It reads the pixels of an offscreen window and compares them with the same glyphs that a few lines put together on the CPU. The text has three fonts, emoji, Arabic and Japanese, and three groups of colors. It is drawn plain, in a clip with round corners, in a group with an opacity of 0.4, and in both, at 1x and at 2x.

No channel of any px was off by more than 2.0 of 255, or by more than 2.4 where the edge of the clip cuts a px (24 pictures with 6,012 to 20,139 px of ink each).

## Compared with Chrome

Three scripts compare us with the Chrome of the same Mac. What differs is recorded in `scripts/known-differences/`, with the versions of macOS and Chrome. They end with 1 if something else differs, or if something known differs in another way.

`scripts/compare-coretext.mjs`, macOS 26.2 and Chrome 159. A text counts only if its height is the same and its width is within 0.02 px for each word.

| Texts | The same |
| --- | --- |
| Latin, 12 font lists at 6 sizes | 626 of 648 |
| Latin, 7 weights | 720 of 756 |
| Latin with `letter-spacing` | 212 of 216 |
| other scripts and emoji | 124 of 162 |
| the same with `letter-spacing` | 40 of 54 |
| emoji, spaces and digits in `Apple Color Emoji` alone | 18 of 18 |

The pixels of single words, in 5 font lists at 5 sizes and weights, and in 6 pairs of colors or with `antialiased`. A word counts only if no channel of any px is off by more than 2 of 255.

| Words | At 1x | At 2x |
| --- | --- | --- |
| smoothed | 294 of 300 | 288 of 300 |
| `antialiased` | 49 of 50 | 48 of 50 |
| emoji at 24, 32 and 48 px | 12 of 12 | 12 of 12 |

The other 21 are in the font of the system at 14 px and 36 px, where some letters are a quarter of a px further left or right. The comparison moves only emoji up or down, because they make their line higher.

Known differences:

- **A mark that the font doesn't have**, such as `e\u030b` in Georgia, comes from another font and can have a width of its own.
- **The font of the system** is up to 0.06% narrower or wider at some sizes and weights, most of all at 29.5 px.
- **A soft hyphen** in Apple Chancery: we kern across it.
- **Japanese and Devanagari** come from other fallback fonts or have other tracking. Widths differ by up to 2.3%, and by up to 2.8% at 2x, where Chrome takes the design for twice the size.
- **Arabic** with `system-ui` is 1 px lower. With `letter-spacing`, digits and commas beside it get some from us but not from Chrome, as [text-engine.md](text-engine.md) explains.
- **`❤` without a variation selector** is a black heart, also if the list has an emoji font. In Chrome it is red with the lists of Tailwind.
- **Kerning with a space:** the comparison takes each word on its own, because the engine shapes words. Chrome kerns some pairs with a space: `AVATAR Type. We Yo To` is 0.5% narrower there in the font of the system.

## Heights and device px

Chrome rounds ascent, descent, line gap and half of what a `line-height` adds to **device** px. On a Retina display that is half a CSS px. `FontRequest.scale` tells the shaper how many device px a CSS px has, and `Span.device_px` tells `pkg/text` what to round to. The font numbers contain the scale, so nothing else has to carry it. Another scale makes all texts and the layout again, so a window that moves to another display is right by itself.

Emoji also depend on it. Below 28 px, a picture of `AppleColorEmoji` is larger than its size: 20 px at 16 px, but 32 px at 32 px. Chrome asks for the size in device px, so the same emoji is 20 px wide at 1x and 16 px at 2x. The room it takes is the width of the picture in whole device px, and not the advance of CoreText, which is often 1 px more. Spaces and digits of that font have the same room, for example with `font-family: "Apple Color Emoji"` alone. Chrome also draws emoji at whole device px, while letters can be at quarters of one. We do the same.

A Chrome with `Emulation.setDeviceMetricsOverride` still rounds to CSS px. Compare only with a Chrome that has `--force-device-scale-factor=2`, as the scripts do.

## Text fields compared with Chrome

`pkg/view/src/field_look.blood` draws what is in a text field: the text or the placeholder, the caret, the selection, the line below what is composed, and the scrolling that keeps the caret visible. `scripts/compare-fields.mjs` compares the pixels of 154 fields with Chrome, in a hidden window that the painter drew. A field counts only if no channel of any of its px is off by more than 2 of 255.

| Fields | At 1x | At 2x |
| --- | --- | --- |
| caret | 31 of 36 | 29 of 36 |
| selection | 9 of 12 | 9 of 12 |
| selection without the focus of the window | 9 of 12 | 9 of 12 |
| without the focus | 10 of 12 | 9 of 12 |
| scrolled to the end | 10 of 12 | 8 of 12 |
| composition | 2 of 24 | 2 of 24 |
| placeholder | 10 of 12 | 9 of 12 |
| other scripts and emoji | 6 of 10 | 6 of 10 |
| text areas | 21 of 24 | 18 of 24 |

Known differences, with how many of the 55 fields at 2x they explain:

- **Letters** have the differences of the list above (23): most are a quarter of a px further left or right.
- **The line below a composition** ends within a px in Chrome. Ours ends at a whole one, so 1 device px at each end has another shade (17, and 5 more that also have the difference of the letters). At 1x this is all that differs in 20 of the 22 fields.
- **The end of a selected line** can be 1 device px further to the right (4). Chrome adds a space that is up to 0.4 px wider than the one of the text.
- **The caret of an empty field** with a `line-height` of 20 px at 14 px is 1 px higher in Chrome (2).
- **Japanese** is wider (2), and **a selection in Arabic** is one row of device px higher or lower (2).
- **The thicker line** of the chosen part of a composition can't be compared, because the debugging protocol has no such part.
- **A selection made with Shift and an arrow key** scrolls only as far as it has to. In Chrome it goes to the middle.

## The first app compared with Chrome

`scripts/compare-app-text.mjs` runs `demos/first-app` with `pkg/app` in a hidden window, clicks and types in it, and reads the pixels of the window at 1x and at 2x. Chrome shows the same app in the same size, and gets the same input. The script compares the box of each text, and what is beside them.

A text counts only if not one px is off by more than 2 of 255. The text field is one of the 9 texts, or of the 18 at the end.

| Step | At 1x | At 2x |
| --- | --- | --- |
| the first picture | 8 of 9 | 9 of 9 |
| counted to 3 | 8 of 9 | 9 of 9 |
| counted below 0 | 8 of 9 | 9 of 9 |
| the caret in the empty field | 8 of 9 | 9 of 9 |
| typed `Café déjà vu, gypsy` | 8 of 9 | 9 of 9 |
| typed with a composition | 7 of 9 | 8 of 9 |
| selected | 8 of 9 | 9 of 9 |
| typed emoji | 8 of 9 | 9 of 9 |
| typed Japanese | 7 of 9 | 8 of 9 |
| typed Arabic | 7 of 9 | 9 of 9 |
| typed more than fits | 7 of 9 | 8 of 9 |
| five entries added | 16 of 18 | 16 of 18 |

What differs at 2x: the ends of the line below the composition (2 px, by at most 23 of 255), the Japanese font in the field and in the list, the letters of a scrolled text a quarter of a px further left or right, and one letter of the long entry in the same way. At 1x, one letter of `Nothing here yet.` is a quarter of a px away in each step, one px of the Arabic text is off by 3 of 255, and the caret after the composition is 1 px further left.

Beside the texts, only px at round corners differ. At 2x these are 224 to 397 px, by at most 8 of 255, or 38 at the blue border of the focused field. At 1x they are 361 to 390 px, by at most 20 or 96. That is the painter's.

The debugging protocol of Chrome puts yellow behind a composition, which no input method does. The script compares only red in that step, since that yellow has as much of it as white.

## Speed and memory

Shaping a word takes 2 to 11 µs in the median (1,000 samples each for five words in Latin, Japanese, Arabic and emoji; the largest one was 653 µs). A mask takes 8 µs on average (3,000 letters at 16 px and 2x; the largest one was 506 µs). 150 rounds of opening fonts, shaping and closing kept the process at 5,200 KiB.

**Open:** a font stays open until the end. 300 sizes of one font took 17 MB, so an app that animates the size of a font would grow.
