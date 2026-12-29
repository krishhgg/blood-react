# Bridge tree record

Contributors can check that what React renders becomes Wire V1 commits that build the same tree, and that the whole tree can be sent again after a commit fails.

## Sub-features

- `tree-record-commits` checks when node IDs are given out and cleared, slot reuse and retirement, event acknowledgments, changes that throw, portal order and memory release, without React.
- `tree-record-rebuild` checks an empty rebuild, one with changes that were never sent, and changes over the operation and byte limits, which are split into several commits both when first sealed and when rebuilt.
- `tree-record-react` renders with both pinned React versions and compares each resulting tree with the rendered elements. Most scenarios run three times: with every commit applied, with a rebuild after every commit, and with every commit lost and rebuilt.
- `tree-record-random` makes random edits, failures and rebuilds from fixed seeds on both React versions.

## How to get to it (user POV)

From the checkout root, run `corepack pnpm test` and `corepack pnpm test:react` in `packages/reconciler`.

## Driving it with Node

Preconditions: Use Node 22 with Corepack. Set `EVIDENCE_DIR` as in the verification map and save each output and exit code under `$EVIDENCE_DIR/bridge-tree-record/`. Skip native builds and GPU setup.

- **Install** — Run `cd packages/reconciler && corepack pnpm install --frozen-lockfile --ignore-scripts`, then install both adapters as described in [React dependency isolation](./react-isolation.md). No lockfile should change.
- **Without React** — Run `corepack pnpm test`. Expect 135 passing tests with no skips. 17 of them are in `test/tree-record.test.mjs`. The others belong to [bridge recovery](./bridge-recovery.md) and [Wire V1 conformance](./wire-v1.md).
- **With React** — Run `corepack pnpm test:react`. It builds the package and runs the same files in a development and then a production process. Expect 226 passing tests in each, with no skips. 90 of them are in `adapters/tree-record.test.mjs`, 45 per React version. The others belong to [bridge recovery](./bridge-recovery.md).
- **One seed** — A failed random test starts its message with `TREE_SEED=<number>`. Run `TREE_SEED=<number> NODE_ENV=production node --test --test-name-pattern=random adapters/tree-record.test.mjs` to repeat it. Use the `NODE_ENV` of the run that failed.

## Gotchas

- Running the React file directly uses the last build in `dist`. Run `corepack pnpm build` after changing a source file.
- The trees are built in the JavaScript reference model. Nothing is drawn, and no commit goes through a host.
- The tests ask for each rebuild themselves. [Bridge recovery](./bridge-recovery.md) checks when one starts.
- React 18 leaves a portal visible when it hides a host node around it. React 19.3 hides the portal's content too. The test expects this difference.
