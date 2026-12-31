# Building an app

`blood-react build` makes one file for the QuickJS runtime from an app in TSX, with React 19 in production mode.

```sh
node packages/cli/dist/packages/cli/src/main.js build src/main.tsx --out app.js
```

```tsx
import { useState } from 'react';
import { Button, Text, View, render } from '@blood-react/core';

function App() {
  const [count, setCount] = useState(0);
  return (
    <View className="p-4 dark:bg-black">
      <Text className="text-lg">Count: {count}</Text>
      <Button className="rounded bg-blue-600 px-3 text-white hover:bg-blue-500" onClick={() => setCount(count + 1)}>More</Button>
    </View>
  );
}

render(<App />);
```

On a Mac, `start` in place of `build` opens the app in a window. It builds the same file and the program with the window, and ends with the exit code of that program: 0 when the window closes, 1 when the app throws while it loads. It needs `blood` on `PATH`.

```sh
node packages/cli/dist/packages/cli/src/main.js start src/main.tsx
```

`--development` keeps React's warnings, and `--minify` makes the file smaller. Neither changes what the app does.

## Class lists

The host knows no CSS. So the build reads the source, finds every list of classes that `className` can get, and turns each into values for the host with [`packages/tailwind`](../tailwind/README.md). It understands:

- text, also in template strings and with `+`,
- `? :`, `&&`, `||` and `??`,
- a `const` of the app, also from another file, and `styles.big` or `styles[size]` of an object that is one,
- `clsx`, from `@blood-react/core` or the package of that name, and `[...].filter(Boolean).join(' ')`.

A component can pass its own `className` on as it is, from `props.className` or `({ className })`, but not add to it or give it another name, because the build does not follow lists through components. As in React DOM, `false`, `null` and `undefined` give no class.

These stop the build, each with its file, line and column:

- an expression that only running the app would tell, or one that can give more than 4,096 lists,
- a name that Tailwind does not know,
- an entity such as `&amp;` in `className="..."`. Write the character itself,
- two classes that change each other's values, such as `leading-6 md:text-lg`. `text-sm/6 md:text-lg/6` says the same and works.

A class that the host cannot show, or only in part, is a warning with the reason, such as `shadow-md`: V1 has no box-shadow. A list that comes to an element in some other way, such as `{...props}` from a file or `styles[key]` with a key that is not there, throws when the element is made. So no class is ever dropped without a word.

A CSS file that the app imports, its own or that of a package, is for Tailwind: `@theme` and `@utility` count, and all else is ignored. `@import "tailwindcss"` can stand there and is not needed. Any other `@import` in it stops the build. CSS that a package imports by itself is ignored. A package whose `exports` name its CSS only for `style` or `import` is not found.

## Conditions

`hover:`, `active:`, `focus:`, `focus-visible:` and `disabled:` follow the element's own state. As in Chrome, a disabled button still takes `hover:` and `active:`, and `disabled:active:` can undo that. `sm:` to `2xl:` follow the width of the window. All of them change the style of the node, and no component renders again. `dark:` follows `render(<App />, { isDark })` and `root.setDark(isDark)`, because the host does not say yet whether the system is dark. `group-*`, `data-*`, `aria-*` and `checked:` are not built yet, and the build says so.

## Elements and events

- `View` is a box, `Text` a paragraph, `Button` a button, `TextInput` a field for one line, `TextArea` one for many lines, and `ScrollView` a box that scrolls. A `Text` inside of a `Text` is a part of that text, with its own font and color only, and without an `aria-label`.
- `onClick`, `onKeyDown`, `onFocus` and `onBlur` go up from the target as in the DOM, and `stopPropagation()` ends that. Enter and Space click a button that has the focus. A `Text` has only `onClick`, because nothing in it can have the focus.
- A field with `value` shows what React says, and one with `defaultValue` or neither keeps its own text. `onChange` runs after each edit, and `event.target.value` or `ref.current.value` has the text. If the app changes or refuses what was typed, the caret stays where the user types, where a browser puts it at the end.
- `preventDefault()` in `onKeyDown` stops what the key does to a field, if the field itself had an `onKeyDown` when it was made: the host waits for an answer only from such fields. So put a handler that clears or changes a field on Enter on the field itself. Behind one on a `View` around it, letters typed very fast can still go after the old text.
- A handler that throws does not stop the others. The error goes to the log of the host, with its place in the source of the app.

Not built yet: `maxLength`, the selection of a field in JavaScript, moving the focus from JavaScript, capture handlers, wheel, drag and pointer events of their own, inline styles, images, portals.

## Checks

```sh
(cd packages/tailwind && corepack pnpm install --frozen-lockfile --ignore-scripts && corepack pnpm build)
(cd packages/reconciler && corepack pnpm install --frozen-lockfile --ignore-scripts && corepack pnpm build)
(cd packages/core && corepack pnpm install --frozen-lockfile --ignore-scripts)
cd packages/cli && corepack pnpm install --frozen-lockfile --ignore-scripts && corepack pnpm test
```

The tests build small apps and run them on the reference model of the host. There the pointer, the focus and the keys do what the native host does with them. `corepack pnpm test:native` runs the same tests in QuickJS on the native lane, and compares each step of Blood with the model. For that install `packages/reconciler/adapters/react19` too, and have `blood` on `PATH`.
