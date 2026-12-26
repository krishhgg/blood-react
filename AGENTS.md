# Contributor and agent instructions

## Stack and toolchain

- Blood toolchain: `0.0.23` (pinned in `workspace.blood`).
- Run `blood test` in the inner loop.
- Run `blood check`, `blood lint`, and `blood test` before opening a pull request.
- Keep pull requests small, independently verifiable, and backed by automated tests and real execution evidence.

## Repository layout

- `workspace.blood`: Blood workspace manifest.
- `pkg/`: Blood libraries and native runtime packages.
- `packages/`: TypeScript/React packages (reconciler, core, router, forms, tailwind, web, cli, devtools).
- `demos/`: Full cross-platform demo applications (code editor, million-row data grid, monitoring dashboard, infinite node canvas, messaging app, launch demo).
- `benchmarks/`: Reproducible cross-framework benchmark suite.
- `docs/`: Documentation, architecture specs, compatibility matrix, and migration guides.

## Verification upkeep

Project-local verification skills live under `.cursor/skills/` (end-to-end `verify-blood-react` and formal verification skills) once runnable surfaces exist:

- Any PR that changes, adds, or removes user-facing behavior must update the end-to-end verification skill and its feature map in the same PR.
- Any PR that modifies formally verified code must rerun and sync the formal verification skill before marking the PR ready.
- Never weaken a test, invariant, or feature check to make it pass.
- Report real measured numbers with sample counts, ranges, and limiters. Never fabricate or cherry-pick benchmark results.
