# Host Metal multi-plane render

Host Metal multi-plane render launches `breact-host` to render an interleaved multi-plane scene (background quad, base text, overlapping translucent overlay quad, overlay text, and rounded-clipped RGBA texture) directly through the native GPU host, capture a PNG screenshot, measure cross-thread event wakeup latency, and exercise a visible desktop window lifecycle.

## Sub-features

- `host-headless-render` renders the 320x200 multi-plane scene offscreen, submits accessibility and IME state, and writes a PNG screenshot.
- `host-quad-baseline` renders a single background quad without text or image uploads.
- `host-wakeup-bench` measures cross-thread `post_event` wakeup latency and reports exact requested, collected, and failed sample counts.
- `host-visible-window` opens a real desktop window, presents the scene, handles live resize, and closes cleanly.

## How to get to it (user POV)

- Run `"$VERIFY_DIR/breact-host" --size 320 200 --screenshot <path>` in a terminal for headless multi-plane rendering and screenshot capture.
- Run `"$VERIFY_DIR/breact-host" --quad-only --size 320 200` in a terminal for the quad-only baseline.
- Run `"$VERIFY_DIR/breact-host" --wakeup-bench 20` in a terminal for cross-thread wakeup benchmarking.
- Run `"$VERIFY_DIR/breact-host" --visible --size 320 200 --hold-ms 500` or `BREACT_RUN_VISIBLE_TESTS=1 blood test -k "visible window"` in an interactive desktop session for visible window verification.

## Driving it with breact-host

Preconditions:

- `VERIFY_DIR` and `EVIDENCE_DIR` are exported for the current `RUN_ID`.
- `"$VERIFY_DIR/breact-host"` is built from the current checkout.
- The Doctor check in `SKILL.md` passed (`blood 0.0.23`, hygiene checks green, and `"$VERIFY_DIR/breact-host" --size 64 64` exited `0`).

- **Headless render and screenshot.** Run `mkdir -p "$EVIDENCE_DIR/host-metal-render" && "$VERIFY_DIR/breact-host" --size 320 200 --screenshot "$EVIDENCE_DIR/host-metal-render/interleaved.png" > "$EVIDENCE_DIR/host-metal-render/headless.stdout.txt" 2> "$EVIDENCE_DIR/host-metal-render/headless.stderr.txt"`. Exit code is `0`, stderr is empty, stdout contains `ok mode=headless quad_only=false px=320x200` with `a11y=true ime=true` on macOS, and `interleaved.png` is written as a non-empty `320 x 200` PNG image.
- **Verify PNG metadata.** Run `file "$EVIDENCE_DIR/host-metal-render/interleaved.png" | tee "$EVIDENCE_DIR/host-metal-render/png-info.txt"`. Output reports `PNG image data, 320 x 200, 8-bit/color RGBA`.
- **Quad-only baseline.** Run `"$VERIFY_DIR/breact-host" --quad-only --size 320 200 > "$EVIDENCE_DIR/host-metal-render/quad-only.stdout.txt"`. Exit code is `0` and stdout contains `ok mode=headless quad_only=true px=320x200` with `a11y=false ime=false`.
- **Wakeup latency benchmark.** Run `"$VERIFY_DIR/breact-host" --wakeup-bench 20 > "$EVIDENCE_DIR/host-metal-render/wakeup-bench.stdout.txt"`. Exit code is `0` and stdout starts with `wakeup_bench mode=headless requested=20 samples=20 failed=0` followed by `min_us`, `median_us`, `p95_us`, and `max_us`.
- **Visible window entry (interactive macOS or GPU Linux desktop only).** Run `"$VERIFY_DIR/breact-host" --visible --size 320 200 --hold-ms 500 > "$EVIDENCE_DIR/host-metal-render/visible.stdout.txt"` and `BLOOD_NO_VERDICT_CACHE=1 BREACT_RUN_VISIBLE_TESTS=1 blood test -k "visible window" > "$EVIDENCE_DIR/host-metal-render/visible-test.stdout.txt"`. Both exit `0`; `visible.stdout.txt` reports `ok mode=visible quad_only=false` with Retina or native backing dimensions (`px=640x400` on 2x macOS), and `visible-test.stdout.txt` reports `passed=1 failed=0`.
- **Proof.** Run `BLOOD_NO_VERDICT_CACHE=1 blood test > "$EVIDENCE_DIR/host-metal-render/blood-test.stdout.txt"`. Exit code is `0` and stdout reports all tests passed with `failed=0`, proving exact pixel overlap, rounded corner clipping, `image.diff` agreement with `read_pixels`, and GPU fence retirement invariants alongside the captured `interleaved.png` and stdout transcripts.

## Gotchas

- Headless Linux environments without `libwgpu_native` compile a fail-closed stub where `breact-host` exits `2` (`breact.host: failed to open window`). Record that failure and reason instead of weakening assertions or claiming GPU rendering passed.
- `--visible` opens a real desktop window and requires a live GUI session; do not invoke it in headless CI without a display server.
- A zero exit code from `breact-host` alone is not sufficient proof of rendering correctness; always verify the written PNG dimensions (`file`) and run `BLOOD_NO_VERDICT_CACHE=1 blood test` to validate pixel contents and `image.diff`.
- Remove `$VERIFY_DIR` during cleanup, never `$EVIDENCE_DIR`, and verify `$EVIDENCE_DIR/host-metal-render/interleaved.png` still exists after cleanup.
