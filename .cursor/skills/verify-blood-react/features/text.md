# Text

Contributors can check where `pkg/text` breaks a text into lines, how large it is, and where carets and selections are, and compare that with a real browser. No app uses the package yet.

## Sub-features

- `text-recorded` compares the texts in `text/v1/chromium.json` with `pkg/text`: 141 cases and 300 random ones, in Latin, CJK, Arabic, Hebrew, Devanagari and emoji. The advances come from the same browser, so only the rules are compared. It covers lines, sizes, heights with fallback fonts, offsets at points, selections in both directions, `max-lines` and `text-overflow`.
- `text-wasm` expects the same bytes from Wasm as from native for the recorded texts.
- `text-live` compares more random texts with a live Chromium.
- `text-refused` expects the comparison to leave out Thai, Lao, Khmer and Burmese by name, because their lines need a dictionary. An app shows them, but with fewer places to break.
- `text-blood` checks exact lines, directions, fragments, ellipses, carets, selections, offsets, words, kept words and the places of glyphs on native and VM targets.
- `text-editing` drives the state of a text field without a window: motions, long words that are cut, selections, clicks, deleting, clipboard, undo, input methods and scrolling, and compares 3,600 random edits with a list of letters.
- `text-field-mac` compares text and selection after 3,546 commands in 792 cases with what a text view of macOS 26.2.0 did.
- `text-nodes` builds trees with real commits and checks which strings and spans are one text, what layout and a scene get of it, and that random commits lead to the same texts as making all of them from nothing.
- `text-shaping` compares widths of HarfBuzz with Chromium for the same fonts, and times a layout with real shaping. It is an experiment for Linux.

## How to get to it (user POV)

Run the checks from the checkout root. [Text engine](../../../../docs/architecture/text-engine.md) explains the design.

## Driving it with Node, Blood and Chromium

Preconditions: Use Node 22 and Blood 0.0.23. No packages and no GPU are needed. A live browser also needs the fonts of the Ubuntu packages `fonts-dejavu-core` and `blender-data`; the scripts check their hashes.

- **Recorded texts:** Run `node scripts/compare-text.mjs`. Expect `ok` and 441 texts, 4 of them refused by name. Only `random 139` is listed as an exact fit.
- **Wasm:** Run `node scripts/compare-text.mjs --wasm`. Expect `ok`, 441 texts and the same number of bytes. `--measure` times the engine without a shaper, on native and in Node.
- **Live Chromium:** Set `CHROMIUM` to a `chrome-headless-shell` executable. Run `node scripts/compare-text.mjs --chromium "$CHROMIUM"`, and with Chromium 159, which the record is from, also `node scripts/text-chromium.mjs "$CHROMIUM" --check`. Expect `ok` from both. Use `--first` for other seeds. Texts where a line or a tab exactly fits its space are listed and not compared. Ask for at most 1,000 texts at once, or the browser runs out of time.
- **New cases:** Add them to `text/v1/cases.json`. Run `node scripts/text-chromium.mjs "$CHROMIUM"` and `node scripts/compare-text.mjs --write`, and review the changed lines.
- **Text fields:** Run `node scripts/compare-field.mjs`. Expect `ok`, 792 cases and 13 of them on purpose, with their reasons. It needs no Mac.
- **New field cases:** Change `scripts/field-cases.mjs`, run it, and then record on a Mac with the two commands at the top of `scripts/field-mac.m`. It opens no window. Review what changed in `text/v1/field-mac.json`.
- **Blood:** Run `BLOOD_NO_VERDICT_CACHE=1 blood test pkg/text/ pkg/text_check/` and the same with `--engine vm`. Expect all tests to pass on each, with zero skips and refusals.
- **Texts of a tree:** Run `BLOOD_NO_VERDICT_CACHE=1 blood test --timeout 60 pkg/view/`. Expect all tests to pass, with zero skips and refusals.
- **Shaping on Linux:** Run `node spikes/text-shaping/compare.mjs "$CHROMIUM"` for widths and `node spikes/text-shaping/compare.mjs --measure` for times and memory.

## Gotchas

- If you change the random texts, record them again.
- Kerning and `text-spacing-trim` are off in the record, because they depend on what is on both sides of a line break.
- The oracle leaves out what Chromium does not show or decides in several ways. [Text engine](../../../../docs/architecture/text-engine.md#the-oracle) lists them.
- After new Unicode data, run `node scripts/gen-text-tables.mjs DIR`, then all of the above.
- CI compares with the record and starts no browser.
