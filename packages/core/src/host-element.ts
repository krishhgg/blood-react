/** One element of an app on its node: what its props, classes and state give to the node. */

import * as wire from '../../../wire/v1/constants.js';
import type { NodeFields, PropValue } from '../../reconciler/src/node-fields.js';
import type { RootBridge } from '../../reconciler/src/root-bridge.js';
import type { HostNode } from '../../reconciler/src/tree-record.js';
import { conditionBits, type ClassStyle, type ClassStyles } from './class-styles.js';
import type { ElementHandle, ElementType, FieldProps, ViewProps } from './elements.js';

export type HostProps = Omit<ViewProps & FieldProps, 'ref'>;

/** What all elements of a window share. */
export interface ElementWindow {
  readonly bridge: RootBridge;
  readonly classes: ClassStyles;
  /** The bits of the width and of `dark` that hold now. */
  readonly media: number;
  /** For the elements from this node down. */
  setMediaIn(top: HostNode, media: number): void;
}

/** Where React is in the tree: inside a `Text` there can only be text. */
export type HostContext = 'box' | 'text';

const text = ['children', 'className', 'id', 'aria-label', 'ref', 'onClick'];
const common = [...text, 'onKeyDown', 'onFocus', 'onBlur'];
const button = [...common, 'disabled'];
const field = [...button, 'value', 'defaultValue', 'placeholder', 'readOnly', 'onChange'];
const known: Readonly<Record<ElementType, ReadonlySet<string>>> = {
  root: new Set(common), view: new Set(common), text: new Set(text), scroll: new Set(common),
  button: new Set(button), input: new Set(field), area: new Set(field),
};
const names: Readonly<Record<ElementType, string>> = {
  root: 'The root', view: 'View', text: 'Text', scroll: 'ScrollView', button: 'Button', input: 'TextInput', area: 'TextArea',
};

const pressEvents = wire.EVENT_MASK_POINTER_DOWN | wire.EVENT_MASK_POINTER_UP | wire.EVENT_MASK_POINTER_CANCEL;
const focusEvents = wire.EVENT_MASK_FOCUS | wire.EVENT_MASK_BLUR;
const fieldEvents = focusEvents | wire.EVENT_MASK_TEXT_INPUT;
/** What the element needs without any handler. Only these can have the focus. The root hears of every press, so none is left without its end. */
const ownEvents: Readonly<Partial<Record<ElementType, number>>> = {
  root: pressEvents,
  button: pressEvents | focusEvents | wire.EVENT_MASK_KEY_DOWN | wire.EVENT_MASK_KEY_UP,
  input: fieldEvents,
  area: fieldEvents,
};

export const isField = (type: ElementType): boolean => type === 'input' || type === 'area';

/** What a span can have. Its paragraph has everything else. */
const spanProperties: ReadonlySet<number> = new Set([
  wire.STYLE_PROP_COLOR, wire.STYLE_PROP_FONT_FAMILY, wire.STYLE_PROP_FONT_SIZE, wire.STYLE_PROP_FONT_WEIGHT, wire.STYLE_PROP_LETTER_SPACING,
]);

export const nodeOf = (instance: HostElement | HostNode): HostNode => instance instanceof HostElement ? instance.node : instance;

export class HostElement implements ElementHandle {
  readonly node: HostNode;
  /** The host waits for JavaScript before a key does something. It must not change while the node lives, or an answer could miss its question. */
  readonly preventsKeys: boolean;
  private readonly isSpan: boolean;
  private style: ClassStyle;
  private states = 0;
  private events = 0;
  private media: number;
  /** Whether something inside was made while other media held. React can make a tree long before it places it. */
  private isMixed = false;

  constructor(readonly window: ElementWindow, readonly type: ElementType, public props: HostProps, context: HostContext) {
    this.media = window.media;
    if (context === 'text' && type !== 'text') throw new Error(`${names[type]} is inside of a Text, which can only hold text`);
    this.isSpan = context === 'text';
    this.preventsKeys = isField(type) && props.onKeyDown !== undefined;
    this.style = this.findStyle(props);
    this.node = window.bridge.record.createNode(kindOf(type, context), this.fields(props), type === 'button' || isField(type));
  }

  get id(): string { return this.props.id ?? ''; }
  get value(): string { return this.node.input?.text ?? ''; }
  set value(text: string) { this.window.bridge.setText(this.node, text); }
  get isDisabled(): boolean { return this.props.disabled === true; }

