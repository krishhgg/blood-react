# Scene

Contributors can check what the host paints of a tree, in which order, and what is under the pointer. [View](./view.md) makes such a scene for each frame.

## Sub-features

- `scene-order` paints backgrounds, texts, positioned boxes, `z-index` and opacity in the order of CSS, and finds the same boxes under a point as Chromium.
- `scene-clips` cuts off what `overflow` hides, with round corners, and leaves out what is far outside of what one sees.
- `scene-scroll` moves scrollers and `sticky` boxes by an offset, with scroll bars over the content, but under what covers the box.
- `scene-text` finds the string under a point, also where only some strings of a text can be hit.

## How to get to it (user POV)

Run the tests and the comparison from the checkout root.

## Driving it with Blood and Chromium

Preconditions: Use Blood 0.0.23 and Node 22. Only the live comparison needs a `chrome-headless-shell` executable, in `CHROMIUM`.

- **Tests and 60 recorded pages:** Run `BLOOD_NO_VERDICT_CACHE=1 blood test --timeout 60 pkg/scene/ pkg/view_check/`. Expect all tests to pass, with zero skips and refusals.
- **Letters of a tree:** Run `BLOOD_NO_VERDICT_CACHE=1 blood test --timeout 60 pkg/view/`. It makes scenes of real trees with texts. Expect all tests to pass.
- **Recorded pages in a release build:** Run `node scripts/compare-scene.mjs`. Expect `ok: 60 recorded pages`.
- **Live Chromium:** Run `node scripts/compare-scene.mjs --chromium "$CHROMIUM" --seeds 5000`. Expect `ok`. About 4,000 random pages are compared at 300 points each. The line says how many pages and points were left out.
- **New record:** Add `--write`. It writes `pkg/view_check/src/pages_fixture.blood`.

## Gotchas

- A box with lines in it is only checked for being under a point, not for its place in the order, because Chromium names it where one of its lines is.
- Points on a round edge and in the border of a clipping box are not compared. Chromium looks at a whole pixel there, and it finds what such a border hides.
- Pages where an opacity is between a box and its containing block, and something between them clips, are left out. A scene cuts such a box off, and CSS does not.
- Random pages have no box that scrolls on one axis and clips on the other with a sticky box in it or in a row, and no empty `relative` box. The [view page](../../../../docs/architecture/view.md) names what differs there.
- A sticky box moves with the content while one scrolls, until the next scene.
