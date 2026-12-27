/// Shared Blood React Phase 0 spike host config and test scenarios for both
/// React 18.3.1 (`react-reconciler@0.29.2`) and React 19.3.1 (`react-reconciler@0.34.0`).
import React from "react";
import Reconciler from "react-reconciler";
import { ConcurrentRoot, DefaultEventPriority } from "react-reconciler/constants";

const isReact19 = typeof React.version === "string" && React.version.startsWith("19.");

// Binary mutation wire opcodes (must match pkg/js/src/protocol.blood).
const OP_CREATE_NODE = 1;
const OP_UPDATE_NODE = 2;
const OP_APPEND_CHILD = 3;
const OP_REMOVE_NODE = 4;
const OP_EVENT_ACK = 5;

// Node kinds.
const KIND_BOX = 1;
const KIND_TEXT = 2;
const KIND_INPUT = 3;

// Event bits for prevent_default_mask.
const EVENT_BIT_KEY_DOWN = 1;
const EVENT_BIT_TEXT_INPUT = 2;

// UI -> JS message kinds (must match pkg/js/src/protocol.blood).
const MSG_ROOT_CLOSED = 1;
const MSG_ROOT_RESIZED = 2;
const MSG_MOUNT_MEASURE_SCENARIO = 100;
const MSG_MOUNT_DUAL_ROOTS = 101;
const MSG_MOUNT_INPUT_SCENARIO = 102;
const MSG_INPUT_EVENT = 103;
const MSG_OPTIMISTIC_EDIT = 104;
const MSG_MOUNT_DEEP_TREE = 105;
const MSG_MOUNT_FIRST_FRAME = 106;
const MSG_MOUNT_CANCEL_MEASURE = 107;
const MSG_UNMOUNT_ROOT = 108;

function encodeUtf8(str) {
  const s = String(str ?? "");
  const out = [];
  for (let i = 0; i < s.length; i++) {
    let cp = s.charCodeAt(i);
    if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < s.length) {
      const lo = s.charCodeAt(i + 1);
      if (lo >= 0xdc00 && lo <= 0xdfff) {
        cp = 0x10000 + ((cp - 0xd800) << 10) + (lo - 0xdc00);
        i++;
      }
    }
    if (cp < 0x80) {
      out.push(cp);
    } else if (cp < 0x800) {
      out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    } else if (cp < 0x10000) {
      out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    } else {
      out.push(
        0xf0 | (cp >> 18),
        0x80 | ((cp >> 12) & 0x3f),
        0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f)
      );
    }
  }
  return out;
}

function decodeUtf8(u8) {
  let out = "";
  let i = 0;
  while (i < u8.length) {
    const b0 = u8[i++];
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
    } else if ((b0 & 0xe0) === 0xc0 && i < u8.length) {
      const b1 = u8[i++];
      out += String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f));
    } else if ((b0 & 0xf0) === 0xe0 && i + 1 < u8.length) {
      const b1 = u8[i++];
      const b2 = u8[i++];
      out += String.fromCharCode(((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f));
    } else if ((b0 & 0xf8) === 0xf0 && i + 2 < u8.length) {
      const b1 = u8[i++];
      const b2 = u8[i++];
      const b3 = u8[i++];
      const cp = ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
      const off = cp - 0x10000;
      out += String.fromCharCode(0xd800 + (off >> 10), 0xdc00 + (off & 0x3ff));
    }
  }
  return out;
}

