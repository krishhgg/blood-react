# Painting

Painting turns a scene of boxes, texts, groups and clips into pixels with Metal. This check draws random scenes with the GPU and a second time slowly on the CPU, and compares all pixels.

## Sub-features

- `paint-random` compares random scenes at scale 1 and 2: rounded boxes, borders of different widths, clips within clips, groups that fade as a whole, and glyphs with and without colors.
- `paint-parts` draws a scroll bar in a group that fades, with a box of another group over it. So the layer has two parts.
- `paint-hook` checks that Blood calls our pass once for each frame, with the target that we expect, and that half black on white is 127 as in CSS.
- `paint-in-flight` shows 399 frames without waiting, each with new glyphs, and compares every fiftieth.
- `paint-refused` checks that broken frames and closed windows give an error, and that a frame after an error is whole again.

## How to get to it (user POV)

- Run `blood test pkg/paint pkg/paint_check pkg/render_check`.
- Run `echo 1 500 | "$VERIFY_DIR/render-check"` for the scenes with the seeds 1 to 500.

## Driving it with render-check

Preconditions:

- `VERIFY_DIR` and `EVIDENCE_DIR` are exported for the current `RUN_ID`.
- `blood build pkg/render_check -o "$VERIFY_DIR/render-check"` exited `0`.
- The machine is a Mac with a GPU.

- **Tests.** Run `BLOOD_NO_VERDICT_CACHE=1 blood test --timeout 60 pkg/paint pkg/paint_check pkg/render_check`. The last line has `failed=0` and `refused=0`.
- **Many scenes.** Run `mkdir -p "$EVIDENCE_DIR/painting" && echo 1 500 | "$VERIFY_DIR/render-check" > "$EVIDENCE_DIR/painting/random.txt"`. The exit code is `0`. For each scale, `worst is seed` has `flat` below 3 and `curved` below 12. The lines below it say how many scenes were how far off.

## Gotchas

- Linux and Windows have no renderer yet. There `render-check` prints `seed 1: RenderError.Unavailable`, with the first seed of the input, and exits `1`, and the tests of `pkg/render_check` only check that.
- `flat` means pixels without a curved edge. A larger number there is a wrong color, order or position, not smoothing.
