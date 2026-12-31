/** What an app of Blood React imports, beside React itself. */

import type { ReactNode } from 'react';
import { NativeThread, type BloodLane } from '../../reconciler/src/native-transport.js';
import { ClassStyles, type ClassTable } from './class-styles.js';
import { openRoot, type AppRoot } from './root.js';

export { Button, ScrollView, Text, TextArea, TextInput, View } from './elements.js';
export type {
  ButtonProps, ChangeEvent, ClickEvent, ElementEvent, ElementHandle, FocusEvent, KeyEvent, TextAreaProps, TextInputProps, TextProps, ViewProps,
} from './elements.js';
export { clsx, type ClassValue } from './clsx.js';
export type { AppRoot } from './root.js';

let classes: ClassTable | undefined;

/** The build calls this before the app runs. */
export function setClassTable(table: ClassTable): void { classes = table; }

/** Shows the app in the window. Call it once. */
export function render(app: ReactNode, { isDark = false }: { readonly isDark?: boolean } = {}): AppRoot {
  const { bloodLane } = globalThis as { bloodLane?: BloodLane };
  if (!classes || !bloodLane) throw new Error('An app only runs in the host, after `blood-react build` has made its file');
  const thread = new NativeThread(bloodLane);
  // The host mounts its window as root 1 before it runs the app.
  const mount = { root_id: 1, root_incarnation: 1n };
  const root = openRoot({ ...mount, classes: new ClassStyles(classes), isDark, connect: listener => thread.openRoot(mount, listener) });
  root.render(app);
  return root;
}
