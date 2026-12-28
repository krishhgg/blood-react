# Bridge recovery

Contributors can check that when a commit fails, the JavaScript side of a root rebuilds the tree, lets components measure again and asks for the first new frame, or closes the root and says why.

## Sub-features

- `bridge-recovery-rejection` checks that a rejection is acted on once, that the rest of that commit and later ones stay local, and that the rebuild waits for an open React commit to end but never for another one to begin.
- `bridge-recovery-frame` checks that all rebuild commits go out first, then components measure again, then their updates, and only then is a frame asked for. That also holds while another root fails to render. An empty tree also gets a frame.
- `bridge-recovery-events` checks that events whose handlers change nothing are still acknowledged, past the limit of 256 that may wait.
- `bridge-recovery-typing` checks that text a controlled input does not accept goes back to the host, also if React commits nothing or the handler throws, and that no handler runs for an edit from before a rebuild, for a moved selection, or for an input that React has removed.
- `bridge-recovery-close` checks that a failed rebuild, a used-up counter or a close from either side ends all work, reaches the owner once, reaches the host if the owner closed, and leaves measurements with a result.
- `bridge-recovery-react` renders with both pinned React versions while commits fail at different moments, and tests what the bridge relies on in React itself.
- `bridge-recovery-states` tries every short sequence of inputs, and lets both sides finish after each one.

## How to get to it (user POV)

From the checkout root, run `corepack pnpm test` and `corepack pnpm test:react` in `packages/reconciler`.

## Driving it with Node

Preconditions: Use Node 22 with Corepack. Set `EVIDENCE_DIR` as in the verification map and save each output and exit code under `$EVIDENCE_DIR/bridge-recovery/`. Skip native builds and GPU setup.

- **Install** — Run `cd packages/reconciler && corepack pnpm install --frozen-lockfile --ignore-scripts`, then install both adapters as described in [React dependency isolation](./react-isolation.md). No lockfile should change.
- **Without React** — Run `corepack pnpm test`. Expect 159 passing tests with no skips. 46 of them are in `test/root-bridge.test.mjs` and 5 in `test/bridge-states.test.mjs`. The others belong to the [bridge tree record](./bridge-tree-record.md) and [Wire V1 conformance](./wire-v1.md).
- **Short sequences** — Run `node --test test/bridge-states.test.mjs`. It prints how many states it reached from each start, 280761 in all. It uses four threads and takes about 25 seconds.
- **With React** — Run `corepack pnpm test:react`. It builds the package and runs two files in a development and then a production process. Expect 296 passing tests in each, with no skips. 176 of them are in `adapters/bridge-recovery.test.mjs`, 88 per React version.

## Gotchas

- Running a test file directly uses the last build in `dist`. Run `corepack pnpm build` after changing a source file.
- The name in brackets after a test says when messages move: only when the test asks (`queued`), also while a measurement waits (`measuring`), inside every call, as in a browser (`direct`), or inside every call but only for what was sent before it (`late`).
- A failure in the short sequences names the start, the mode and the inputs. The same inputs always fail in the same way.
- The host is the JavaScript reference model. Nothing is drawn, and no thread waits.
- Resizing and limits on queues and slots are not covered.
