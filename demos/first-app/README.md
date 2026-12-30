# First app

A counter, and a list that you can add to and remove from. It is an ordinary React 19 app with Tailwind classes, and native code draws it in a Mac window: no browser is part of it. You can click, type, scroll and use the key Tab.

## Try it on a Mac

You need:

- a Mac with Apple silicon,
- the Command Line Tools of Xcode 16.3 or newer (`xcode-select --install`),
- Node 22.18 or newer with Corepack, which gets the right pnpm by itself,
- Blood 0.0.23, which the second step below installs.

```sh
git clone https://github.com/krishhgg/blood-react && cd blood-react

# Downloads Blood, checks its SHA-256 and puts it into this folder. A folder of that name is replaced.
BLOOD_INSTALL_DIR="$HOME/blood-0.0.23" bash scripts/install-blood-ci.sh
export PATH="$HOME/blood-0.0.23:$PATH"

blood pkg fetch
demos/first-app/build.sh
node packages/cli/dist/packages/cli/src/main.js start demos/first-app/src/main.tsx
```

The last command builds the app and the native program, and opens the window. Each start builds the program again, which takes about a quarter of a minute. Close the window or press Ctrl-C to end it. What the app writes to the console is in the terminal, and so are errors, with their place in the source.

To change the app, edit the files in `src` and run the last command again. The [README of the command](../../packages/cli/README.md) says which classes, elements and events there are.

## What does not work yet

- Only macOS has a window. On other systems the last command ends with a message.
- While you drag an edge of the window, the old picture stays. The app gets its new size when you let go.
- Tab does not scroll to an entry that is out of sight. And after Enter on "Remove", the next Tab begins at the top of the window.
- After "Add" with the mouse the focus stays on the button, because an app cannot move the focus to the field yet.
- The app looks the same when the system is dark. The host does not say whether it is.
- An entry that is too long ends in `…`, because the host has no `overflow-wrap` for long words.
- Input methods, such as the one for Japanese, and the menu for accents have only been tried with events of our tests, not by hand.
- Screen readers cannot read the content of the window.
- There is no reload while the app runs, and no app bundle for the Finder.

## Checks

After the build, in this folder:

```sh
corepack pnpm test          # on the reference model of the host
corepack pnpm test:native   # the same tests in QuickJS, on the native lane in Blood
```

They run the built app and do what a user does: count, type, add with the button and with Enter, remove, and look at the colors for hover and press. `test:native` needs `packages/reconciler/adapters/react19` installed and `blood` on `PATH`. Neither of them draws the app or lays it out.

In the root of the repository, `node scripts/compare-app.mjs` does that without a window, and compares places, colors and px with a record of Chromium after each step.
