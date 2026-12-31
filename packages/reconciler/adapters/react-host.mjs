// Loads one pinned React with a host config. The caller supplies the callbacks
// that touch its tree. Everything React needs from a host besides that is here.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';

/** The packages of one version. */
export function loadReact(directory) {
  const adapter = createRequire(join(import.meta.dirname, directory, 'package.json'));
  return {
    React: adapter('react'),
    Scheduler: adapter('scheduler'),
    constants: adapter('react-reconciler/constants'),
    createReconciler: adapter('react-reconciler'),
  };
}

export function openReact({ React, Scheduler, constants, createReconciler }, callbacks) {
  const major = Number(React.version.split('.')[0]);
  const timers = new Set();
  const hostContext = {};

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
    getRootHostContext: () => hostContext,
    getChildHostContext: context => context,
    getPublicInstance: node => node,
    shouldSetTextContent: () => false,
    finalizeInitialChildren: () => false,
    preparePortalMount() {},
  };

  const react18 = {
    getCurrentEventPriority: () => constants.DefaultEventPriority,
  };

  // React 19 keeps the update priority in the host, and asks whether a commit
  // must wait for resources. Nothing here ever waits.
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
  };

  const reconciler = createReconciler({
    ...shared, ...(major === 18 ? react18 : react19), ...callbacks(major),
  });

  function createRoot(container, report) {
    const errorHandlers = major === 18
      ? [report('onRecoverableError')]
      : [report('onUncaughtError'), report('onCaughtError'), report('onRecoverableError'), () => {}];
    const root = reconciler.createContainer(
      container, constants.ConcurrentRoot, null, false, null, '', ...errorHandlers);
    return {
      render: element => { reconciler.updateContainer(element, root, null, null); },
      // Commits before returning, without the delay React puts between Suspense commits.
      renderSync(element) {
        if (major === 18) {
          reconciler.flushSync(() => reconciler.updateContainer(element, root, null, null));
        } else {
          reconciler.updateContainerSync(element, root, null, null);
          reconciler.flushSyncWork();
        }
        reconciler.flushPassiveEffects();
      },
    };
  }

  // Waits until React has nothing left to do: no queued task, no retry timer,
  // and two passes in a row in which `progress` did not change. An idle task runs
  // only after every more urgent task in React's own scheduler.
  async function settle(progress) {
    for (let quiet = 0; quiet < 2;) {
      const seen = progress();
      await new Promise(resolve => (globalThis.setImmediate ?? setTimeout)(resolve)); // QuickJS has no setImmediate.
      await new Promise(resolve => {
        Scheduler.unstable_scheduleCallback(Scheduler.unstable_IdlePriority, () => { resolve(); });
      });
      const waiting = timers.size > 0;
      while (timers.size > 0) await new Promise(resolve => setTimeout(resolve, 5));
      quiet = waiting || progress() !== seen ? 0 : quiet + 1;
    }
  }

  const flushSync = major === 18 ? reconciler.flushSync : reconciler.flushSyncFromReconciler;

  return {
    React, major, createPortal: reconciler.createPortal, createRoot, settle,
    // React says nothing when it ignores a flushSync. React 18 can only be asked in development.
    flushSync(work) {
      assert.equal(reconciler.isAlreadyRendering(), false, 'React ignores flushSync while it renders or commits');
      return flushSync(work);
    },
    // Updates made inside get the priority of a click. React does them soon, but not at once.
    discreteUpdates: work => reconciler.discreteUpdates(work),
  };
}
