// Where the time of a commit goes. A measuring script calls `take` after each one.
let spent = {};

/** `work`, but its time counts for `name`. */
export function timed(name, work) {
  return (...args) => {
    const began = performance.now();
    try {
      return work(...args);
    } finally {
      spent[name] = (spent[name] ?? 0) + performance.now() - began;
    }
  };
}

/** The milliseconds of each name since the last call. */
export function take() {
  const taken = spent;
  spent = {};
  return taken;
}
