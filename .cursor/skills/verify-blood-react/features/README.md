# Blood React verification map

This directory is the maintained source for verifying user-facing behavior in Blood React. Read this index before driving the application, then follow the matching feature file.

## Baseline preconditions

- Run from the repository root with Blood `0.0.23` (`blood`) on `PATH`.
- Set a unique `RUN_ID`, disposable `VERIFY_DIR="/tmp/blood-react-verify-${RUN_ID}"`, and surviving `EVIDENCE_DIR="/tmp/blood-react-evidence-${RUN_ID}"`.
- Build `pkg/render_check` once into `$VERIFY_DIR/render-check` after running `blood pkg fetch`.
- Run the Doctor checks in [SKILL.md](../SKILL.md) and confirm `blood 0.0.23`, `scripts/hygiene-check.sh`, and `echo 1 5 | "$VERIFY_DIR/render-check"` succeed before driving GPU features.
- Never run two visible sessions concurrently against the same desktop display.

## Driving conventions

- Treat every command and flag in each feature file as literal.
- Drive the compiled `"$VERIFY_DIR/render-check"` binary directly from the shell and capture stdout, stderr, exit codes, and output files under `$EVIDENCE_DIR/<feature-id>/`.
- Use `BLOOD_NO_VERDICT_CACHE=1 blood test` to confirm automated pixel-level and resource-lifetime invariants alongside CLI output.
- Keep proof artifacts in `$EVIDENCE_DIR` intact during cleanup; delete only `$VERIFY_DIR`.

## Proof and skip reporting

- Capture both the invoked command and the resulting state or artifact, not only an exit status.
- Rendering proof includes the output of `render-check` and the result of the tests that compare pixels.
- Benchmark proof includes `requested`, `samples`, `failed=0`, and measured microsecond percentiles (`min_us`, `median_us`, `p95_us`, `max_us`).
- Record the feature ID and entry point used with every proof run.
- Report an unreachable path (for example a visible window with a locked screen, or GPU rendering on Linux) with the attempted command and exact error or exit code. Never report a skipped entry point as verified through another path.

## Feature entry contract

Each feature file starts with an H1 title and one paragraph describing the user-visible behavior. It then uses exactly four H2 sections in this order.

1. `Sub-features` lists short IDs with one line for each behavior.
2. `How to get to it (user POV)` lists every user entry point.
3. `Driving it with <harness>` starts with `Preconditions:` and uses labeled bullets that pair each user action with an exact command and observable result.
4. `Gotchas` lists traps that can waste or invalidate a verification run.

Keep internal implementation details out of the map. Name only user entry points, flags, required state, commands, and observable proof.

## Features

- [React dependency isolation](./react-isolation.md) checks that each reconciler resolves its matching React and scheduler in development and production.
- [React host callback order](./react-isolation.md) renders on an in-memory host with both versions and checks when React creates, places, updates and removes host nodes.
- [Window](./window.md) covers clicks, keys, typed text, input methods, copy and paste, sizes, closing, and frames only while they are wanted.
- [An app in a window](./app-window.md) covers the program that runs an app on the Mac: its start, clicks, output, errors, sizes, rest and end.
- [QuickJS React runtime](./quickjs-react-runtime.md) shows the first frame of React 18.3.1 and 19.3.1 in a headless `ui.Window`, from source and from `BRBC` bytecode, with the time that each part took.
- [JavaScript thread](./javascript-thread.md) runs small scripts on a QuickJS thread with a real lane, and checks the event loop, every wait and wake-up, the order of messages, and closing at any moment. In random runs with React, both threads do what they like and must end with the same tree.
- [Wasm text probe](./wasm-text-probe.md) covers zero-import `wasm32-unknown-unknown` text layout builds, Chromium batched measurement and rendering parity via `./spikes/wasm-text-probe/run.sh`, `--allow-missing-fonts` partial smoke mode, standalone JP OTF handling, and `font_validator_test.mjs` OpenType/TTC regressions.
- [Bridge tree record](./bridge-tree-record.md) turns what each React version renders into commits, and rebuilds the whole tree after a commit fails.
- [Bridge recovery](./bridge-recovery.md) checks what one root does after a failed commit: rebuild, measure again, ask for a new frame, or close with the reason. It also checks that components measure again before a frame at a new size or font, and that several roots share one lane. The same scenarios run in QuickJS on the lane in Blood.
- [Retained tree](./retained-tree.md) applies whole commits to the native tree of one root or leaves it unchanged, compares it with the reference model, and measures small commits in large trees.
- [Scheduler of one root](./root-scheduler.md) decides what each commit, measurement, resize, presentation, resync, close and tree event does to one root, and compares every result, sent frame and state with the reference model.
- [Lane of several roots](./lane.md) carries everything between one JavaScript thread and its host in order, with space reserved for each root, and decides when a size or a font reaches a root.
- [Scheduler on Wasm](./scheduler-wasm.md) runs the tree, the scheduler and the lane as a WebAssembly module without imports, with the same comparisons as on native, and checks memory, traps and size.
- [Commit encoding](./wire-v1.md) covers typed callers, six structural operations, typed properties, styles, accessibility fields and relations, event masks, acknowledgments, UTF-8 text, selection offsets, edit revisions, empty commits and chunk boundaries.
- [Style contract](./style-contract.md) covers the accepted values, keyword numbers, initial values, inheritance and percentages of the 60 style properties, compared with Chromium.
- [React app with Tailwind](./react-app.md) covers building an app in TSX, its class lists, the errors and warnings of the build, and the states of its elements.
- [Layout](./layout.md) covers where `pkg/layout` puts boxes, compared with Chromium, and what is laid out again after a change.
- [Text](./text.md) covers white space, line breaks, sizes, alignment, directions, carets and selections of shaped text, compared with Chromium, and the kept words.
- [Text on the Mac](./coretext.md) covers the fonts, widths, heights and pixels of text shaped and drawn with CoreText, compared with Chrome, the look of text fields, and the running first app.
- [View](./view.md) covers what the host makes of a tree: the resolved style of each node, its box, the answers to measures, also after random commits, and what the pointer, keys, typing and the wheel do.
- [Scene](./scene.md) covers what the host paints of a tree, in which order, what is cut off, and which box is under a point, compared with Chromium.
- [Painting](./painting.md) covers how a scene of boxes, borders, clips, faded groups and glyphs becomes pixels with Metal, compared with a slow painter on the CPU.
- [The input method on the Mac](./input-method.md) covers dead keys, compositions, and long and many texts, from the queue of the app to the `Input` of the window.
- [Scenes as pixels](./scene-pixels.md) covers what is under a point, and boxes with borders and round corners in groups that move, clip and fade, compared with pictures of Chromium.
- [Tailwind classes](./tailwind-classes.md) covers class names, themes, variants, gaps and conflicts, compared with Chromium in 14,128 cases, and the page of utilities that work.
- [Wire V1 conformance](./wire-v1.md) covers generated constants, binary fixtures, TypeScript measurement and presentation frames, scheduler traces, commit rejection and abort ownership, resync and rebuild, new sizes and fonts, several roots with full queues, measurement ID collisions, completed text batches, sparse allocator snapshots, and native and VM decoder results.
  The decoder checks include reassembled commit limits, error precedence and UTF-8 boundaries.
