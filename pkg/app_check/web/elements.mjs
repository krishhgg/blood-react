// Stands in for `@blood-react/core` in a browser: the same elements as HTML, with real CSS. React comes from the
// same lockfile, so this needs no other renderer.
import createReconciler from 'react-reconciler';
import { DefaultEventPriority, NoEventPriority } from 'react-reconciler/constants.js';

export const [View, Text, Button, TextInput, TextArea, ScrollView] = ['view', 'text', 'button', 'input', 'area', 'scroll'];
export { clsx } from '../../../packages/core/src/clsx.ts';

const events = { onClick: 'click', onKeyDown: 'keydown', onFocus: 'focusin', onBlur: 'focusout', onChange: 'input' };

const isField = element => element.localName === 'input' || element.localName === 'textarea';

/** React's own renderer keeps the last value that it knows, so that `onChange` only runs for another one. */
function setValue(field, value) {
  if (field.value !== value) field.value = value;
  field.known = value;
}

function update(element, props) {
  element.props = props;
  element.className = `${element.own} ${props.className ?? ''}`;
  if (props['aria-label']) element.setAttribute('aria-label', props['aria-label']);
  if (props.id) element.id = props.id;
  if (isField(element)) {
    element.placeholder = props.placeholder ?? '';
    if (props.value !== undefined) setValue(element, props.value);
  }
  if ('disabled' in element) element.disabled = props.disabled === true;
}

function create(type, props, isInText) {
  const element = document.createElement(isInText ? 'span' : { button: 'button', input: 'input', area: 'textarea' }[type] ?? 'div');
  element.own = type === 'scroll' ? 'overflow-y-auto' : '';
  if (props.defaultValue !== undefined) {
    element.defaultValue = props.defaultValue;
    element.known = props.defaultValue;
  }
  update(element, props);
  return element;
}

/** As React's own renderer does: all handlers run before React renders, and then text that the app did not take goes back. */
function dispatch(handler, native) {
  const { target } = native;
  if (handler === 'onChange') {
    if (target.value === target.known) return;
    target.known = target.value;
  }
  const { key, code, shiftKey, ctrlKey, altKey, metaKey, repeat, isComposing, clientX, clientY } = native;
  let isStopped = false;
  const event = {
    type: handler.slice(2).toLowerCase(), target, key, code, shiftKey, ctrlKey, altKey, metaKey, repeat, isComposing, clientX, clientY,
    preventDefault() { native.preventDefault(); }, stopPropagation() { isStopped = true; },
  };
  reconciler.flushSyncFromReconciler(() => {
    for (let at = target; at?.props && !isStopped; at = at.parentElement) at.props[handler]?.(event);
  });
  if (handler === 'onChange' && target.props.value !== undefined) setValue(target, target.props.value);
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
  const container = document.getElementById('root');
  for (const [handler, name] of Object.entries(events)) container.addEventListener(name, event => { dispatch(handler, event); });
  const root = reconciler.createContainer(container, 1, null, false, null, '', fail, fail, fail, nothing);
  reconciler.updateContainerSync(app, root, null, null);
  reconciler.flushSyncWork();
  return { setDark: nothing };
}
