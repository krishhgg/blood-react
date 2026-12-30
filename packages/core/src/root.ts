/** One window of an app: React's commits go to the host through the bridge, and the host's events to the app. */

import { createElement, useLayoutEffect, type ReactNode } from 'react';
import createReconciler, { type ErrorHandler } from 'react-reconciler';
import { ConcurrentRoot, DefaultEventPriority, NoEventPriority } from 'react-reconciler/constants.js';
import * as wire from '../../../wire/v1/constants.js';
import type { TreeEvent } from '../../reconciler/src/host-frames.js';
import type { NodeFields } from '../../reconciler/src/node-fields.js';
import { RootBridge, type BridgeTransport } from '../../reconciler/src/root-bridge.js';
import type { RootListener } from '../../reconciler/src/native-transport.js';
import type { HostNode } from '../../reconciler/src/tree-record.js';
import { bitsOfWidth, conditionBits, type ClassStyles } from './class-styles.js';
import type { ElementType } from './elements.js';
import { report } from './errors.js';
import { EventTarget } from './events.js';
import { HostElement, nodeOf, type ElementWindow, type HostContext, type HostProps } from './host-element.js';

export interface AppRoot {
  /** Shows this element instead of the last one. */
  render(app: ReactNode): void;
  /** Whether `dark:` classes hold. */
  setDark(isDark: boolean): void;
}

export interface RootOptions {
  readonly root_id: number;
  readonly root_incarnation: bigint;
  readonly classes: ClassStyles;
  readonly isDark: boolean;
  /** Opens the way to the host. It has mounted the root. */
  readonly connect: (listener: RootListener) => BridgeTransport;
}

type Instance = HostElement | HostNode;

class Root implements AppRoot, ElementWindow {
  readonly bridge: RootBridge;
  readonly classes: ClassStyles;
  media: number;
  private readonly elements = new WeakMap<HostNode, HostElement>();
  private readonly events: EventTarget;
  private readonly container: object;

  constructor({ root_id, root_incarnation, classes, connect, isDark }: RootOptions) {
    this.classes = classes;
    this.media = isDark ? conditionBits.dark : 0;
    const transport = connect({
      receive: message => { this.bridge.receive(message); },
      onEvent: event => { this.onEvent(event); },
    });
    this.bridge = new RootBridge({
      root_id, root_incarnation, transport, schedule: queueMicrotask,
      flushSync: work => { reconciler.flushSyncFromReconciler(work); },
      onResize: ({ width_milli }) => { this.setWidth(width_milli); },
      onClose({ rejection }) {
        if (rejection) report(new Error(`The host refused what the app shows, and closed it: error ${rejection.error_code}`, { cause: rejection.cause }));
      },
    });
    this.events = new EventTarget(this.bridge, node => this.elements.get(node));
    this.container = reconciler.createContainer(this, ConcurrentRoot, null, false, null, '', report, caught, caught, () => {});
  }

  render(app: ReactNode): void {
    reconciler.updateContainer(createElement(Window, { root: this }, app), this.container, null, null);
  }

  setDark(isDark: boolean): void {
    this.setMedia(isDark ? this.media | conditionBits.dark : this.media & ~conditionBits.dark);
  }

  /** The wire has no size for a new root, so the outermost element measures itself if a class needs the width. */
  followWidth(): (() => void) | undefined {
    if (!this.classes.needsWidth) return undefined;
    return this.bridge.registerMeasuring(() => {
      const { first } = this.bridge.record.root;
      const { status, width_milli } = first ? this.bridge.measure(first) : { status: wire.MEASURE_STATUS_INVALID_NODE, width_milli: 0 };
      if (status === wire.MEASURE_STATUS_OK) this.setWidth(width_milli);
    });
  }

  private setWidth(width_milli: number): void {
    this.setMedia(this.media & conditionBits.dark | bitsOfWidth(width_milli));
  }

  private setMedia(media: number): void {
    if (media === this.media) return;
    this.media = media;
    this.setMediaIn(this.bridge.record.root, media);
  }

  setMediaIn(top: HostNode, media: number): void {
    for (let node: HostNode | null = top; node; node = nextInTree(node, top)) this.elements.get(node)?.setMedia(media);
  }

  createElement(type: ElementType, props: HostProps, context: HostContext): HostElement {
    const element = new HostElement(this, type, props, context);
    this.elements.set(element.node, element);
    return element;
  }

  createText(text: string): HostNode {
    return this.bridge.record.createNode(wire.NODE_KIND_TEXT, { text } satisfies NodeFields);
  }

