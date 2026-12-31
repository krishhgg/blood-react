# Bridge tree record

Contributors can check that what React renders becomes Wire V1 commits that build the same tree, and that the whole tree can be sent again after a commit fails.

## Sub-features

- `tree-record-commits` checks when node IDs are given out and cleared, slot reuse and retirement, event acknowledgments, changes that throw, portal order and memory release, without React.
- `tree-record-values` checks that a value that Wire V1 cannot carry is refused where React hands it over, with the encoder's own error. It tries every kind of value in every field, each limit, and 20,000 random nodes. Ordinary nodes must be accepted without encoding them.
- `tree-record-rebuild` checks an empty rebuild, one with changes that were never sent, and changes over the operation and byte limits, which are split into several commits both when first sealed and when rebuilt.
- `tree-record-inputs` checks the text and selection of inputs without React: accepted, rewritten and rejected edits, typing that JavaScript has not heard of, answers to an edit from an older epoch, events that are out of date, and offsets in text outside the BMP.
- `tree-record-typing` tries every short order of typing, moving the selection, hearing of an edit, answering it, an unrelated update, a commit arriving, a failure and a rebuild. No commit may replace typing that JavaScript has not heard of. Once everything has arrived, the text must be React's value or the latest typing.
- `tree-record-caret` tries every short order of typing, moving the caret, React's answers, a lost commit and the messages of the host's lane. Once everything has arrived, the record and the host must have the same text and selection.
- `tree-record-react` renders with both pinned React versions and compares each resulting tree with the rendered elements. Most scenarios run three times: with every commit applied, with a rebuild after every commit, and with every commit lost and rebuilt. It includes controlled and uncontrolled inputs that are typed into before, during and after a commit and across two rebuilds.
- `tree-record-random` makes random edits, typing, failures and rebuilds from fixed seeds on both React versions.

## How to get to it (user POV)

From the checkout root, run `corepack pnpm test` and `corepack pnpm test:react` in `packages/reconciler`.

## Driving it with Node

Preconditions: Use Node 22 with Corepack. Set `EVIDENCE_DIR` as in the verification map and save each output and exit code under `$EVIDENCE_DIR/bridge-tree-record/`. Skip native builds and GPU setup.

- **Install** — Run `cd packages/reconciler && corepack pnpm install --frozen-lockfile --ignore-scripts`, then install both adapters as described in [React dependency isolation](./react-isolation.md). No lockfile should change.
- **Without React** — Run `corepack pnpm test`. Expect 253 passing tests with no skips. 35 of them are in `test/tree-record.test.mjs`, 3 in `test/caret-states.test.mjs` and 4 in `test/node-fields.test.mjs`. The others belong to [bridge recovery](./bridge-recovery.md) and [Wire V1 conformance](./wire-v1.md). The typing test prints its size: 53,303 states for a controlled input in orders of up to 8 steps, and 2,513 for an uncontrolled one in up to 9. The caret test does the same with 22,798 states in orders of up to 9 steps.
- **With React** — Run `corepack pnpm test:react`. It builds the package and runs the same files in a development and then a production process. Expect 416 passing tests in each, with no skips. 120 of them are in `adapters/tree-record.test.mjs`, 60 per React version. The others belong to [bridge recovery](./bridge-recovery.md).
- **One seed** — A failed random test starts its message with `TREE_SEED=<number>`. Run `TREE_SEED=<number> NODE_ENV=production node --test --test-name-pattern=random adapters/tree-record.test.mjs` to repeat it. Use the `NODE_ENV` of the run that failed.

## Gotchas

- Running the React file directly uses the last build in `dist`. Run `corepack pnpm build` after changing a source file.
- The trees are built in the JavaScript reference model. Nothing is drawn, and no commit goes through a host.
- The tests ask for each rebuild themselves. [Bridge recovery](./bridge-recovery.md) checks when one starts, and that rejected edits are taken back.
- The reference model checks input events but does not change any text. `editInput` in `test/record-sim.mjs` makes the edit the way a host would, with `recordLocalEdit`, then encodes the event.
- React does not render when a handler rejects an edit. The bridge must call `restoreValue` after React has handled each edit, or the rejected text stays. An ordinary update with the same value does not take the text back, because React may not have handled the edit yet.
- React 18 leaves a portal visible when it hides a host node around it. React 19.3 hides the portal's content too. The test expects this difference.
