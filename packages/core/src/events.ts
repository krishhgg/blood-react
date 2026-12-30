/** Turns the host's events into the states and handlers of elements. */

import * as wire from '../../../wire/v1/constants.js';
import type { TreeEvent } from '../../reconciler/src/host-frames.js';
import type { RootBridge } from '../../reconciler/src/root-bridge.js';
import type { HostNode } from '../../reconciler/src/tree-record.js';
import type { ElementEvent, Handlers } from './elements.js';
import { report } from './errors.js';
import { isField, type HostElement } from './host-element.js';

type HandlerName = keyof Handlers | 'onChange';
type Of<Kind extends TreeEvent['kind']> = Extract<TreeEvent, { kind: Kind }>;
type Details = Omit<Readonly<Record<string, unknown>>, keyof ElementEvent>;

const modifiersOf = ({ mods }: { readonly mods: number }) => ({
  shiftKey: (mods & wire.MOD_SHIFT) !== 0, ctrlKey: (mods & wire.MOD_CTRL) !== 0,
  altKey: (mods & wire.MOD_ALT) !== 0, metaKey: (mods & wire.MOD_META) !== 0,
});

export class EventTarget {
  /** From the element that the left button went down on up to the root, while it is down. */
  private pressed: readonly HostElement[] = [];
  /** The button that Space went down on. */
  private pressedByKey: HostElement | null = null;

  constructor(private readonly bridge: RootBridge, private readonly elementOf: (node: HostNode) => HostElement | undefined) {}

  receive(event: TreeEvent): void {
    // Null if React has removed it since. The end of a press counts wherever it is.
    const node = this.bridge.record.findNode(event.structural_epoch, event.target_node);
    const path = this.pathFrom(node);
    if (event.kind === 'pointer') this.onPointer(event, path);
    const [target] = path;
    if (!target) return;
    if (event.kind === 'key') this.onKey(event, target, path);
    else if (event.kind === 'focus') this.onFocus(event, target, path);
    else if (event.kind === 'input') {
      this.bridge.handleEdit(target.node, event, () => { dispatch('onChange', path, event); });
    }
  }

  /** The element of the node, and all those around it. */
  private pathFrom(node: HostNode | null): HostElement[] {
    const path: HostElement[] = [];
    for (let at = node; at; at = at.parent) {
      const element = this.elementOf(at);
      if (element) path.push(element);
    }
    return path;
  }

  private onPointer(event: Of<'pointer'>, path: readonly HostElement[]): void {
    const isLeft = event.button === wire.POINTER_BUTTON_LEFT;
    switch (event.phase) {
      case wire.POINTER_PHASE_ENTER:
        // Without the button the press is over, even if nobody said so.
        if (!(event.mods & wire.MOD_BUTTON_LEFT)) this.release();
        path[0]?.setState('hover', true);
        break;
      case wire.POINTER_PHASE_LEAVE:
        path[0]?.setState('hover', false);
        break;
      case wire.POINTER_PHASE_DOWN:
        if (!isLeft) break;
        this.release();
        this.pressed = path;
        for (const element of path) element.setState('active', true);
        break;
      case wire.POINTER_PHASE_UP: {
        if (!isLeft) break;
        const { pressed } = this;
        this.release();
        // The click goes to what is around both ends of the press.
        const clicked = path.findIndex(element => pressed.includes(element));
        if (clicked !== -1) click(path.slice(clicked), event, event.x_milli / 1000, event.y_milli / 1000);
        break;
      }
      case wire.POINTER_PHASE_CANCEL:
        this.release();
        break;
    }
  }

  private release(): void {
    const { pressed } = this;
    this.pressed = [];
    for (const element of pressed) element.setState('active', false);
  }

  private onKey(event: Of<'key'>, target: HostElement, path: readonly HostElement[]): void {
    const isButton = target.type === 'button' && !target.isDisabled;
    if (event.phase === wire.KEY_PHASE_UP) {
      if (event.key !== ' ' || this.pressedByKey !== target) return;
      this.releaseKey();
      if (isButton) click(path, event, 0, 0);
      return;
    }
    const isRepeat = (event.key_flags & wire.KEY_FLAG_REPEAT) !== 0;
    const prevented = !target.isDisabled && dispatch('onKeyDown', path, event, {
      ...modifiersOf(event), key: event.key, code: event.code, repeat: isRepeat,
      isComposing: (event.key_flags & wire.KEY_FLAG_IS_COMPOSING) !== 0,
    });
    if (target.preventsKeys) {
      const { structural_epoch, target_node, event_seq } = event;
      this.bridge.acknowledgeEvent(target.node, { structural_epoch, node_id: target_node, event_seq, event_bit: wire.EVENT_MASK_KEY_DOWN, prevented });
    }
    if (!isButton || prevented) return;
    if (event.key === 'Enter') click(path, event, 0, 0);
    if (event.key === ' ' && !isRepeat) {
      this.pressedByKey = target;
      target.setState('active', true);
    }
  }

  private releaseKey(): void {
    this.pressedByKey?.setState('active', false);
    this.pressedByKey = null;
  }

  private onFocus(event: Of<'focus'>, target: HostElement, path: readonly HostElement[]): void {
    if (event.focus_kind === wire.FOCUS_GAINED) {
      target.setState('focus', true);
      // The host sends the press first, so the focus comes from a press exactly while one lasts.
      target.setState('focus-visible', isField(target.type) || this.pressed.length === 0);
      dispatch('onFocus', path, event);
    } else if (event.focus_kind === wire.FOCUS_LOST) {
      this.releaseKey();
      target.setState('focus', false);
      target.setState('focus-visible', false);
      dispatch('onBlur', path, event);
    }
  }
}

/** A disabled button takes the click, and nothing happens. */
function click(path: readonly HostElement[], event: Of<'pointer' | 'key'>, clientX: number, clientY: number): void {
  if (path.some(element => element.isDisabled)) return;
  dispatch('onClick', path, event, { ...modifiersOf(event), clientX, clientY });
}

/** Runs the handlers from the target up, each even if another one throws. Returns whether one prevented the default. */
function dispatch(name: HandlerName, path: readonly HostElement[], { timestamp_us }: TreeEvent, details: Details = {}): boolean {
  let isPrevented = false;
  let isStopped = false;
  for (const currentTarget of path) {
    const handler = currentTarget.props[name] as ((event: ElementEvent) => void) | undefined;
    if (!handler) continue;
    const event: ElementEvent = {
      ...details, type: name.slice(2).toLowerCase(), target: path[0]!, currentTarget, timeStamp: Number(timestamp_us) / 1000,
      get defaultPrevented() { return isPrevented; },
      preventDefault() { isPrevented = true; },
      stopPropagation() { isStopped = true; },
    };
    try {
      handler(event);
    } catch (error) {
      report(error);
    }
    if (isStopped) break;
  }
  return isPrevented;
}
