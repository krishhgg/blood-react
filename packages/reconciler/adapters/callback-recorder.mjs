// Mounts real React roots on a small in-memory host and records every host
// callback React makes, in order. It holds no renderer logic, so a fixture that
// uses it can later run against the real host config instead.
import { loadReact, openReact } from './react-host.mjs';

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
  const log = [];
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

  // React 19 has no diff step.
  const react19 = {
    commitUpdate(node, type, previousProps, nextProps) {
      applyUpdate({ node, type, previousProps, nextProps });
    },
  };

  const { React, major, ...react } = openReact(loadReact(directory), version => ({
    ...shared, ...(version === 18 ? react18 : react19),
  }));

  function createRoot(name) {
    const container = { name, children: [] };
    const report = kind => error => record(kind, { container, error });
    const { render } = react.createRoot(container, report);
    return {
      container,
      render,
      output: () => container.children.map(markup).join(''),
    };
  }

  return {
    React,
    major,
    log,
    createRoot,
    settle: () => react.settle(() => log.length),
    // Lets a fixture put its own refs and effects in the same ordered log.
    note: (name, details = {}) => record(name, details),
    failNextUpdate: (id, error) => { failure = { id, error }; },
  };
}
