# First app

A counter, and a list that you can add to and remove from. It is an ordinary React 19 app with Tailwind classes, and native code draws it: no browser is part of it.

```sh
demos/first-app/build.sh
```

This needs Node 22.18 or newer with Corepack. It makes `demos/first-app/dist/app.js`, one file for the QuickJS runtime.

There is no command yet that opens the app in a Mac window, because the program with the window is not finished.

## Checks

After the build, in this folder:

```sh
corepack pnpm test          # on the reference model of the host
corepack pnpm test:native   # the same tests in QuickJS, on the native lane in Blood
```

They run the built app and do what a user does: count, type, add with the button and with Enter, remove, and look at the colors for hover and press. `test:native` needs `packages/reconciler/adapters/react19` installed and `blood` on `PATH`. Neither of them draws the app or lays it out.

## What does not work yet

- Starting it in a window, see above. So pixels, scrolling, the caret, the clipboard and input methods are not checked with this app.
- The app looks the same when the system is dark. The host does not say whether it is.
- An entry that is too long ends in `…`, because the host has no `overflow-wrap` for long words.
- After "Add" with the mouse the focus stays on the button. An app cannot move the focus to the field yet.
