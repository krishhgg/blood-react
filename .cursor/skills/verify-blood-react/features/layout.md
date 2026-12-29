# Layout

Contributors can record where a real browser puts the boxes of test pages. The layout engine is compared with that record.

## Sub-features

- `layout-recorded` keeps the boxes of the pages in `layout/v1/chromium.json`: 24 cases and 300 random pages. They have blocks and text.
- `layout-live` compares the record with a live Chromium.
- `layout-blood` checks numbers, sizes and refused styles on native and VM targets.

## How to get to it (user POV)

Run the checks in the repository README from the checkout root. [Layout engine](../../../../docs/architecture/layout-engine.md) explains the design.

## Driving it with Node, Blood and Chromium

Preconditions: Use Node 22 and Blood 0.0.23. No packages and no GPU are needed.

- **Live Chromium:** Set `CHROMIUM` to a Chromium, Chrome or `chrome-headless-shell` executable. Run `node scripts/layout-chromium.mjs "$CHROMIUM" --check`. Expect `ok`.
- **New cases:** Add them to `layout/v1/cases.json`. Run `node scripts/layout-chromium.mjs "$CHROMIUM"` and review the changed lines.
- **Blood:** Run `BLOOD_NO_VERDICT_CACHE=1 blood test pkg/layout/ pkg/layout_check/` and the same with `--engine vm`. Expect 3 tests to pass on each, with zero skips and refusals.

## Gotchas

- If you change the random pages, record them again.
