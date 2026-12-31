# Text on the Mac

Contributors can check that `pkg/coretext` shapes and draws text with the installed fonts as Chrome does on the same Mac. The program in `pkg/app` uses it.

## Sub-features

- `coretext-blood` checks widths, heights, weights, `letter-spacing`, ligatures, both directions, fallback fonts, emoji, invisible characters, extreme sizes and unknown fonts.
- `coretext-masks` checks the pixels of single glyphs: their place, smoothing and colors, and that together they look like a line that CoreText draws in one piece.
- `coretext-window` checks the pixels of a paragraph in an offscreen window that the Metal renderer drew, also with a round clip and with opacity.
- `coretext-chrome` compares the widths and heights of 1,854 texts with Chrome: 12 font lists, 7 sizes, 8 weights and `letter-spacing` in Latin, other scripts and emoji in three lists, and `Apple Color Emoji` alone.
- `coretext-pixels` compares the pixels of 362 words and emoji with Chrome, at 1x and at 2x.
- `coretext-fields` compares the pixels of 154 text fields with Chrome, at 1x and at 2x: caret, selection, composition, placeholder, scrolling, text areas and other scripts. The rules of the look, such as when the caret blinks, are tests of `pkg/view`.
- `coretext-app` compares the pixels of the running first app with Chrome at 1x and at 2x, also after clicks, typing, a composition, a selection and added entries.

## How to get to it (user POV)

Run the checks from the checkout root on a Mac. [Text on the Mac](../../../../docs/architecture/coretext.md) explains the design and lists the known differences.

## Driving it with Blood, Node and Chrome

Preconditions: Use macOS, Node 22 and Blood 0.0.23. A GPU is needed for `coretext-window` and `coretext-fields`. No window is shown.

- **Blood:** Run `BLOOD_NO_VERDICT_CACHE=1 blood test pkg/coretext/ pkg/coretext_check/`. Expect all tests to pass, with zero skips and refusals.
- **Chrome:** Run `node scripts/compare-coretext.mjs "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"`. It takes about 10 seconds. Expect 0 as the exit code and `0 new or changed`.
- **Text fields:** Run `node scripts/compare-fields.mjs "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"`, and `blood test pkg/view` for the rules. Expect 0 as the exit code and `0 new or changed`. With a directory as the second argument it writes each pair that differs as a picture, ours above.
- **The first app:** Run `demos/first-app/build.sh`, and then `node scripts/compare-app-text.mjs "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"`. It takes about 25 seconds. Expect 0 as the exit code and `0 new or changed`. With a directory as the second argument it writes our picture, the one of Chrome and the differing px.

## Gotchas

- `scripts/known-differences/` has a list for each script of what differs from Chrome. A difference that is not there, or is there in another way, is printed as `NEW` and makes the exit code 1.
- The lists depend on the versions of macOS and Chrome and on the installed fonts. With other versions the script says so, and then `NEW` can be the fault of the version. Compare with the commit before on the same Mac.
- Run a script with `--record` only when each new difference has been looked at and is explained in `docs/architecture/coretext.md`.
- For 2x, start Chrome with `--force-device-scale-factor=2`. The emulated scale of the debugging protocol rounds heights in another way.
- On Linux only two tests run: the one of the font lists and the one of the color that decides the smoothing. The others need macOS.
