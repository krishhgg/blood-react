# Scenes and painting

A **scene** says what one frame shows, and what a pointer can hit. A **frame** is the same in device pixels, as tables for a renderer. Neither knows a style or a tree. [`pkg/view`](view.md) makes the scene of a tree. [`pkg/host`](mac-window.md) draws a frame with Metal. Linux and Windows have no renderer yet.

```text
Scene (pkg/scene) ── Painter (pkg/paint) ──▶ Frame ── renderer ──▶ pixels
        └────────── hit(x, y) ──▶ the box under a point
```

## Scene

[`Scene`](../../pkg/scene/src/scene.blood) has boxes and texts in paint order, in 1/1000 of a CSS px. It is made from nothing for each frame, because a list that is patched can be wrong.

- **A group** is a part that moves, is cut off or fades as one: a scroller, a transform, an opacity. All in it is relative to its origin, so scrolling changes one value. Groups can be in each other.
- **A clip** cuts off a group, and can have round corners. It is relative to the group around it, so it stays where it is while its own group scrolls.
- **Hit testing** goes over the scene that was drawn last, from the top box down, because the user aims at what is on the screen. The order of the boxes is the z order, so there is no second one. Radii that have no room shrink as in CSS, in one function for the painter and the pointer.

## Painter

[`Painter`](../../pkg/paint/src/frame.blood) turns a scene into tables of quads, sprites and clips, and steps that say what to draw in which order. A renderer needs nothing else.

- **Edges** go to the nearest device pixel, each by itself, so boxes that touch still do. **A border** is whole pixels wide, but at least one. Both are as in Chromium.
- **Colors** mix in sRGB as in CSS, not in linear light: half black on white is 127, not 188.
- **A clip** is a rectangle on whole pixels, and a list of the round ones around it.
- **An opacity** makes a layer. Its items are drawn into it, and then it is drawn as a whole. Only what shows gets into one, so there is no empty layer. If other items that show are between those of a group, it is drawn in two parts.
- **Glyphs** come from a `GlyphSource`, which knows the fonts. Each starts at a quarter of a pixel, so it has at most four masks, for each shade of its text. They go into two atlases, one with coverage and one with colors.
- **A full atlas** starts anew, as most of its glyphs are from older frames. If it was empty before the frame, or is full again within it, it doubles, up to 8192 pixels wide and high. A place is never written twice, so a GPU can go on with the old picture.

## The checks

- [`compare-paint.mjs`](../../scripts/compare-paint.mjs) draws 48 random scenes at scale 1 and 2 with a slow painter on the CPU, and compares each pixel with [recorded pictures](../../paint/v1) of Chromium 159. The slow painter works straight from the scene, and counts how much of a pixel a shape covers at 1024 points. No flat pixel, with no round edge within 2 px, is off by more than 3 of 255. At round edges half of them are equal, 99 % are within 21, and the most is 71. The check fails above 30 and 80, and for other scenes with a live Chromium above 30 and 190. Chromium's software smoothing is rough: at one pixel of the same corner it covers 0.52 without a border and 0.24 with one.
- [`pkg/paint_check`](../../pkg/paint_check/src/tables.blood) also draws the tables of the real painter on the CPU, and compares 130 random scenes at scale 1, 1.5 and 2 with the slow one. In half of them the items of the groups are mixed, so that layers have several parts. They are off by less than 0.6 of 255. The two share how a shape covers a pixel and how colors mix, but not how a scene becomes tables.

## Limits

- **At most 8 groups with an opacity can be in each other,** because each needs a layer. In a deeper one each item fades by itself, so items that overlap show through each other.
- **A scene has one tree of groups.** If a box is in a group with an opacity and its containing block is outside of it, a scroller between the two still cuts it off, which it does not in CSS.
- **A round clip cuts each item by itself,** and not the group as a whole. Where two opaque items lie on each other at its edge, up to a quarter of the lower one shows through, and more with more items. Chromium shows only the upper one.
- **Round corners are circles,** not ellipses. The inside of a border can be an ellipse.
- **All borders of a box have one color,** and are solid.
- **Images** have no item, so nothing says their size.
- **Scroll bars** are boxes like others. Nothing here lets one drag them.
- **Atlases:** the two take 5 MB from the start. If one frame has that many glyphs, they grow to 64 and 256 MB. Glyphs without room are left out and counted.
