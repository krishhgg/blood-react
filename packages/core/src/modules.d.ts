// The packages of React that come without types, as far as this one uses them.

declare module 'react-reconciler' {
  export interface Reconciler {
    createContainer(
      container: unknown, tag: number, hydrationCallbacks: null, isStrictMode: boolean, strictByDefault: null, identifierPrefix: string,
      onUncaughtError: ErrorHandler, onCaughtError: ErrorHandler, onRecoverableError: ErrorHandler, onDefaultTransitionIndicator: () => void,
    ): object;
    updateContainer(element: unknown, root: object, parent: null, callback: null): void;
    flushSyncFromReconciler(work: () => void): void;
    discreteUpdates(work: () => void): void;
  }
  export type ErrorHandler = (error: unknown, info: { componentStack?: string }) => void;
  export default function createReconciler(config: object): Reconciler;
}

declare module 'react-reconciler/constants.js' {
  export const ConcurrentRoot: number;
  export const DefaultEventPriority: number;
  export const NoEventPriority: number;
}

declare const console: { error(...values: unknown[]): void; warn(...values: unknown[]): void };
declare function queueMicrotask(work: () => void): void;
declare function setTimeout(work: () => void, delay_ms?: number): number;
declare function clearTimeout(timer: number): void;
