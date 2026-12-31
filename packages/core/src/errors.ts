/** Lets an error reach the host's log like any other that nothing handles, and goes on. */
export function report(error: unknown): void {
  queueMicrotask(() => { throw error; });
}
