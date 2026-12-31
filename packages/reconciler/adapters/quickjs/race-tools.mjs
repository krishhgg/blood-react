// What the random runs share.

export const must = (holds, what) => { if (!holds) throw new Error(what); };

/** Random numbers that only depend on the seed. */
export function seeded(state) {
  /** A whole number below `limit`. */
  function random(limit) {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ state >>> 15, state | 1);
    mixed ^= mixed + Math.imul(mixed ^ mixed >>> 7, mixed | 61);
    return ((mixed ^ mixed >>> 14) >>> 0) % limit;
  }
  return { random, oneIn: chance => random(chance) === 0, pick: list => list[random(list.length)] };
}

const noMemory = new Error('no memory for a chunk');

/** Loses or damages a commit now and then, but not while `isCalm`. The host never hears of the first kind but by the abort. */
export function unreliable(transport, { isCalm, oneIn, random, errors, onSend = () => {} }) {
  let fails = null;
  return {
    __proto__: transport,
    bindCommit(binding) {
      fails = isCalm() ? null : [() => null, () => { throw noMemory; }, () => new Uint8Array(random(60))][oneIn(12) ? 1 + random(2) : 0];
      transport.bindCommit(binding);
    },
    sendChunk(frame) {
      onSend();
      try {
        transport.sendChunk(fails && oneIn(2) ? fails(frame) ?? frame : frame);
      } catch (error) {
        if (error !== noMemory) errors.push({ error }); // The bridge takes every error for a lost commit.
        throw error;
      }
    },
  };
}
