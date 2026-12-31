# Layout

Contributors can check where `pkg/layout` puts boxes, and compare that with a real browser. No app uses the package yet.

## Sub-features

- `layout-recorded` compares the pages in `layout/v1/chromium.json` with `pkg/layout`: 729 cases and 300 random pages. They have blocks, rows of inline boxes, flex containers, grids, images, text, and boxes with `relative`, `absolute` and `fixed`, and lengths in `vw` and `vh`. It also compares how far one can scroll in each box, and where `sticky` boxes stand at four scroll offsets.
- `layout-changes` lays out each page with delayed text and after random changes, also of the window, some of them while text is pending or in hidden parts. It does so once more with text of which one answer arrives at a time. It expects the boxes of a layout from nothing, no measurement of hidden text, and at most four answers for a marked node that did not change.
- `layout-bound` counts how often a node is laid out and a text is measured, and compares that with the most that the containers above can ask for.
- `layout-live` compares more random pages with a live Chromium.
- `layout-blood` checks exact boxes, refused styles and nested containers on native and VM targets.
- `layout-measure` times layout of 1,000 and 10,000 nodes, a canvas with 2,000 boxes outside of the flow, and a tree of 100,000 levels.

## How to get to it (user POV)

Run the checks in the repository README from the checkout root. [Layout engine](../../../../docs/architecture/layout-engine.md) explains the design.

## Driving it with Node, Blood and Chromium

Preconditions: Use Node 22 and Blood 0.0.23. No packages and no GPU are needed. Don't run two of the comparisons at once, because each builds the same program.

- **Recorded pages, changes and bound:** Run `node scripts/compare-layout.mjs`. Expect `ok` and 1,029 pages within 0.02 px, except for five random ones that the script names.
- **Live Chromium:** Set `CHROMIUM` to a Chromium, Chrome or `chrome-headless-shell` executable. Run `node scripts/layout-chromium.mjs "$CHROMIUM" --check`, then `node scripts/compare-layout.mjs --chromium "$CHROMIUM"`. Expect `ok` from both. The second one compares 2,000 pages in a few seconds. Use `--first` for other seeds. It also prints how many pages were refused, by the names of the [gaps in grids](../../../../docs/architecture/layout-engine.md#what-is-missing), and what random pages never have.
- **What random pages have:** Run `node --test scripts/layout-pages.test.mjs`. Expect 2 tests to pass.
- **New cases:** Add them to `layout/v1/cases.json`. Run `node scripts/layout-chromium.mjs "$CHROMIUM"` and `node scripts/compare-layout.mjs --write`, and review the changed lines.
- **Blood:** Run `BLOOD_NO_VERDICT_CACHE=1 blood test pkg/layout/ pkg/layout_check/` and the same with `--engine vm`. Expect 116 tests to pass on each, with zero skips and refusals.
- **Times:** Run `node scripts/compare-layout.mjs --measure`.

## Gotchas

- If you change the random pages, record them again. Text can break elsewhere if Chromium cuts a width to less than the text needs, in about one page in 50,000. Cut rows can also give a height to a box that has none. Lengths in `vw` and `vh` that Chromium cuts can add up. A live comparison names such a page and does not count it as wrong.
- A style that `pkg/layout` cannot do is refused with its name. Remove the refusal only together with the feature.
- CI compares with the record and starts no browser.