  /** React has new props. */
  update(props: HostProps): void {
    this.style = this.findStyle(props);
    this.window.bridge.record.update(this.node, this.fields(props));
    this.props = props;
  }

  setState(state: 'hover' | 'active' | 'focus' | 'focus-visible', holds: boolean): void {
    const bit = conditionBits[state];
    this.setBits(holds ? this.states | bit : this.states & ~bit, this.media);
  }

  setMedia(media: number): void { this.setBits(this.states, media); }

  /** Adds a child before this element is in the window. */
  addFirst(child: HostElement | HostNode): void {
    this.node.record.insertBefore(this.node, nodeOf(child));
    if (child instanceof HostElement) this.isMixed ||= child.isMixed || child.media !== this.media;
  }

  /** Call when the element gets into the window. */
  catchUp(): void {
    const { media } = this.window;
    if (!this.isMixed && this.media === media) return;
    this.isMixed = false;
    this.window.setMediaIn(this.node, media);
  }

  private setBits(states: number, media: number): void {
    const changed = (states ^ this.states) | (media ^ this.media);
    this.states = states;
    this.media = media;
    if (changed & this.style.bits) this.window.bridge.updateNode(this.node, this.fields(this.props));
  }

  private findStyle({ className }: HostProps): ClassStyle {
    const { type } = this;
    const style = this.window.classes.find(type === 'view' || type === 'text' ? 'plain' : type, className);
    if (this.isSpan) {
      for (const property of style.when(-1).keys()) {
        if (!spanProperties.has(property)) throw new Error(`A Text inside of a Text can only have a font and a color, and "${className}" sets more`);
      }
    }
    return style;
  }

  private fields(props: HostProps): NodeFields {
    for (const name in props) if (!known[this.type].has(name)) throw new Error(`${names[this.type]} has no prop "${name}"`);
    const { type, style } = this;
    if (this.isSpan && props['aria-label'] !== undefined) throw new Error('A Text inside of a Text cannot have an aria-label. Set it on the outer one');
    const isDisabled = props.disabled === true;
    const holds = this.states | this.media | (isDisabled ? conditionBits.disabled : 0);
    // Bits only come and never go. Else the end of something could be missed, such as the pointer leaving.
    this.events |= eventsOf(type, props, style);
    const label = props['aria-label'];
    return {
      name: props.id,
      value: props.value,
      default_value: props.defaultValue,
      style: style.when(holds),
      props: propsOf(type, props),
      events: { bubble_mask: this.events, prevent_default_mask: this.preventsKeys ? wire.EVENT_MASK_KEY_DOWN : 0 },
      a11y: type === 'button' || isField(type) || label !== undefined ? {
        role: type === 'button' ? wire.A11Y_ROLE_BUTTON : isField(type) ? wire.A11Y_ROLE_TEXTBOX : wire.A11Y_ROLE_GROUP,
        state_flags: (isDisabled ? wire.A11Y_STATE_DISABLED : 0) | (props.readOnly === true ? wire.A11Y_STATE_READONLY : 0)
          | (type === 'area' ? wire.A11Y_STATE_MULTILINE : 0),
        label,
      } : undefined,
    };
  }
}

function kindOf(type: ElementType, context: HostContext): number {
  if (context === 'text') return wire.NODE_KIND_TEXT_SPAN;
  if (type === 'input') return wire.NODE_KIND_INPUT;
  if (type === 'area') return wire.NODE_KIND_TEXT_AREA;
  return type === 'scroll' ? wire.NODE_KIND_SCROLL_VIEW : wire.NODE_KIND_VIEW;
}

function eventsOf(type: ElementType, props: HostProps, { bits }: ClassStyle): number {
  return (ownEvents[type] ?? 0)
    | (props.onClick || bits & conditionBits.active ? pressEvents : 0)
    | (bits & conditionBits.hover ? wire.EVENT_MASK_POINTER_ENTER_LEAVE : 0)
    | (props.onKeyDown ? wire.EVENT_MASK_KEY_DOWN : 0);
}

const isTrue: PropValue = { kind: 'Bool', value: true };

function propsOf(type: ElementType, { disabled, readOnly, placeholder }: HostProps): ReadonlyMap<string, PropValue> | undefined {
  if (type !== 'button' && !isField(type)) return undefined;
  const props = new Map<string, PropValue>();
  if (disabled) props.set('disabled', isTrue);
  if (readOnly) props.set('readOnly', isTrue);
  if (placeholder) props.set('placeholder', { kind: 'String', value: placeholder });
  return props;
}
