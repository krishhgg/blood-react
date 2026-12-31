# Scenes as pixels

Contributors can check how a scene of boxes, texts, groups and clips becomes pixels, and which box is under a point. There is no renderer for a GPU yet, and no app uses it.

## Sub-features

- `pixels-chromium` compares 48 random scenes at scale 1 and 2 with recorded pictures of Chromium: boxes with borders of different widths, round corners, and groups that move, clip and fade in each other.
- `pixels-live` does the same with other scenes and a live Chromium.
- `pixels-tables` draws the tables that a renderer gets on the CPU, and compares 130 random scenes with a slow painter that shares no code with the one that makes the tables. These scenes have glyphs too, with and without colors. In half of the scenes the items of the groups are mixed, so that layers have several parts.
- `pixels-tables-exact` checks exact values: edges on device pixels, borders, layers, clips, and glyphs in atlases that fill up and grow.
- `scene-hit` finds the box on top under a point, with round corners, also ones that are too large for the box, clips, scrolled groups and `pointer-events: none`.

## How to get to it (user POV)

Run the checks from the checkout root. [Scenes and painting](../../../../docs/architecture/scene-and-paint.md) explains the design.

## Driving it with Node, Blood and Chromium

Preconditions: Use Node 22 and Blood 0.0.23. Only the live comparison needs a `chrome-headless-shell` executable, in `CHROMIUM`.

- **Recorded pictures:** Run `node scripts/compare-paint.mjs`. Expect `ok: 48 scenes look as in Chromium`. No flat pixel is off by more than 3 of 255. The lines above say how far the pixels at round edges are off: 99 % by 30 at most, and all by 80 at most.
- **Live Chromium:** Run `node scripts/compare-paint.mjs --chromium "$CHROMIUM" --first 1001`. Expect `ok`. Any other number gives other scenes. There a pixel at a round edge may be off by up to 190.
- **New record:** Run `node scripts/compare-paint.mjs --chromium "$CHROMIUM" --write`, and look at `paint/v1/chromium-1x.png` and `paint/v1/chromium-2x.png`.
- **Blood:** Run `BLOOD_NO_VERDICT_CACHE=1 blood test --timeout 60 pkg/scene/ pkg/paint/ pkg/paint_check/`, and `BLOOD_NO_VERDICT_CACHE=1 blood test --engine vm pkg/scene/`. Expect all tests to pass, with zero skips and refusals.

## Gotchas

- The VM refuses some tests of `pkg/paint` and `pkg/paint_check`, because they need more than its 64 MB. Run those on native.
- Pixels at round edges differ from Chromium by up to 71 of 255 in the record. Its software smoothing is rough: the same corner looks otherwise with a border than without.
- Texts are not in the pictures of Chromium.
- If you change the random scenes, record them again.
