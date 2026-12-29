# Tailwind classes

Contributors can turn Tailwind class names into values of the style contract and see what V1 cannot carry and why.

## Sub-features

- `tailwind-values` turns lengths, percentages, numbers, colors, font families and shorthands into wire values, with the rounding of the contract.
- `tailwind-conditions` turns variants such as `md:`, `hover:`, `data-[x=y]:` and `group-focus/name:` into conditions, alone and stacked.
- `tailwind-gaps` reports each declaration that V1 cannot carry with its reason, and unknown classes.

## How to get to it (user POV)

Call `loadTranslator` as the [package README](../../../../packages/tailwind/README.md) shows.

## Driving it with Node

Preconditions: Use Node 22 with Corepack. Set `EVIDENCE_DIR` as described in the verification map and run `mkdir -p "$EVIDENCE_DIR/tailwind-classes"`. Run the commands in `packages/tailwind`, after `corepack pnpm install --frozen-lockfile --ignore-scripts`. Blood and a GPU are not needed.

- **Tests:** Run `corepack pnpm test`. Expect 11 passing tests and no skips in a few seconds. One of them translates all 23,286 classes that Tailwind lists.

## Gotchas

- The tests hold expected values written by hand. Nothing here asks a browser yet.
- `leading-6 md:text-lg` and similar lists need more than the rules of single classes. The package README says why.
- A new version of Tailwind can change the CSS and the function that this package calls. The version is pinned.
