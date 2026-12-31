# React app with Tailwind

App developers write React 19 components with Tailwind classes and build them into one file for the QuickJS runtime. The build names every class that it cannot translate, and elements change their look with the pointer, the focus and the width of the window.

## Sub-features

- `app-classes` finds every class list in the source and stops with file, line and column where it cannot. It reads `@theme` from the CSS that the app imports, also from a package.
- `app-gaps` warns about each class that the host cannot show, with the reason.
- `app-states` changes the style for `hover:`, `active:`, `focus:`, `focus-visible:`, `disabled:`, `sm:` to `2xl:` and `dark:` without rendering a component.
- `app-events` runs `onClick`, `onKeyDown`, `onFocus`, `onBlur` and `onChange`, for controlled and uncontrolled fields: `TextInput` for one line and `TextArea` for many.
- `app-errors` gives an error in the host's log its file, line and column in the source. Code of packages keeps its place in the built file.

## How to get to it (user POV)

Run `blood-react build APP.tsx --out FILE.js`, as the [package README](../../../../packages/cli/README.md) shows.

## Driving it with Node

Preconditions: Use Node 22.18 or newer with Corepack. Install and build `packages/tailwind`, `packages/reconciler`, `packages/core` and `packages/cli` with the commands under "Checks" in the package README. Set `EVIDENCE_DIR` as described in the verification map.

- **Tests:** Run `corepack pnpm test` in `packages/cli`. Expect no failures, in a few seconds. On macOS one test is skipped, which is about other systems, and elsewhere none.
- **The same in QuickJS and Blood:** Install `packages/reconciler/adapters/react19`, put `blood` on `PATH`, and run `corepack pnpm test:native` in `packages/cli`. Expect one line, `ok: N tests make the same steps in Node, in QuickJS and in Blood`, in under two minutes.
- **The first app:** Run `demos/first-app/build.sh`, then `corepack pnpm test` and `corepack pnpm test:native` in `demos/first-app`. Expect no warning from the build, no failures, and `ok: N tests make the same steps in Node, in QuickJS and in Blood`.
- **Start:** Run `blood-react start demos/first-app/src/main.tsx` on another system than macOS. Expect exit code 1 and one line that says that it only works on macOS so far. `start.test.mjs` runs the rest against a stand-in for the toolchain.
- **The first app against Chromium:** Run `demos/first-app/build.sh`, put `blood` on `PATH`, and run `node scripts/compare-app.mjs`. React runs in QuickJS, and the host lays out its tree with a test font. Expect a line with `ok:` for each app. It names the known mistakes and the steps that are not compared yet, and fails when a known mistake is gone or another one is there. The input goes through the view of the host: pointer, wheel, typing and keys. After three steps the pixels are compared too, but not under texts, and each picture has a line with how many px that were. `node pkg/app_check/web/record.mjs CHROMIUM` records Chromium again, with real Tailwind.
- **Fields against Chromium:** The same command runs `demos/first-app/test/fields.tsx`, whose fields change what is typed: to upper case, to five letters, to digits only, to nothing after Enter. A user types, selects, cuts, pastes, undoes and composes. After each step the text, the selection, the focus and the events of the handlers are compared, in their order. Three steps type, cut and paste faster than React answers. Expect eight lines with `different on purpose after`, each with its reason, and `ok:` with 62 steps.
- **The real window against Chrome:** On a Mac, after the test of `pkg/app` has saved its pictures, run `node scripts/compare-window.mjs CHROME PICTURE...`. Chrome does the same steps with the same system font. Expect one line for each picture with how many px were compared, and `ok: N pictures are as in ...`.
- **A mistake in an app:** Build a file with `<View className={'p-' + Math.random()} />`. Expect exit code 1, no output file, and one line `FILE:LINE:COLUMN: error: the build cannot know the classes of ...`.
- **A wrong call:** Run `blood-react build APP.tsx --wrong`. Expect exit code 2, the reason, and the line `usage: ...`, without a stack.
- **A class that the host cannot show:** Build one with `className="shadow-md"`. Expect exit code 0 and the warning ``FILE:LINE:COLUMN: warning: `shadow-md` does not all work: V1 has no box-shadow``.

## Gotchas

- The tests run the built file on the reference model of the host. The model has no layout: only the outermost element can be measured, and it is as wide as the window.
- `packages/core/test/window.mjs` stands in for the pointer, the focus and the keys of the native host. It follows the same rules, but it is not the same code.