class CommitWriter {
  constructor(ab) {
    this.ab = ab;
    this.u8 = new Uint8Array(ab);
    this.dv = new DataView(ab);
    this.pos = 0;
  }
  u8v(v) {
    this.u8[this.pos++] = v & 0xff;
  }
  u16(v) {
    this.dv.setUint16(this.pos, v, true);
    this.pos += 2;
  }
  u32(v) {
    this.dv.setUint32(this.pos, v >>> 0, true);
    this.pos += 4;
  }
  u64(v) {
    const lo = v >>> 0;
    const hi = Math.floor(v / 4294967296) >>> 0;
    this.dv.setUint32(this.pos, lo, true);
    this.dv.setUint32(this.pos + 4, hi, true);
    this.pos += 8;
  }
  f32(v) {
    this.dv.setFloat32(this.pos, Number(v) || 0, true);
    this.pos += 4;
  }
  bytes(arr) {
    for (let i = 0; i < arr.length; i++) {
      this.u8[this.pos++] = arr[i];
    }
  }
  opCreate(node) {
    const tb = encodeUtf8(node.text);
    this.u8v(OP_CREATE_NODE);
    this.u32(node.id);
    this.u8v(node.kind);
    this.u32(node.preventDefaultMask);
    this.f32(node.width);
    this.f32(node.height);
    this.u16(tb.length);
    this.bytes(tb);
  }
  opUpdate(node) {
    const tb = encodeUtf8(node.text);
    this.u8v(OP_UPDATE_NODE);
    this.u32(node.id);
    this.u32(node.preventDefaultMask);
    this.u64(node.ackEditRev);
    this.f32(node.width);
    this.f32(node.height);
    this.u16(tb.length);
    this.bytes(tb);
  }
  opAppend(parentId, childId) {
    this.u8v(OP_APPEND_CHILD);
    this.u32(parentId);
    this.u32(childId);
  }
  opRemove(nodeId) {
    this.u8v(OP_REMOVE_NODE);
    this.u32(nodeId);
  }
  opEventAck(nodeId, eventBit, prevented, eventSeq) {
    this.u8v(OP_EVENT_ACK);
    this.u32(nodeId);
    this.u32(eventBit);
    this.u8v(prevented ? 1 : 0);
    this.u64(eventSeq);
  }
}

function kindOfType(type) {
  if (type === "input") return KIND_INPUT;
  if (type === "text") return KIND_TEXT;
  return KIND_BOX;
}

let nextNodeId = 1;
const roots = new Map();
const inputDispatchers = new Map();
const resizeHandlers = new Map();
let currentUpdatePriority = DefaultEventPriority;

function flushRootCommit(root) {
  if (!root.alive || root.pendingOps.length === 0) {
    root.pendingOps.length = 0;
    return;
  }
  const ab = globalThis.__breact_acquire_buffer(1000);
  if (!ab) {
    throw new Error("commit buffer pool exhausted");
  }
  const w = new CommitWriter(ab);
  for (let i = 0; i < root.pendingOps.length; i++) {
    const op = root.pendingOps[i];
    if (op.op === OP_CREATE_NODE) w.opCreate(op.node);
    else if (op.op === OP_UPDATE_NODE) w.opUpdate(op.node);
    else if (op.op === OP_APPEND_CHILD) w.opAppend(op.parentId, op.childId);
    else if (op.op === OP_REMOVE_NODE) w.opRemove(op.nodeId);
    else if (op.op === OP_EVENT_ACK) w.opEventAck(op.nodeId, op.eventBit, op.prevented, op.eventSeq);
  }
  root.pendingOps.length = 0;

  const commitSeq = ++root.latestCommit;
  const epochAtCommit = root.epoch;
  globalThis.__breact_commit_apply(root.id, epochAtCommit, commitSeq, ab, w.pos);

  // Per-root Present authorization microtask: strictly scoped by (root.id, root.epoch, root.latestCommit).
  queueMicrotask(() => {
    if (root.alive && !root.measureAborted && root.epoch === epochAtCommit && commitSeq === root.latestCommit) {
      globalThis.__breact_authorize_present(root.id, epochAtCommit, commitSeq);
    }
  });
}

function makeInstance(type, props, root) {
  const id = props.nodeId ? Number(props.nodeId) : nextNodeId++;
  const node = {
    id,
    root,
    type,
    kind: kindOfType(type),
    text: props.text != null ? String(props.text) : "",
    width: props.width != null ? Number(props.width) : 0,
    height: props.height != null ? Number(props.height) : 0,
    preventDefaultMask: props.preventDefaultMask ? Number(props.preventDefaultMask) : 0,
    ackEditRev: props.ackEditRev ? Number(props.ackEditRev) : 0,
    children: [],
  };
  root.pendingOps.push({ op: OP_CREATE_NODE, node: { ...node } });
  return node;
}

