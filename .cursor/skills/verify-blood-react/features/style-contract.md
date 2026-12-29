# Style contract

Contributors can check what each style value means before a layout engine or a Tailwind compiler uses it, and compare it with a real browser.

## Sub-features

- `style-data` checks the 60 properties against the wire schema: numbers, keywords, ranges, initial values, aliases, gaps and variant conditions.
- `style-generated` checks the generated Blood and TypeScript constants and the tables of the specification.
- `style-vectors` checks that every style in the committed wire vectors and traces is accepted.
- `style-breaks` damages the data in 70 ways, one at a time, and expects each to be noticed.
- `style-chromium` compares initial values, inheritance, accepted and rejected values and percentages with Chromium.
- `style-blood` checks the generated Blood code on native and VM targets.

## How to get to it (user POV)

Run the checks in the repository README from the checkout root. The [style contract](../../../../docs/architecture/style-contract.md) explains the rules.

## Driving it with Node, Blood and Chromium

Preconditions: Use Node 22 and Blood 0.0.23. Set `EVIDENCE_DIR` as described in the verification map and run `mkdir -p "$EVIDENCE_DIR/style-contract"`. No packages and no GPU are needed.

- **Data and generated files:** Run `node scripts/gen-style-contract.mjs --check`. Expect a zero exit and 60 properties.
- **Vectors, damaged data and recorded answers:** Run `node --test scripts/style-contract.test.mjs`. Expect 74 passing tests and no skips in less than a second.
- **Chromium:** Set `CHROMIUM` to a Chromium, Chrome or `chrome-headless-shell` executable and run `node scripts/style-chromium.mjs "$CHROMIUM" --check`. Expect `ok`, the version of the browser and 10 listed differences. It takes about a second and writes nothing.
- **New answers:** After a change of the properties, run `node scripts/style-chromium.mjs "$CHROMIUM"` without `--check`. It writes `style/v1/chromium.json`. Review the changed lines. A difference from CSS that is wanted goes into `differences` in `style/v1/contract.json` with its reason. Any other difference is a mistake in the contract.
- **Blood:** Run `BLOOD_NO_VERDICT_CACHE=1 blood test pkg/style/` and `BLOOD_NO_VERDICT_CACHE=1 blood test --engine vm pkg/style/`. Expect 3 tests to pass on each, with zero skips and refusals.

## Gotchas

- Never change the number of a keyword. New keywords take the next number. No check can tell a changed number from an intended one, except for `display: flex`, which a wire vector uses.
- The test cannot know rules that no question asks for, or notice a CSS keyword that the contract leaves out. Rounding, border snapping, the order of layers and stacking are only written in the specification.
- The checks do not draw or lay out anything with Blood React.
- CI compares the contract with the recorded answers and starts no browser, so that a browser update cannot fail an unrelated change. After a change of the properties, or with a new Chromium, run the comparison yourself.
