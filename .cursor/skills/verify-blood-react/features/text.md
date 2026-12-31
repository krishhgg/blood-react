# Text

Contributors can check where `pkg/text` breaks a text into lines, how large it is, and where carets and selections are. No app uses the package yet.

## Sub-features

- `text-blood` checks exact lines at any width, white space and heights across spans, directions, fragments, ellipses, carets, also on empty lines, selections, offsets, refusals and kept words on native and VM targets.

## How to get to it (user POV)

Run the checks from the checkout root. [Text engine](../../../../docs/architecture/text-engine.md) explains the design.

## Driving it with Blood

Preconditions: Use Blood 0.0.23. No packages and no GPU are needed.

- **Blood:** Run `BLOOD_NO_VERDICT_CACHE=1 blood test pkg/text/` and the same with `--engine vm`. Expect all tests to pass on each, with zero skips and refusals.

## Gotchas

- A text that `pkg/text` cannot lay out is refused with the reason. Remove the refusal only together with the feature.
- After new Unicode data, run `node scripts/gen-text-tables.mjs DIR`, then all of the above.
