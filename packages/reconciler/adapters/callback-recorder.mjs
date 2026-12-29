// Mounts real React roots on a small in-memory host and records every host
// callback React makes, in order. It holds no renderer logic, so a fixture that
// uses it can later run against the real host config instead.
import { createRequire } from 'node:module';
import { join } from 'node:path';

// React handles children and refs itself, and only React 19 passes refs as props.
const hostProps = props => Object.entries(props)
  .filter(([name, value]) => name !== 'children' && name !== 'ref' && value !== undefined);

function changedProps(previous, next) {
  const names = new Set([...hostProps(previous), ...hostProps(next)].map(([name]) => name));
  return [...names].filter(name => !Object.is(previous[name], next[name]));
}

// The committed host tree as text. Nodes React has hidden are left out.
function markup(node) {
  if (node.hidden) return '';
  if ('text' in node) return node.text;
  const attributes = hostProps(node.props).map(([name, value]) => ` ${name}=${value}`).join('');
  return `<${node.type}${attributes}>${node.children.map(markup).join('')}</${node.type}>`;
}

const contents = parent => parent.children.flatMap(child => [child, ...contents(child)]);

export function openRenderer(directory) {
  const adapter = createRequire(join(import.meta.dirname, directory, 'package.json'));
  const React = adapter('react');
  const Scheduler = adapter('scheduler');
  const constants = adapter('react-reconciler/constants');
  const major = Number(React.version.split('.')[0]);

  const log = [];
  const timers = new Set();
  let failure = null;

  function record(name, details) {
    const node = details.node;
    log.push({ name, id: node && ('text' in node ? node.text : node.props.id), ...details });
  }

  // The host tree. Placing a node that already has a parent moves it, as in the DOM.
  function detach(parent, child) {
    const index = parent.children.indexOf(child);
    if (index === -1) throw new Error('React removed a node from a parent that does not hold it');
    parent.children.splice(index, 1);
    child.parent = null;
  }
  function place(parent, child, before) {
    if (child.parent) detach(child.parent, child);
    const index = before ? parent.children.indexOf(before) : parent.children.length;
    if (index === -1) throw new Error('React placed a node before one that is not a sibling');
    parent.children.splice(index, 0, child);
    child.parent = parent;
  }

  function applyUpdate(details) {
    const { node, nextProps } = details;
    if (failure && failure.id === node.props.id) {
      const { error } = failure;
      failure = null;
      record('commitUpdate', { ...details, error });
      throw error;
    }
    record('commitUpdate', details);
    node.props = nextProps;
  }

  const shared = {
    supportsMutation: true,
    supportsPersistence: false,
    supportsHydration: false,
    isPrimaryRenderer: true,
    noTimeout: -1,
    scheduleTimeout(callback, delay) {
      const timer = setTimeout(() => { timers.delete(timer); callback(); }, delay);
      timers.add(timer);
      return timer;
    },
    cancelTimeout(timer) {
      timers.delete(timer);
      clearTimeout(timer);
    },
    getRootHostContext: () => shared,
    getChildHostContext: context => context,
    getPublicInstance: node => node,
    shouldSetTextContent: () => false,
    finalizeInitialChildren: () => false,

    createInstance(type, props, container) {
      const node = { type, props, children: [], parent: null, hidden: false };
      record('createInstance', { node, container });
      return node;
    },
    createTextInstance(text, container) {
      const node = { text, children: [], parent: null, hidden: false };
      record('createTextInstance', { node, container });
      return node;
    },
    appendInitialChild(parent, node) {
      record('appendInitialChild', { node, parent });
      place(parent, node);
    },

    prepareForCommit(container) {
      record('prepareForCommit', { container });
      return null;
    },
    clearContainer(container) {
      record('clearContainer', { container });
      container.children.length = 0;
    },
    appendChild(parent, node) {
      record('appendChild', { node, parent });
      place(parent, node);
    },
    appendChildToContainer(container, node) {
      record('appendChildToContainer', { node, container });
      place(container, node);
    },
    insertBefore(parent, node, before) {
      record('insertBefore', { node, parent, before });
      place(parent, node, before);
    },
    insertInContainerBefore(container, node, before) {
      record('insertInContainerBefore', { node, container, before });
      place(container, node, before);
    },
    removeChild(parent, node) {
      record('removeChild', { node, parent });
      detach(parent, node);
    },
    removeChildFromContainer(container, node) {
      record('removeChildFromContainer', { node, container });
      detach(container, node);
    },
    commitTextUpdate(node, previousText, nextText) {
      record('commitTextUpdate', { node, previousText, nextText });
      node.text = nextText;
    },
    // Suspense hides a committed tree in place and reveals it later.
    hideInstance(node) {
      record('hideInstance', { node });
      node.hidden = true;
    },
    unhideInstance(node) {
      record('unhideInstance', { node });
      node.hidden = false;
    },
    hideTextInstance(node) {
      record('hideTextInstance', { node });
      node.hidden = true;
    },
    unhideTextInstance(node) {
      record('unhideTextInstance', { node });
      node.hidden = false;
    },
    resetAfterCommit(container) {
      record('resetAfterCommit', {
        container, contents: contents(container), output: container.children.map(markup).join(''),
      });
    },
    detachDeletedInstance(node) {
      record('detachDeletedInstance', { node });
    },
  };

  // React 18 asks for a diff while rendering and hands it back at commit.
  const react18 = {
    getCurrentEventPriority: () => constants.DefaultEventPriority,
    prepareUpdate(node, type, previousProps, nextProps) {
      const changed = changedProps(previousProps, nextProps);
      const payload = changed.length > 0 ? changed : null;
      record('prepareUpdate', { node, type, previousProps, nextProps, payload });
      return payload;
    },
    commitUpdate(node, payload, type, previousProps, nextProps) {
      applyUpdate({ node, payload, type, previousProps, nextProps });
    },
  };

  // React 19 has no diff step, keeps the update priority in the host, and asks
  // whether a commit must wait for resources. Nothing here ever waits.
  let priority = constants.NoEventPriority;
  const react19 = {
    getCurrentUpdatePriority: () => priority,
    setCurrentUpdatePriority(next) { priority = next; },
    resolveUpdatePriority: () => priority || constants.DefaultEventPriority,
    shouldAttemptEagerTransition: () => false,
    trackSchedulerEvent() {},
    resolveEventType: () => null,
    resolveEventTimeStamp: () => -1.1,
    maySuspendCommit: () => false,
    maySuspendCommitOnUpdate: () => false,
    startSuspendingCommit: () => null,
    suspendOnActiveViewTransition() {},
    waitForCommitToBeReady: () => null,
    commitUpdate(node, type, previousProps, nextProps) {
      applyUpdate({ node, type, previousProps, nextProps });
    },
  };

  const reconciler = adapter('react-reconciler')({ ...shared, ...(major === 18 ? react18 : react19) });

  function createRoot(name) {
    const container = { name, children: [] };
    const report = kind => error => record(kind, { container, error });
    const errorHandlers = major === 18
      ? [report('onRecoverableError')]
      : [report('onUncaughtError'), report('onCaughtError'), report('onRecoverableError'), () => {}];
    const root = reconciler.createContainer(
      container, constants.ConcurrentRoot, null, false, null, '', ...errorHandlers);
    return {
      container,
      render: element => { reconciler.updateContainer(element, root, null, null); },
      output: () => container.children.map(markup).join(''),
    };
  }

  // Waits until React has nothing left to do: no queued task, no retry timer,
  // and two passes in a row with no new callback. An idle task runs only after
  // every more urgent task in React's own scheduler.
  async function settle() {
    for (let quiet = 0; quiet < 2;) {
      const seen = log.length;
      await new Promise(resolve => setImmediate(resolve));
      await new Promise(resolve => {
        Scheduler.unstable_scheduleCallback(Scheduler.unstable_IdlePriority, () => { resolve(); });
      });
      const waiting = timers.size > 0;
      while (timers.size > 0) await new Promise(resolve => setTimeout(resolve, 5));
      quiet = waiting || log.length !== seen ? 0 : quiet + 1;
    }
  }

  return {
    React,
    major,
    log,
    createRoot,
    settle,
    // Lets a fixture put its own refs and effects in the same ordered log.
    note: (name, details = {}) => record(name, details),
    failNextUpdate: (id, error) => { failure = { id, error }; },
  };
}
