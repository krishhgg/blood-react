# Text on the Mac

**Status: shaping works.** [`pkg/coretext`](../../pkg/coretext/src/shaper.blood) is the `Shaper` of the [text engine](text-engine.md) for macOS. Nothing calls it but tests.

## How it works

- `Fonts.Opened` keeps the opened fonts until its `provide` block ends. `Shaper` needs it, and so will the masks of glyphs. Only one thread at a time may use them.
- A **font** is what was asked for: families, size, weight and `letter-spacing`. A **face** is a font of the system in one size. The painter only gets faces.
- Each word is one line of CoreText with a forced direction. CoreText finds the fallback fonts: first in the list of the families, then its own.
- A cluster starts only where no glyph before it belongs to later text, and never inside of a character with its marks. Invisible characters are clusters without glyphs and width.
- Totals are rounded to 1/1000 px and not single glyphs, so a word is off by at most half a thousandth.
- `letter-spacing` turns off ligatures. It is added after each cluster but joined letters and invisible characters.

## Families

As in Chrome: `system-ui` is the font of the system, `sans-serif` is Helvetica, `serif` is Times, `monospace` is Menlo, `cursive` is Apple Chancery and `fantasy` is Papyrus. Chrome doesn't know `ui-sans-serif`, `ui-serif`, `ui-monospace` and `ui-rounded`, so they are skipped. Tailwind lists go on with `system-ui` and Menlo.

If no family of a list is there, we take the font of the system. Chrome takes Times.

The weight of a family is the nearest one by the rules of CSS Fonts. The font of the system has every weight from 1 to 1000. Bold and italic are not faked.

Heights are rounded to whole px. Times, Helvetica and Courier get 15% more ascent, as in browsers on the Mac.

## Compared with Chrome

`scripts/compare-coretext.mjs`, macOS 26.2 and Chrome 159. A text counts only if its height is the same and its width is within 0.02 px for each word.

| Texts | The same |
| --- | --- |
| Latin, 12 font lists at 6 sizes | 626 of 648 |
| Latin, 7 weights | 720 of 756 |
| Latin with `letter-spacing` | 212 of 216 |
| other scripts and emoji | 88 of 162 |
| the same with `letter-spacing` | 22 of 54 |

Known differences:

- **A mark that the font doesn't have**, such as `e\u030b` in Georgia, comes from another font and can have a width of its own.
- **The font of the system** is up to 0.06% narrower or wider at some sizes and weights, most of all at 29.5 px.
- **A soft hyphen** in Apple Chancery: we kern across it.
- **Emoji** below 24 px are 1 px wider. That is what CoreText says.
- **Japanese and Devanagari** come from other fallback fonts or have other tracking. Widths differ by up to 2.3%.
- **Arabic** with `system-ui` is 1 px lower. With `letter-spacing`, digits and commas beside it get some from us but not from Chrome, as [text-engine.md](text-engine.md) explains.
- **`❤` without a variation selector** is a black heart, also if the list has an emoji font. In Chrome it is red with the lists of Tailwind.
- **Kerning with a space:** the comparison takes each word on its own, because the engine shapes words. Chrome kerns some pairs with a space: `AVATAR Type. We Yo To` is 0.5% narrower there in the font of the system.

## Speed and memory

Shaping a word takes 2 to 11 µs in the median (1,000 samples each for five words in Latin, Japanese, Arabic and emoji; the largest one was 653 µs). 150 rounds of opening fonts, shaping and closing kept the process at 5,200 KiB.

**Open:** a font stays open until the end. 300 sizes of one font took 17 MB, so an app that animates the size of a font would grow.
