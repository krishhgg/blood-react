// Connects real React roots to TreeRecord. Every commit is sealed, encoded and
// applied to the Wire V1 reference model.
import assert from 'node:assert/strict';
import { C } from '../../../scripts/wire-v1-codec.mjs';
import { TreeRecord } from '../dist/packages/reconciler/src/tree-record.js';
import { connect } from '../test/record-sim.mjs';
import { openReact } from './react-host.mjs';

const kinds = {
  view: C.NODE_KIND_VIEW, span: C.NODE_KIND_TEXT_SPAN, image: C.NODE_KIND_IMAGE,
  input: C.NODE_KIND_INPUT, area: C.NODE_KIND_TEXT_AREA, scroll: C.NODE_KIND_SCROLL_VIEW,
};

// ---- What the record is given for a React element's props.

function propValue(value) {
  if (value === null) return { kind: 'Null' };
  switch (typeof value) {
    case 'string': return { kind: 'String', value };
    case 'number': return { kind: 'Float64', value };
    case 'bigint': return { kind: 'Int64', value };
    case 'boolean': return { kind: 'Bool', value };
  }
  throw new TypeError('Unsupported property value');
}

function styleValue(value) {
  if (value.kind) return value;
  if (Array.isArray(value)) return { kind: 'ColorRGBA8', value };
  return typeof value === 'string' ? { kind: 'String', value } : { kind: 'MilliPx', value };
}

function toFields(props) {
  const { id, a11y, events, style = {}, table, focusable, children, ref, value, defaultValue, onChange, ...rest } = props;
  return {
    value,
    default_value: defaultValue,
    name: id,
    a11y,
    events,
    props: new Map(Object.entries(rest).map(([key, value]) => [key, propValue(value)])),
    style: new Map(Object.entries(style).map(([key, value]) => [Number(key), styleValue(value)])),
    style_table: table && { version: table[0], id: table[1] },
  };
}

// ---- What the reference model should hold, worked out from the elements alone.

const isPromise = value => typeof value?.then === 'function';

/**
 * The visible tree that React elements describe, in the form `readTree` returns.
 * Portals follow in the order of `containers`, or in the order they are found.
 * `typed` has the text of inputs whose text is not React's, by `id`.
 */
export function expectedTree(React, element, containers = [], typed = new Map()) {
  const portals = new Map(containers.map(container => [container, []]));
  const names = new Map();

  function walk(element, portals) {
    if (element === null || element === undefined || typeof element === 'boolean' || element === '') return [];
    if (typeof element !== 'object') {
      return [{ kind: C.NODE_KIND_TEXT, text: String(element), hostProps: {}, children: [] }];
    }
    if (Array.isArray(element)) return element.flatMap(child => walk(child, portals));
    if (element.$$typeof === Symbol.for('react.portal')) {
      const content = walk(element.children, portals);
      portals.set(element.containerInfo, [...portals.get(element.containerInfo) ?? [], ...content]);
      return [];
    }
    const { type, props } = element;
    if (typeof type === 'string') {
      const text = typed.get(props.id) ?? props.value ?? props.defaultValue ?? '';
      return [{ kind: kinds[type], text, hostProps: props, children: walk(props.children, portals) }];
    }
    if (type === React.Fragment) return walk(props.children, portals);
    if (type === React.Suspense) {
      try {
        const inner = new Map();
        const content = walk(props.children, inner);
        for (const [container, nodes] of inner) portals.set(container, [...portals.get(container) ?? [], ...nodes]);
        return content;
      } catch (thrown) {
        if (!isPromise(thrown)) throw thrown;
        return walk(props.fallback, portals);
      }
    }
    // An error boundary. Once one has failed, tests pass its fallback instead.
    if (type.prototype?.isReactComponent) return walk(props.children, portals);
    return walk(type(props), portals);
  }

  const roots = walk(element, portals);
  for (const children of portals.values()) {
    if (children.length > 0) roots.push({ kind: C.NODE_KIND_PORTAL, text: '', hostProps: {}, children });
  }
  (function number(nodes, prefix) {
    nodes.forEach((node, i) => {
      const { id } = node.hostProps;
      if (id !== undefined && !names.has(id)) names.set(id, `${prefix}${i}`);
      number(node.children, `${prefix}${i}.`);
    });
  })(roots, '');

  const finish = ({ kind, text, hostProps, children }) => {
    const { id, a11y, events = {}, style = {}, table = [0, 0], focusable, children: _, ref, value, defaultValue, onChange, ...props } = hostProps;
    return {
      kind,
      flags: focusable ? C.NODE_FLAG_FOCUSABLE : 0,
      text,
      props,
      style,
      table,
      events: ['capture', 'bubble', 'passive', 'prevent_default'].map(phase => events[`${phase}_mask`] ?? 0),
      a11y: a11y ? {
        role: 0, state_flags: 0, label: '', value: '', description: '', ...a11y,
        labelled_by: names.get(a11y.labelled_by) ?? null,
        described_by: names.get(a11y.described_by) ?? null,
        controls: names.get(a11y.controls) ?? null,
        active_descendant: names.get(a11y.active_descendant) ?? null,
      } : null,
      children: children.map(finish),
    };
  };
  return roots.map(finish);
}