function applyPropsUpdate(instance, nextProps) {
  instance.text = nextProps.text != null ? String(nextProps.text) : "";
  instance.width = nextProps.width != null ? Number(nextProps.width) : 0;
  instance.height = nextProps.height != null ? Number(nextProps.height) : 0;
  instance.preventDefaultMask = nextProps.preventDefaultMask ? Number(nextProps.preventDefaultMask) : 0;
  instance.ackEditRev = nextProps.ackEditRev ? Number(nextProps.ackEditRev) : 0;
  instance.root.pendingOps.push({ op: OP_UPDATE_NODE, node: { ...instance } });
}

const HostTransitionContext = React.createContext(null);

const hostConfig = {
  supportsMutation: true,
  supportsPersistence: false,
  supportsHydration: false,
  supportsMicrotasks: true,
  supportsResources: false,
  supportsSingletons: false,
  isPrimaryRenderer: true,
  noTimeout: -1,
  scheduleMicrotask: queueMicrotask,
  scheduleTimeout: setTimeout,
  cancelTimeout: clearTimeout,
  getRootHostContext: () => ({}),
  getChildHostContext: (parentCtx) => parentCtx,
  getPublicInstance: (instance) => instance,
  prepareForCommit: () => null,
  resetAfterCommit: (container) => {
    flushRootCommit(container);
  },
  createInstance: (type, props, rootContainer) => makeInstance(type, props, rootContainer),
  createTextInstance: (text, rootContainer) =>
    makeInstance("text", { text }, rootContainer),
  appendInitialChild: (parent, child) => {
    parent.children.push(child);
    parent.root.pendingOps.push({ op: OP_APPEND_CHILD, parentId: parent.id, childId: child.id });
  },
  appendChild: (parent, child) => {
    parent.children.push(child);
    parent.root.pendingOps.push({ op: OP_APPEND_CHILD, parentId: parent.id, childId: child.id });
  },
  appendChildToContainer: (container, child) => {
    container.children.push(child);
    container.pendingOps.push({ op: OP_APPEND_CHILD, parentId: 0, childId: child.id });
  },
  insertBefore: (parent, child, beforeChild) => {
    const idx = parent.children.indexOf(beforeChild);
    if (idx >= 0) parent.children.splice(idx, 0, child);
    else parent.children.push(child);
    parent.root.pendingOps.push({ op: OP_APPEND_CHILD, parentId: parent.id, childId: child.id });
  },
  insertInContainerBefore: (container, child, beforeChild) => {
    const idx = container.children.indexOf(beforeChild);
    if (idx >= 0) container.children.splice(idx, 0, child);
    else container.children.push(child);
    container.pendingOps.push({ op: OP_APPEND_CHILD, parentId: 0, childId: child.id });
  },
  removeChild: (parent, child) => {
    const idx = parent.children.indexOf(child);
    if (idx >= 0) parent.children.splice(idx, 1);
    parent.root.pendingOps.push({ op: OP_REMOVE_NODE, nodeId: child.id });
  },
  removeChildFromContainer: (container, child) => {
    const idx = container.children.indexOf(child);
    if (idx >= 0) container.children.splice(idx, 1);
    container.pendingOps.push({ op: OP_REMOVE_NODE, nodeId: child.id });
  },
  finalizeInitialChildren: () => false,
  shouldSetTextContent: () => false,
  clearContainer: (container) => {
    for (const c of container.children) {
      container.pendingOps.push({ op: OP_REMOVE_NODE, nodeId: c.id });
    }
    container.children.length = 0;
  },
  commitTextUpdate: (textInstance, _oldText, newText) => {
    textInstance.text = String(newText);
    textInstance.root.pendingOps.push({ op: OP_UPDATE_NODE, node: { ...textInstance } });
  },
  detachDeletedInstance: () => {},
  preparePortalMount: () => {},
  beforeActiveInstanceBlur: () => {},
  afterActiveInstanceBlur: () => {},
  getInstanceFromNode: () => null,
  getInstanceFromScope: () => null,
  prepareScopeUpdate: () => {},
  // React 18.3 (`0.29.2`) methods:
  prepareUpdate: isReact19 ? undefined : () => true,
  getCurrentEventPriority: () => DefaultEventPriority,
  // React 19.3 (`0.34.0`) methods:
  resolveUpdatePriority: () => currentUpdatePriority || DefaultEventPriority,
  getCurrentUpdatePriority: () => currentUpdatePriority,
  setCurrentUpdatePriority: (p) => {
    currentUpdatePriority = p;
  },
  maySuspendCommit: () => false,
  maySuspendCommitOnUpdate: () => false,
  maySuspendCommitInSyncRender: () => false,
  preloadInstance: () => true,
  startSuspendingCommit: () => {},
  suspendInstance: () => {},
  waitForCommitToBeReady: () => null,
  NotPendingTransition: null,
  HostTransitionContext,
  resetFormInstance: () => {},
  requestPostPaintCallback: (cb) => cb(performance.now()),
  shouldAttemptEagerTransition: () => false,
  trackSchedulerEvent: () => {},
  resolveEventType: () => null,
  resolveEventTimeStamp: () => -1.1,
  rendererPackageName: "blood-react-spike",
  rendererVersion: "0.1.0",
  commitUpdate: isReact19
    ? (instance, _type, _prevProps, nextProps) => applyPropsUpdate(instance, nextProps)
    : (instance, _payload, _type, _oldProps, nextProps) => applyPropsUpdate(instance, nextProps),
};

