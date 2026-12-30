# Tailwind classes to style values

Turns Tailwind v4 class names into values of the [style contract](../../docs/architecture/style-contract.md) at build time. Nothing here ships in an app.

```js
import { loadTranslator, finalValues, findConflicts } from '@blood-react/tailwind';

const { translate } = await loadTranslator('@theme { --color-brand: #123456 }');
const classes = translate(['p-4', 'md:hover:bg-brand', 'w-screen']);
```

For each name, `translate` gives:

- `isKnown`: false when Tailwind makes no CSS for the name. This is so for `group` too, which only marks an element.
- `rules`: for each rule its `conditions`, its `entries` (property number, kind and value) and its `order`. Of the rules that apply, the one with more states wins, then the one with the higher `order`. The numbers only compare within one call.
- `gaps`: each CSS declaration that V1 cannot carry, with the reason. It gives no entry, and the other declarations of the rule count as if it were not there. A variable that a rule sets, such as `--x: 5px`, is a gap too, because children inherit it. They do not inherit one that Tailwind registers for the class, such as `--tw-leading` in `leading-6`, or that of `border-solid`, which `border` registers. Such a variable is only a gap if it is all that the rule sets. Still, `var(--x)` in the same rule has its value. When another rule of the class sets the variable too, such as one in `@media`, the value is a gap. So is `var(--x)` with a variable of the theme that Tailwind does not find there: `calc(1*var(--x))` in a `@utility` needs spaces around the `*`.

[Tailwind utilities](../../docs/compatibility/tailwind-utilities.md) lists what works. The theme is CSS for Tailwind: `@theme`, and also `@utility` and `@custom-variant`. Tailwind's `@import` and `@plugin` are not loaded and give an error. Tailwind ignores other rules, and so does this package.

## Classes that change each other

A few classes change what another class gives, through a CSS variable or the style of a border. In `leading-6 md:text-lg` the line height stays that of `leading-6`, and in `border-none md:border-2` there is no border. The rules of a single class cannot say this. `findConflicts` finds such classes in the list of one element, with the properties that they change. `finalValues` gives the values of a list under a set of conditions, written as by `conditionText`. The set needs all that are true: for `data-size="big"` both `data-[size]` and `data-[size=big]`. The values can be wrong for the properties that `findConflicts` names, and where a class has a gap.

## How it works

Tailwind 4.3.5 reads the class names and the theme and gives its CSS as a tree. The version is pinned, because the function that does this, `__unstable__loadDesignSystem`, can change in any release. This package then translates the selectors, media queries and declarations.

A length or percentage that is written out is rounded by its digits, without floating point. The result of a calculation is a double, of which 14 digits count. For a channel of a color 13 do. Functions with steps, such as `mod()`, `round()` and `sign()`, can end up on the other side of a step than in a browser, if the last digits of a double decide it: `rem(240px, 2.5pt)` is 3.333px here and 0 in Chromium.

Colors can differ from Chromium 159 by 1 of 255 in a channel, and by more in these cases: `color(rec2020 ...)`, components outside of their range such as `hsl(0 105% 50%)`, and `color-mix()` by hue, as in `oklch`, with a color that is nearly gray.

In browsers a font family of only `monospace` also turns the default font size of 16px into 13px. V1 leaves the size as it is. Chromium also stops at 10000px, and a size above 0 in percent or `em` is at least 6px.

For the values it uses four packages of [CSSTools](https://github.com/csstools/postcss-plugins): `css-tokenizer`, `css-parser-algorithms`, `css-calc` and `css-color-parser`. With `color-helpers`, which they need, they take 364 KB. They are under the MIT and MIT-0 licenses. They follow the CSS specifications and also compute `calc()` and convert colors. The alternatives were:

- `css-tree` (MIT, 3.2 MB with what it needs) parses all of CSS, but computes no `calc()` and no colors. Tailwind already gives the rules as a tree.
- `postcss-value-parser` (MIT, 60 KB) only splits values.
- `lightningcss` (MPL-2.0) is a native binary for each platform. Its license has more duties than the others.

## Checks

```sh
corepack pnpm install --frozen-lockfile --ignore-scripts
corepack pnpm test                         # tests, with the recorded answers of Chromium
corepack pnpm test:breaks                  # breaks the code in 138 ways and expects each to be noticed
node test/chromium.mjs "$CHROMIUM" --check # compares again with a browser
node scripts/gen-utilities.mjs             # writes the page of utilities
```