// ---- Ways a commit can go. Each runs when React ends the commit.

export const deliveries = {
  /** Every commit arrives. */
  applied(host, sealed) {
    host.send(sealed);
    host.acknowledge();
  },
  /** Every commit arrives, and then the epoch fails. */
  rebuilt(host, sealed) {
    deliveries.applied(host, sealed);
    const before = [host.tree(), host.selections()];
    host.fail();
    host.rebuild();
    assert.deepEqual([host.tree(), host.selections()], before);
  },
  /** No commit arrives, so only rebuilds build the tree. */
  lost(host) {
    host.fail();
    host.rebuild();
  },
};

/** `packages` are those of `loadReact`. */
export function openRecordRenderer(packages) {
  let callbacks = 0;
  let committing = null; // The record whose commit React is in.
  const handlers = new WeakMap(); // The `onChange` of each input.
  const errors = [];

  // React 18 passes a diff before the type. React 19 does not.
  const updateNode = (node, props) => {
    committing.update(node, toFields(props));
    handlers.set(node, props.onChange);
  };
  const place = (parent, node, before) => committing.insertBefore(parent, node, before);
  const hide = hidden => node => committing.setHidden(node, hidden);

  const { React, major, createPortal, ...react } = openReact(packages, version => ({
    createInstance(type, props, container) {
      callbacks++;
      const node = container.record.createNode(kinds[type], toFields(props), props.focusable);
      handlers.set(node, props.onChange);
      return node;
    },
    createTextInstance: (text, container) => container.record.createNode(C.NODE_KIND_TEXT, { text }),
    appendInitialChild: (parent, node) => parent.record.insertBefore(parent, node),
    prepareForCommit(container) {
      callbacks++;
      committing = container.record;
      hosts.get(container).begin?.();
      return null;
    },
    clearContainer: () => committing.clear(),
    appendChild: place,
    appendChildToContainer: place,
    insertBefore: place,
    insertInContainerBefore: place,
    removeChild: (parent, node) => committing.removeChild(parent, node),
    removeChildFromContainer: (container, node) => committing.removeChild(container, node),
    prepareUpdate: () => true,
    commitUpdate: version === 18
      ? (node, _payload, _type, _previous, props) => updateNode(node, props)
      : (node, _type, _previous, props) => updateNode(node, props),
    commitTextUpdate: (node, _previous, text) => committing.update(node, { text }),
    hideInstance: hide(true),
    hideTextInstance: hide(true),
    unhideInstance: hide(false),
    unhideTextInstance: hide(false),
    detachDeletedInstance() {},
    resetAfterCommit(container) {
      committing = null;
      hosts.get(container).commit();
    },
  }));
  const hosts = new Map();

  function createRoot(deliver = deliveries.applied) {
    const record = new TreeRecord();
    const commits = [];
    const trees = []; // The visible tree after each commit.
    const host = { ...connect(record, hosts.size + 1), record, commits, trees, deliver };
    host.commit = () => {
      const sealed = record.seal();
      commits.push(...sealed);
      host.deliver(host, sealed);
      if (!host.sim.requires_resync) trees.push(host.tree({ hidden: false }));
    };
    /** JavaScript hears of an edit, and React's handler runs. */
    host.handle = (node, frame) => {
      const { text } = host.receive(node, frame);
      change(node, text);
    };
    /** React has nothing more to say about the edits it was given. */
    host.finish = node => {
      record.restoreValue(node);
      host.commit();
    };
    return attach(host);
  }

  /** Runs the `onChange` of an input, if it has one. */
  const change = (node, text) => handlers.get(node)?.(text);

  /** Mounts a React root on `host.record`. React's commits reach `host.begin` and `host.commit`. */
  function attach(host) {
    const { root } = host.record;
    hosts.set(root, host);
    return Object.assign(host, react.createRoot(root, kind => error => { errors.push({ kind, error }); }));
  }

  return {
    React, major, createPortal, createRoot, attach, change, errors,
    flushSync: react.flushSync, discreteUpdates: react.discreteUpdates,
    settle: () => react.settle(() => callbacks),
    expected: (element, containers, typed) => expectedTree(React, element, containers, typed),
  };
}
