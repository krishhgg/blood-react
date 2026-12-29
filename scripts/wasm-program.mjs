// Runs `pkg/tree_check` as a WebAssembly module, the way a browser would: it gets no imports, and
// JavaScript copies bytes in and out of its memory.
import assert from 'node:assert/strict';
import fs from 'node:fs';

// The record at `__blood_last_trap_ptr` starts with one of these codes. It is 0 when the stack overflows.
export const TRAPS = { 0: 'no code', 1: 'overflow', 4: 'out of bounds', 7: 'out of memory', 9: 'assertion failed' };

// Some lines are longer, and then the buffer grows.
const FIRST_ROOM = 1 << 12;
const modules = new Map();

function compile(file) {
  if (!modules.has(file)) {
    const module = new WebAssembly.Module(fs.readFileSync(file));
    assert.deepEqual(WebAssembly.Module.imports(module), [], 'the module needs something from its host');
    modules.set(file, module);
  }
  return modules.get(file);
}

/** One instance. A trap leaves it half way through a change, so afterwards it refuses every call. */
export class WasmProgram {
  constructor(file) {
    this.exports = new WebAssembly.Instance(compile(file), {}).exports;
    this.trap = null;
    this.call('__wasm_call_ctors');
  }

  refuseAfterTrap() {
    if (this.trap) throw new Error(`the module can't be used after a trap: ${this.trap}`);
  }

  call(name, ...args) {
    this.refuseAfterTrap();
    try {
      return this.exports[name](...args);
    } catch (error) {
      this.trap = error.message || 'no message'; // Set first, in case reading the code fails as well.
      const { memory, __blood_last_trap_ptr: at } = this.exports;
      const code = new DataView(memory.buffer).getUint32(at() >>> 0, true);
      this.trap = `${error.message} (${TRAPS[code] ?? `code ${code}`})`;
      throw new Error(this.trap, { cause: error });
    }
  }

  /** Any call can grow the memory, which detaches all older views. So a view is for one use. */
  view({ at, size }) {
    this.refuseAfterTrap();
    return new Uint8Array(this.exports.memory.buffer, at, size);
  }

  /** Addresses above 2 GiB arrive as negative numbers. */
  take(size) {
    const at = this.call('blood_alloc', size, 16) >>> 0;
    if (at === 0) throw new Error(`the module has no room for ${size} bytes`);
    return { at, size };
  }

  give({ at, size }) {
    this.call('blood_free', at, size);
  }

  /** Runs the commands and yields the line of each. */
  * lines(input) {
    const given = this.take(input.length);
    this.view(given).set(input);
    const program = this.call('check_open', given.at, given.size);
    this.give(given);
    let room = this.take(FIRST_ROOM);
    for (;;) {
      const length = this.call('check_next', program, room.at, room.size) >>> 0;
      if (length === 0) break;
      if (length <= room.size) {
        yield Buffer.from(this.view({ at: room.at, size: length })).toString('utf8');
        continue;
      }
      this.give(room);
      room = this.take(2 * length);
    }
    this.give(room);
    assert.equal(this.call('check_close', program), 1);
  }
}