const renderer = Reconciler(hostConfig);

function createRoot(rootId, epoch) {
  const container = {
    id: rootId,
    epoch,
    latestCommit: 0,
    alive: true,
    measureAborted: false,
    children: [],
    pendingOps: [],
    fiberRoot: null,
  };
  if (isReact19) {
    container.fiberRoot = renderer.createContainer(
      container,
      ConcurrentRoot,
      null,
      false,
      null,
      "",
      (err) => console.error("uncaught:", err && err.message ? err.message : String(err)),
      (err) => console.error("caught:", err && err.message ? err.message : String(err)),
      (err) => console.error("recoverable:", err && err.message ? err.message : String(err)),
      null
    );
  } else {
    container.fiberRoot = renderer.createContainer(
      container,
      ConcurrentRoot,
      null,
      false,
      null,
      "",
      (err) => console.error("recoverable:", err && err.message ? err.message : String(err)),
      null
    );
  }
  roots.set(rootId, container);
  return container;
}

function renderSync(root, element) {
  if (isReact19) {
    renderer.updateContainerSync(element, root.fiberRoot, null, null);
    renderer.flushSyncWork();
  } else {
    renderer.flushSync(() => {
      renderer.updateContainer(element, root.fiberRoot, null, null);
    });
  }
}

/* ---------- Scenario Components ---------- */

