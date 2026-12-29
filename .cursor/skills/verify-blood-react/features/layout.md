# Layout

Contributors can record where a real browser puts the boxes of test pages. The layout engine is compared with that record.

## Sub-features

- `layout-recorded` keeps the boxes of the pages in `layout/v1/chromium.json`: 24 cases and 300 random pages. They have blocks and text.
- `layout-live` compares the record with a live Chromium.

## How to get to it (user POV)

Run the commands below from the checkout root.

## Driving it with Node, Blood and Chromium

Preconditions: Use Node 22. No packages and no GPU are needed.

- **Live Chromium:** Set `CHROMIUM` to a Chromium, Chrome or `chrome-headless-shell` executable. Run `node scripts/layout-chromium.mjs "$CHROMIUM" --check`. Expect `ok`.
- **New cases:** Add them to `layout/v1/cases.json`. Run `node scripts/layout-chromium.mjs "$CHROMIUM"` and review the changed lines.

## Gotchas

- If you change the random pages, record them again.
