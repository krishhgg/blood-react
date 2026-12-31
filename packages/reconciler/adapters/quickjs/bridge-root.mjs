// One React root on the native lane, with the least that React needs of a host. The real renderer will
// take its place. Nothing here is a stand-in for something that QuickJS lacks.
import * as wire from '../../../../wire/v1/constants.js';
import { NativeThread } from '../../dist/packages/reconciler/src/native-transport.js';
import { RootBridge } from '../../dist/packages/reconciler/src/root-bridge.js';
import { openReact } from '../react-host.mjs';

/**
 * `packages` are those of `loadReact`. `fieldsOf` gives what the record keeps of an element's props.
 * An `input` is a text field, all other elements are views, and all strings are texts. The host must have mounted root 1. An element with the prop
 * `focusable` can have the focus.
 */
export function openBridgeRoot(packages, { fieldsOf, onAccepted = () => {}, onEvent = () => {}, onResize = () => {}, onClose = failOnClose }) {
  const place = (parent, node, before) => record.insertBefore(parent, node, before);
  const { React, createRoot, flushSync } = openReact(packages, major => ({
    createInstance: (type, props) => record.createNode(type === 'input' ? wire.NODE_KIND_INPUT : wire.NODE_KIND_VIEW, fieldsOf(props), props.focusable === true),
    createTextInstance: text => record.createNode(wire.NODE_KIND_TEXT, { text }),
    appendInitialChild: (parent, node) => place(parent, node),
    prepareForCommit() { bridge.beginCommit(); return null; },
    resetAfterCommit() { bridge.endCommit(); },
    clearContainer: () => record.clear(),
    appendChild: place,
    appendChildToContainer: place,
    insertBefore: place,
    insertInContainerBefore: place,
    removeChild: (parent, node) => record.removeChild(parent, node),
    removeChildFromContainer: (parent, node) => record.removeChild(parent, node),
    prepareUpdate: () => true,
    commitUpdate: (node, ...rest) => record.update(node, fieldsOf(rest[major === 18 ? 3 : 2])),
    commitTextUpdate: (node, _previous, text) => record.update(node, { text }),
    detachDeletedInstance() {},
  }));
  const root = { root_id: 1, root_incarnation: 1n };
  const transport = new NativeThread(globalThis.bloodLane).openRoot(root, {
    receive(message) {
      bridge.receive(message);
      if (message.kind === 'accepted') onAccepted();
    },
    onEvent,
  });
  const bridge = new RootBridge({
    ...root, transport, flushSync, schedule: queueMicrotask, onResize, onClose,
  });
  const { record } = bridge;
  const { renderSync } = createRoot(record.root, () => error => { throw error; });
  return { React, bridge, record, flushSync, renderSync };
}

function failOnClose({ close_reason, rejection }) { throw new Error(`the root closed: ${close_reason} ${rejection?.error_code}`); }
