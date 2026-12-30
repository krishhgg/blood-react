// Stands in for `@blood-react/core` in a browser: the same elements as HTML, with real CSS. React comes from the
// same lockfile, so this needs no other renderer.
import createReconciler from 'react-reconciler';
import { DefaultEventPriority, NoEventPriority } from 'react-reconciler/constants.js';

export const [View, Text, Button, TextInput, ScrollView] = ['view', 'text', 'button', 'input', 'scroll'];
export { clsx } from '../../../packages/core/src/clsx.ts';

const events = { onClick: 'click', onKeyDown: 'keydown', onFocus: 'focusin', onBlur: 'focusout', onChange: 'input' };

function update(element, props) {
  element.props = props;
  element.className = `${element.own} ${props.className ?? ''}`;
  if (props['aria-label']) element.setAttribute('aria-label', props['aria-label']);
  if (element.localName === 'input') {
    element.placeholder = props.placeholder ?? '';
    if (props.value !== undefined && element.value !== props.value) element.value = props.value;
  }
  if ('disabled' in element) element.disabled = props.disabled === true;
}

function create(type, props, isInText) {
  const element = document.createElement(isInText ? 'span' : { button: 'button', input: 'input' }[type] ?? 'div');
  element.own = type === 'scroll' ? 'overflow-y-auto' : '';
  for (const [handler, name] of Object.entries(events)) {
    element.addEventListener(name, event => {
      reconciler.flushSyncFromReconciler(() => element.props[handler]?.(event));
      // As React's own renderer does after an edit that the app did not take.
      if (name === 'input' && element.props.value !== undefined && element.value !== element.props.value) element.value = element.props.value;
    });
  }
  update(element, props);
  return element;
}

const place = (parent, child, before = null) => { parent.insertBefore(child, before); };
const remove = (parent, child) => { child.remove(); };
let priority = NoEventPriority;
const nothing = () => {};

const reconciler = createReconciler({
  supportsMutation: true, supportsMicrotasks: true, scheduleMicrotask: queueMicrotask, isPrimaryRenderer: true, noTimeout: -1,
  scheduleTimeout: setTimeout, cancelTimeout: clearTimeout,
  getCurrentUpdatePriority: () => priority, setCurrentUpdatePriority(next) { priority = next; }, resolveUpdatePriority: () => priority || DefaultEventPriority,
  shouldAttemptEagerTransition: () => false, trackSchedulerEvent: nothing, resolveEventType: () => null, resolveEventTimeStamp: () => -1.1,
  maySuspendCommit: () => false, maySuspendCommitOnUpdate: () => false, maySuspendCommitInSyncRender: () => false, startSuspendingCommit: () => null,
  suspendInstance: nothing, suspendOnActiveViewTransition: nothing, waitForCommitToBeReady: () => null, getSuspendedCommitReason: () => null, requestPostPaintCallback: nothing,
  getRootHostContext: () => false, getChildHostContext: (context, type) => context || type === 'text',
  shouldSetTextContent: () => false, createInstance: (type, props, _root, context) => create(type, props, context), createTextInstance: text => document.createTextNode(text),
  appendInitialChild: place, finalizeInitialChildren: () => false, prepareForCommit: () => null, resetAfterCommit: nothing, clearContainer: nothing,
  getPublicInstance: instance => instance, detachDeletedInstance: nothing, preparePortalMount: nothing,
  appendChild: place, appendChildToContainer: place, insertBefore: place, insertInContainerBefore: place, removeChild: remove, removeChildFromContainer: remove,
  commitUpdate: (instance, _type, _old, props) => { update(instance, props); }, commitTextUpdate: (instance, _old, text) => { instance.data = text; },
});

const fail = error => { document.title = `failed: ${error.stack}`; };

export function render(app) {
  const root = reconciler.createContainer(document.getElementById('root'), 1, null, false, null, '', fail, fail, fail, nothing);
  reconciler.updateContainerSync(app, root, null, null);
  reconciler.flushSyncWork();
  return { setDark: nothing };
}
