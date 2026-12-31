/** The elements of an app, with their props and events. */

import type { FC, ReactNode, Ref } from 'react';

/** What a `ref` gives, and the target of an event. */
export interface ElementHandle {
  readonly id: string;
  /** The text of a field, and '' for all others. A new text is sent at once, but `onChange` does not run. */
  value: string;
}

export interface ElementEvent {
  readonly type: string;
  /** The deepest element that the event is about. */
  readonly target: ElementHandle;
  /** The one whose handler runs. */
  readonly currentTarget: ElementHandle;
  readonly timeStamp: number;
  readonly defaultPrevented: boolean;
  /** Of the default actions, only what a key does to a field and the click by Enter and Space can be prevented. */
  preventDefault(): void;
  stopPropagation(): void;
}

interface Modifiers {
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
}

export interface ClickEvent extends ElementEvent, Modifiers {
  /** Px from the top left of the window. Both are 0 for a click by a key. */
  readonly clientX: number;
  readonly clientY: number;
}

export interface KeyEvent extends ElementEvent, Modifiers {
  /** As in the DOM, such as `a`, `Enter` and `ArrowLeft`. */
  readonly key: string;
  readonly code: string;
  readonly repeat: boolean;
  /** An input method uses this key, so it is not for the app. */
  readonly isComposing: boolean;
}

export type ChangeEvent = ElementEvent;
export type FocusEvent = ElementEvent;

export interface Handlers {
  readonly onClick?: (event: ClickEvent) => void;
  readonly onKeyDown?: (event: KeyEvent) => void;
  readonly onFocus?: (event: FocusEvent) => void;
  readonly onBlur?: (event: FocusEvent) => void;
}

interface CommonProps extends Handlers {
  readonly id?: string;
  /** Tailwind classes. The build has to see them, see `packages/cli/README.md`. */
  readonly className?: string | false | null;
  readonly 'aria-label'?: string;
  readonly ref?: Ref<ElementHandle>;
}

export interface ViewProps extends CommonProps {
  readonly children?: ReactNode;
}

/** Nothing in a text can have the focus, so it hears of no focus and no key. */
export type TextProps = Omit<ViewProps, 'onKeyDown' | 'onFocus' | 'onBlur'>;

export interface ButtonProps extends ViewProps {
  readonly disabled?: boolean;
}

/** Of a `TextInput` and a `TextArea`. */
export interface FieldProps extends CommonProps {
  /** Makes React own the text: it only changes with this prop. */
  readonly value?: string;
  /** The first text of a field that owns its text. */
  readonly defaultValue?: string;
  readonly placeholder?: string;
  readonly disabled?: boolean;
  readonly readOnly?: boolean;
  /** Runs after each edit. `event.target.value` has the new text. */
  readonly onChange?: (event: ChangeEvent) => void;
}

export type TextInputProps = FieldProps;
export type TextAreaProps = FieldProps;

/** What the renderer calls each element. */
export type ElementType = 'root' | 'view' | 'text' | 'button' | 'input' | 'area' | 'scroll';

// The renderer knows them by name, so nothing stands between an app and its nodes.
const element = <Props>(type: ElementType) => type as unknown as FC<Props>;

/** A box, like a `div`. */
export const View = element<ViewProps>('view');
/** A paragraph, like a `p`. Inside another `Text` it is a part of that text with its own font and color, like a `span`. */
export const Text = element<TextProps>('text');
/** Reacts to the pointer, Enter and Space. */
export const Button = element<ButtonProps>('button');
/** A field for one line of text. */
export const TextInput = element<TextInputProps>('input');
/** A field for many lines, where Enter starts a new one. It needs a size, such as `h-24 w-full`. */
export const TextArea = element<TextAreaProps>('area');
/** A box that scrolls down when its content is higher. It needs a height, such as `h-64`, or `flex-1` in a column. */
export const ScrollView = element<ViewProps>('scroll');
