# Tailwind classes

Contributors can turn Tailwind class names into values of the style contract, see what V1 cannot carry and why, and compare the result with a real browser.

## Sub-features

- `tailwind-values` turns lengths, percentages, numbers, colors, font families and shorthands into wire values, with the rounding of the contract.
- `tailwind-conditions` turns variants such as `md:`, `hover:`, `data-[x=y]:` and `group-focus/name:` into conditions, alone and stacked.
- `tailwind-gaps` reports each declaration that V1 cannot carry with its reason, and unknown classes.
- `tailwind-conflicts` finds classes on one element that change each other, such as `leading-6 md:text-lg`.
- `tailwind-utilities` keeps the page of utilities current.
- `tailwind-chromium` compares single classes and random lists with the computed styles of Chromium.
- `tailwind-breaks` breaks the code in 138 ways, one at a time, and expects each to be noticed.

## How to get to it (user POV)

Call `loadTranslator` as the [package README](../../../../packages/tailwind/README.md) shows, and read [Tailwind utilities](../../../../docs/compatibility/tailwind-utilities.md).

## Driving it with Node and Chromium

Preconditions: Use Node 22 with Corepack. Set `EVIDENCE_DIR` as described in the verification map and run `mkdir -p "$EVIDENCE_DIR/tailwind-classes"`. Run the commands in `packages/tailwind`, after `corepack pnpm install --frozen-lockfile --ignore-scripts`. Blood and a GPU are not needed.

- **Tests and recorded answers:** Run `corepack pnpm test`. Expect 28 passing tests and no skips in a few seconds. They cover 23,286 classes and 1,932 recorded cases.
- **Breaks:** Run `corepack pnpm test:breaks`. Expect `ok: all 138 breaks were noticed` in about three minutes.
- **Chromium:** After `corepack pnpm build`, set `CHROMIUM` to a `chrome-headless-shell` executable and run `node test/chromium.mjs "$CHROMIUM" --check`. Expect 14,128 cases and `ok: the translation agrees with Chromium` in about 15 seconds. It writes nothing. 336 lists have classes that conflict. There the named properties may differ, and do in 138 of them.
- **New answers:** After a change of the cases, run it without `--check`. It writes `test/chromium.json`. Review the changed lines.
- **Page of utilities:** Run `node scripts/gen-utilities.mjs --check`. Expect a zero exit and no output. Without `--check` it writes the page, and any other option is an error. The page counts only the classes that Tailwind lists, and says what "work" means.

## Gotchas

- `finalValues` can be wrong for the properties that `findConflicts` names, and where a class has a gap. Check all three.
- `display` is not compared for `line-clamp-*`, because the contract drops the `display` that a browser needs there.
- Computed values hide some mistakes: the parent has no classes, so `inherit`, `initial` and no value at all mostly look the same; border widths are cut to whole pixels, and `opacity` to 0 to 1. Only the other tests cover these.
- Chromium keeps 32 bits of a number, which is about seven digits. For a value with more digits the comparison can report a right translation, so that no wrong one passes. It does for `w-[49.999999%]`, which is 50% there and 49.999% on the wire, and for `w-[4558.226rem]`, which is 72931.616px and 72931.62px there. Above 10000% of a font size it can also miss a mistake of 0.001%. No case is like that.
- A new version of Tailwind can change the CSS, the list of classes and the function that this package calls. Update the version and the record together.
- The states are forced through the DevTools protocol on plain `div` elements. The checks do not cover when an element is hovered or disabled.
- CI starts no browser and compares with the recorded answers.