// Scenario (a): synchronous useLayoutEffect calling measure() -> corrective commit N+1 -> zero flicker of N.
function MeasureCorrectiveApp({ root }) {
  const boxRef = React.useRef(null);
  const [phase, setPhase] = React.useState("initial");
  const [finalWidth, setFinalWidth] = React.useState(0);
  const [measureEpoch, setMeasureEpoch] = React.useState(root.epoch);

  React.useLayoutEffect(() => {
    const onResize = (nextEpoch) => {
      if (!root.alive) return;
      // Keep root.measureAborted true until a measurement on the live epoch succeeds.
      setPhase("initial");
      setMeasureEpoch(nextEpoch);
    };
    resizeHandlers.set(root.id, onResize);
    return () => {
      if (resizeHandlers.get(root.id) === onResize) {
        resizeHandlers.delete(root.id);
      }
    };
  }, [root]);

  React.useLayoutEffect(() => {
    if (root.alive && phase === "initial" && boxRef.current) {
      let microRanDuringMeasure = false;
      queueMicrotask(() => {
        microRanDuringMeasure = true;
      });
      const epochAtMeasure = root.epoch;
      globalThis.__breact_emit_trace("measure-enter", root.id, epochAtMeasure, root.latestCommit);
      const rect = globalThis.__breact_measure_sync(
        root.id,
        epochAtMeasure,
        root.latestCommit,
        boxRef.current.id
      );
      globalThis.__breact_emit_trace(
        microRanDuringMeasure ? "measure-reentrant-bug" : "measure-no-reentry",
        root.id,
        epochAtMeasure,
        root.latestCommit
      );
      if (rect.ok && root.alive && root.epoch === epochAtMeasure) {
        root.measureAborted = false;
        setFinalWidth(Math.round(rect.width + 40));
        setPhase("corrected");
      } else if (rect.closed || rect.cancelled) {
        root.measureAborted = true;
        globalThis.__breact_emit_trace("measure-closed", root.id, epochAtMeasure, root.latestCommit);
      }
    }
  }, [phase, measureEpoch, root]);

  return React.createElement("box", {
    ref: boxRef,
    nodeId: 10,
    width: phase === "corrected" ? finalWidth : 100,
    height: 32,
    text: phase === "corrected" ? `corrected:${finalWidth}` : "initial-unmeasured",
  });
}

// Scenario (b): Two independent roots committing in the same tick.
function SimpleWindowApp({ label, nodeId, width }) {
  return React.createElement("box", { nodeId, width, height: 48, text: label });
}

// Scenario (d): prevent_default_mask input + optimistic edit_rev input (per-root dispatcher).
function InputScenarioApp({ root }) {
  const [guarded, setGuarded] = React.useState({ text: "", rev: 0 });
  const [opt, setOpt] = React.useState({ text: "", rev: 0 });

  React.useLayoutEffect(() => {
    const dispatch = (kind, epoch, seq, payload) => {
      if (!root.alive || root.epoch !== epoch) return;
      const text = decodeUtf8(payload);
      if (kind === MSG_INPUT_EVENT) {
        const prevented = text === "x";
        root.pendingOps.push({
          op: OP_EVENT_ACK,
          nodeId: 101,
          eventBit: EVENT_BIT_TEXT_INPUT,
          prevented,
          eventSeq: seq,
        });
        if (prevented) {
          flushRootCommit(root);
        } else {
          // Fresh state object ensures React commits and flushes OP_EVENT_ACK + ackEditRev
          // even when repeated allowed inputs have identical text.
          setGuarded({ text: "allowed:" + text, rev: seq });
        }
      } else if (kind === MSG_OPTIMISTIC_EDIT) {
        // Fresh state object ensures React commits ackEditRev even for identical text.
        setOpt({ text, rev: seq });
      }
    };
    inputDispatchers.set(root.id, dispatch);
    return () => {
      if (inputDispatchers.get(root.id) === dispatch) {
        inputDispatchers.delete(root.id);
      }
    };
  }, [root]);

  return React.createElement(
    "box",
    { nodeId: 100, width: 320, height: 120, text: "input-root" },
    React.createElement("input", {
      nodeId: 101,
      width: 280,
      height: 36,
      preventDefaultMask: EVENT_BIT_KEY_DOWN | EVENT_BIT_TEXT_INPUT,
      ackEditRev: guarded.rev,
      text: guarded.text,
    }),
    React.createElement("input", {
      nodeId: 102,
      width: 280,
      height: 36,
      preventDefaultMask: 0,
      ackEditRev: opt.rev,
      text: opt.text,
    })
  );
}

