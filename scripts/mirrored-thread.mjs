// The reference model of sizes and fonts, which also writes down each step for `pkg/tree_check/src/thread.blood`.
import { C, ThreadSim, encodeControlFrame, encodeEventFrame } from './wire-v1-codec.mjs';
import { count } from './tree-check.mjs';
import { MirroredRoot, describeRoot, describeSize, hex, measureReply, writeSize } from './mirrored-root.mjs';

const [NEW_THREAD, RESIZE, FONT, READ, AFTER_ENTRY] = [16, 17, 18, 19, 20];

// A caller of the model can leave the time out.
export const messageFrame = (message) =>
  (message.event_kind ? encodeEventFrame({ key: '', code: '', timestamp_us: 0n, ...message }) : encodeControlFrame({ ctrl_flags: 0, ...message }));

export const writeTimedSize = (w, size) => {
  writeSize(w, size);
  w.u64(size.timestamp_us ?? 0n);
};
export const writeFont = (w, { dpi_scale_milli, timestamp_us }) => {
  w.u32(dpi_scale_milli);
  w.u64(timestamp_us ?? 0n);
};

export const sizeWord = ({ status, error_code }) => (error_code === C.ERR_COUNTER_EXHAUSTED ? 'exhausted' : status);
export const fontWord = ({ status }) => ({ font_changed: 'changed', held: 'held', rejected: 'exhausted' })[status];

/** The part of the thread. A closed root counts no more, and JavaScript hears of it in another way. */
export function describeThread({ font_epoch, waiting_font, unread_font, roots }) {
  const sizes = [...roots.values()].filter(({ sim }) => sim.alive).map(({ sim, last_event_seq, unread_resize, held_size, font_ready }) =>
    `${sim.root_id}/${sim.root_incarnation}:${last_event_seq}:${unread_resize ? hex(messageFrame(unread_resize)) : ''}:` +
    `${held_size ? `${describeSize(held_size)}@${held_size.timestamp_us ?? 0n}` : ''}:${font_ready}`);
  const unread = unread_font ? `${unread_font.font_epoch}:${unread_font.dpi_scale_milli}` : '';
  return `font=${font_epoch}/${waiting_font ? `${waiting_font.dpi_scale_milli}@${waiting_font.timestamp_us ?? 0n}` : ''}/${unread} sizes=${sizes.join(',')}`;
}

/** Its roots are `MirroredRoot`s, which write down their own transitions. */
export class MirroredThread extends ThreadSim {
  constructor(font_epoch) {
    super(font_epoch);
    MirroredRoot.recorder.add('thread', (w) => { w.u8(NEW_THREAD); w.u64(this.font_epoch); }, 'thread');
  }

  mirror(name, code, run, write, outcome) {
    const { recorder } = MirroredRoot;
    const open = new Map([...this.roots.values()].flatMap(({ sim }) =>
      Array.from(sim.active_measures, ([id, measure]) => [id, { ...measure, root_id: sim.root_id, root_incarnation: sim.root_incarnation }])));
    const res = recorder.within(run);
    const closed = (result) => (result?.cancelled_requests ?? []).map((id) =>
      measureReply({ ...open.get(BigInt(id)), request_id: BigInt(id) }, { measure_status: C.MEASURE_STATUS_CLOSED }));
    const [word, frames] = outcome(res, closed);
    const roots = [...this.roots.values()].filter(({ sim }) => sim.alive).map(({ sim }) => describeRoot(sim));
    recorder.add(name, (w) => { w.u8(code); write(w); }, `${word} frames=${frames.map(hex).join(',')} ${describeThread(this)} ${roots.join(' ')}`);
    count(recorder.seen, `${name.split(' ')[0]}: ${word}`);
    return res;
  }

  mount(sim, key) {
    super.mount(sim, key);
    MirroredRoot.recorder.open(sim);
  }

  resize(key, size) {
    return this.mirror(`size ${key}`, RESIZE, () => super.resize(key, size), (w) => { w.u32(key); writeTimedSize(w, size); },
      (res, closed) => [sizeWord(res), closed(res)]);
  }

  changeFont(font) {
    return this.mirror('font', FONT, () => super.changeFont(font), (w) => writeFont(w, font), (res) => [fontWord(res), []]);
  }

  read(key) {
    return this.mirror(`read ${key}`, READ, () => super.read(key), (w) => w.u32(key),
      ({ message }) => ['read', message ? [messageFrame(message)] : []]);
  }

  afterEntry(key) {
    return this.mirror(`after ${key}`, AFTER_ENTRY, () => super.afterEntry(key), (w) => w.u32(key),
      (res, closed) => ['admitted', closed(res)]);
  }
}