  private onEvent(event: TreeEvent): void {
    // As for a click in a browser: React does the updates before the next event.
    if (event.kind === 'input') this.events.receive(event);
    else reconciler.discreteUpdates(() => { this.events.receive(event); });
  }
}

/** The node after this one, from the top down, or null after the last one under `top`. */
function nextInTree(node: HostNode, top: HostNode): HostNode | null {
  if (node.first) return node.first;
  let at: HostNode | null = node;
  while (at && at !== top && !at.next) at = at.parent;
  return at && at !== top ? at.next : null;
}

function Window({ root, children }: { root: Root; children?: ReactNode }): ReactNode {
  useLayoutEffect(() => root.followWidth(), [root]);
  return createElement('root', null, children);
}

/** An error boundary has it, or React could go on. */
const caught: ErrorHandler = (error, { componentStack }) => {
  console.error(error instanceof Error ? `${error.message}\n${error.stack}` : error, componentStack ?? '');
};

// React keeps the priority of an update in the host, and asks whether a commit must wait. Nothing here does.
let priority = NoEventPriority;

const reconciler = createReconciler({
  supportsMutation: true,
  supportsPersistence: false,
  supportsHydration: false,
  supportsMicrotasks: true,
  scheduleMicrotask: queueMicrotask,
  isPrimaryRenderer: true,
  noTimeout: -1,
  scheduleTimeout: setTimeout,
  cancelTimeout: clearTimeout,
  getCurrentUpdatePriority: () => priority,
  setCurrentUpdatePriority(next: number) { priority = next; },
  resolveUpdatePriority: () => priority || DefaultEventPriority,
  shouldAttemptEagerTransition: () => false,
  trackSchedulerEvent() {},
  resolveEventType: () => null,
  resolveEventTimeStamp: () => -1.1,
  maySuspendCommit: () => false,
  maySuspendCommitOnUpdate: () => false,
  maySuspendCommitInSyncRender: () => false,
  startSuspendingCommit: () => null,
  suspendInstance() {},
  suspendOnActiveViewTransition() {},
  waitForCommitToBeReady: () => null,
  getSuspendedCommitReason: () => null,
  requestPostPaintCallback() {},

  getRootHostContext: (): HostContext => 'box',
  getChildHostContext: (context: HostContext, type: ElementType): HostContext => type === 'text' ? 'text' : context,
  getPublicInstance: (instance: Instance) => instance,
  shouldSetTextContent: () => false,
  createInstance: (type: ElementType, props: HostProps, root: Root, context: HostContext) => root.createElement(type, props, context),
  createTextInstance: (text: string, root: Root) => root.createText(text),
  appendInitialChild: (parent: HostElement, child: Instance) => { parent.addFirst(child); },
  finalizeInitialChildren: () => false,
  preparePortalMount() { throw new Error('Portals are not built yet'); },

  prepareForCommit(root: Root) { root.bridge.beginCommit(); return null; },
  resetAfterCommit(root: Root) { root.bridge.endCommit(); },
  clearContainer(root: Root) { root.bridge.record.clear(); },
  appendChild: (parent: HostElement, child: Instance) => { place(parent.node, child); },
  insertBefore: (parent: HostElement, child: Instance, before: Instance) => { place(parent.node, child, before); },
  appendChildToContainer: (root: Root, child: Instance) => { place(root.bridge.record.root, child); },
  insertInContainerBefore: (root: Root, child: Instance, before: Instance) => { place(root.bridge.record.root, child, before); },
  removeChild: (parent: HostElement, child: Instance) => { parent.node.record.removeChild(parent.node, nodeOf(child)); },
  removeChildFromContainer: (root: Root, child: Instance) => { root.bridge.record.removeChild(root.bridge.record.root, nodeOf(child)); },
  commitUpdate: (element: HostElement, _type: ElementType, _previous: HostProps, props: HostProps) => { element.update(props); },
  commitTextUpdate: (node: HostNode, _previous: string, text: string) => { node.record.update(node, { text }); },
  hideInstance: (element: HostElement) => { element.node.record.setHidden(element.node, true); },
  unhideInstance: (element: HostElement) => { element.node.record.setHidden(element.node, false); },
  hideTextInstance: (node: HostNode) => { node.record.setHidden(node, true); },
  unhideTextInstance: (node: HostNode) => { node.record.setHidden(node, false); },
  detachDeletedInstance() {},
});

function place(parent: HostNode, child: Instance, before: Instance | null = null): void {
  if (child instanceof HostElement) child.catchUp();
  parent.record.insertBefore(parent, nodeOf(child), before && nodeOf(before));
}

export const openRoot = (options: RootOptions): AppRoot => new Root(options);
