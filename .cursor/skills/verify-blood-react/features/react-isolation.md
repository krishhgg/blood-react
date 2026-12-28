# React dependency isolation

Contributors can load both supported React versions in the same Node process and check which React and scheduler each reconciler sees.

## Sub-features

- `react-isolation` verifies the pinned versions, local resolution, and shared instances within each installation in both runtime modes.

## How to get to it (user POV)

Use the dependency isolation commands in the repository README from the checkout root.

## Driving it with Node

Preconditions: Use Node 22 with Corepack. Set `EVIDENCE_DIR` as in the verification map and save each output and exit code under `$EVIDENCE_DIR/react-isolation/`. Skip native builds and GPU setup.

- **Install** — Run `cd packages/reconciler/adapters`, then `(cd react18 && corepack pnpm install --frozen-lockfile --ignore-scripts)` and `(cd react19 && corepack pnpm install --frozen-lockfile --ignore-scripts)`. Expect React 18.3.1 with reconciler 0.29.2 and scheduler 0.23.2, and React 19.3.1 with reconciler 0.34.0 and scheduler 0.28.0. Neither lockfile should change.
- **Development** — Run `NODE_ENV=development node --test isolation.test.mjs`. Expect one passing development test with no skips.
- **Production** — Run `NODE_ENV=production node --test isolation.test.mjs`. Expect one passing production test with no skips.

## Gotchas

- Stay in the adapters directory for both tests. Installing the parent TypeScript package alone leaves the versioned dependencies missing.
- Run the modes in separate processes so the module cache cannot carry over. The test checks resolution and module identity. It does not mount a React tree or exercise a bundled runtime.