// Scenario (e): Deep nested component tree proving 2 MB JS stack.
function DeepNode({ depth }) {
  const [tag] = React.useState(() => "d" + depth);
  if (depth <= 0) {
    return React.createElement("text", { nodeId: 500, width: 120, height: 20, text: "leaf:" + tag });
  }
  return React.createElement(DeepNode, { depth: depth - 1 });
}

// Scenario (f): First-frame benchmark component.
function FirstFrameApp() {
  return React.createElement(
    "box",
    { nodeId: 1, width: 320, height: 200, text: "Blood React" },
    React.createElement("text", {
      nodeId: 2,
      width: 280,
      height: 28,
      text: `React ${React.version} on QuickJS-ng ${globalThis.__breact_version()}`,
    })
  );
}

/* ---------- Host Message Dispatcher ---------- */

globalThis.__breact_set_message_handler((kind, rootId, epoch, seq, payload) => {
  if (kind === MSG_ROOT_CLOSED) {
    const r = roots.get(rootId);
    if (r && r.epoch <= epoch) {
      r.alive = false;
      resizeHandlers.delete(rootId);
    }
    return;
  }

  if (kind === MSG_ROOT_RESIZED) {
    const r = roots.get(rootId);
    const nextEpoch = Number(seq);
    if (r && r.alive && nextEpoch > r.epoch) {
      r.epoch = nextEpoch;
      if (r.measureAborted) {
        // Keep presentation suppressed across consecutive resizes until Measure succeeds on r.epoch.
        const onResize = resizeHandlers.get(rootId);
        if (typeof onResize === "function") {
          onResize(nextEpoch);
        }
      } else if (r.latestCommit > 0) {
        const commitAtResize = r.latestCommit;
        queueMicrotask(() => {
          if (r.alive && !r.measureAborted && r.epoch === nextEpoch && r.latestCommit === commitAtResize) {
            globalThis.__breact_authorize_present(r.id, nextEpoch, commitAtResize);
          }
        });
      }
    }
    return;
  }

  if (kind === MSG_UNMOUNT_ROOT) {
    const r = roots.get(rootId);
    if (r && r.alive && r.epoch === epoch) {
      renderSync(r, null);
    }
    return;
  }

  if (kind === MSG_MOUNT_MEASURE_SCENARIO || kind === MSG_MOUNT_CANCEL_MEASURE) {
    const r = createRoot(rootId, epoch);
    renderSync(r, React.createElement(MeasureCorrectiveApp, { root: r }));
    return;
  }

  if (kind === MSG_MOUNT_DUAL_ROOTS) {
    const rootA = createRoot(rootId, epoch);
    const rootB = createRoot(Number(seq), epoch);
    // Commit BOTH independent roots in the same JS tick (before microtasks drain).
    renderSync(
      rootA,
      React.createElement(SimpleWindowApp, { label: "window-A", nodeId: 201, width: 300 })
    );
    renderSync(
      rootB,
      React.createElement(SimpleWindowApp, { label: "window-B", nodeId: 202, width: 420 })
    );
    return;
  }

  if (kind === MSG_MOUNT_INPUT_SCENARIO) {
    const r = createRoot(rootId, epoch);
    renderSync(r, React.createElement(InputScenarioApp, { root: r }));
    return;
  }

  if (kind === MSG_INPUT_EVENT || kind === MSG_OPTIMISTIC_EDIT) {
    const fn = inputDispatchers.get(rootId);
    if (typeof fn === "function") {
      fn(kind, epoch, seq, payload);
    }
    return;
  }

  if (kind === MSG_MOUNT_DEEP_TREE) {
    const r = createRoot(rootId, epoch);
    const depth = seq > 0 ? Number(seq) : 120;
    renderSync(r, React.createElement(DeepNode, { depth }));
    return;
  }

  if (kind === MSG_MOUNT_FIRST_FRAME) {
    const r = createRoot(rootId, epoch);
    renderSync(r, React.createElement(FirstFrameApp, null));
    return;
  }
});

globalThis.__breactReactInfo = `react=${React.version};mode=${isReact19 ? "19" : "18"}`;
