// Golden traces of the lane between one JavaScript thread and its host (docs/architecture/wire-v1-spec.md §9.7).
// gen-wire-vectors.mjs writes them to wire/v1/traces/lane_traces.json. A `key` is "root_id/root_incarnation".
import { C } from './wire-v1-codec.mjs';

const nil = { index: 0, gen: 0 };
const id = (index, gen = 1) => ({ index, gen });
const add = (node_id) => [
  { opcode: C.OP_CREATE_NODE, node_id, node_kind: C.NODE_KIND_VIEW, initial_flags: 0 },
  { opcode: C.OP_INSERT_BEFORE, parent: nil, child: node_id, before_sibling: nil },
];
const remove = (node_id) => [{ opcode: C.OP_DELETE_SUBTREE, node_id }];

// Every value that can pass 32 bits is text, as in scheduler_traces.json.
const mount = (key) => ({ action: 'mount', key });
const chunk = (key, commit_seq, ops, expect, { epoch = '1', part = [0, 1] } = {}) =>
  ({ action: 'send_chunk', key, structural_epoch: epoch, commit_seq, chunk: part, ops, expect });
const damaged = (key, commit_seq, expect, epoch = '1') =>
  ({ action: 'send_chunk', key, structural_epoch: epoch, commit_seq, frame_hex: '00'.repeat(C.COMMIT_HEADER_BYTES), expect });
const abort = (key, commit_seq, expect, epoch = '1') => ({ action: 'abort', key, structural_epoch: epoch, commit_seq, expect });
const resync = (key, structural_epoch, expect) => ({ action: 'resync', key, structural_epoch, expect });
const present = (key, commit_seq, expect, { epoch = '1', resize = '1' } = {}) => ({ action: 'present', key, structural_epoch: epoch,
  resize_epoch: resize, commit_seq, ctrl_flags: C.PRESENT_FLAG_NO_CORRECTION_NEEDED, expect });
const measure = (key, commit_seq, node_id, expect) =>
  ({ action: 'measure', key, structural_epoch: '1', resize_epoch: '1', commit_seq, request_id: '1', node_id, expect });
const close = (key, expect) => ({ action: 'close', key, expect });
const read = (key, message, expect = {}) => ({ action: 'read', key, expect: { message, ...expect } });
const fontNotice = (key, notice) => ({ action: 'read', key, expect: { notice } });
const step = (expect) => ({ action: 'step', expect });
const size = (key, width_milli, expect) => ({ action: 'size', key, width_milli, expect });
const font = (dpi_scale_milli, expect) => ({ action: 'font', dpi_scale_milli, expect });
const key_down = (key, expect, epoch = '1') => ({ action: 'dispatch', key, structural_epoch: epoch, target_node: nil, expect });
const close_root = (key, expect) => ({ action: 'close_root', key, close_reason: C.CLOSE_REASON_USER, expect });

const queued = { status: 'queued' };
const applied = { status: 'accepted' };
const authorized = { status: 'authorized' };
const accepted = (commit_seq, released_node_count = 0, released_image_count = 0) =>
  ({ ctrl_kind: C.CTRL_COMMIT_ACCEPTED, structural_epoch: '1', commit_seq, acked_delete_seq: commit_seq, released_node_count, released_image_count });
const rejected = (commit_seq, error_code, structural_epoch = '1') =>
  ({ ctrl_kind: C.CTRL_COMMIT_REJECTED, structural_epoch, commit_seq, error_code, requires_resync: 1 });
const closed = (close_reason) => ({ event_kind: C.EV_CLOSE, event_seq: String(C.U64_MAX_SENTINEL), close_reason });

export const laneTraces = {
  schema_version: 1,
  wire_version: C.WIRE_VERSION,
  traces: [
    {
      id: 'a_chunk_waits_for_a_slot',
      description: 'A chunk without a free transfer slot waits and changes nothing. The host frees a slot as it handles each chunk, so the same call then succeeds.',
      slots: 1,
      events: 1,
      steps: [
        mount('1/1'),
        chunk('1/1', '1', add(id(1)), { ...queued, free_slots: 0 }),
        chunk('1/1', '2', add(id(2)), { status: 'wait', lane: ['chunk 1/1'] }),
        present('1/1', '1', { ...queued, lane: ['chunk 1/1', 'present 1/1'] }),
        step({ ...applied, free_slots: 1 }),
        chunk('1/1', '2', add(id(2)), { ...queued, free_slots: 0, lane: ['present 1/1', 'chunk 1/1'] }),
        step(authorized),
        step({ ...applied, free_slots: 1, lane: [] }),
      ],
    },
    {
      id: 'closing_a_root_ends_its_waits',
      description: 'JavaScript waits for a measure and then for a slot. Each time the host closes the root it waits for, and the wait ends at once. Entries of the closed root do nothing, and the other root goes on.',
      slots: 1,
      events: 1,
      steps: [
        mount('1/1'),
        mount('2/1'),
        mount('3/1'),
        chunk('3/1', '1', add(id(1)), queued),
        measure('1/1', '1', id(1), { ...queued, lane: ['chunk 3/1', 'measure 1/1'] }),
        close_root('1/1', { status: 'closed', measure_status: C.MEASURE_STATUS_CLOSED, lane: ['chunk 3/1'] }),
        read('1/1', closed(C.CLOSE_REASON_USER), { roots: ['2/1', '3/1'] }),
        present('2/1', '1', queued),
        chunk('2/1', '1', add(id(1)), { status: 'wait' }),
        close_root('2/1', { status: 'closed' }),
        chunk('2/1', '1', add(id(1)), { status: 'closed' }),
        read('2/1', closed(C.CLOSE_REASON_USER), { roots: ['2/1', '3/1'] }),
        step(applied),
        step({ status: 'rejected', error_code: C.ERR_ROOT_CLOSED, roots: ['3/1'] }),
        read('3/1', accepted('1')),
      ],
    },
    {
      id: 'acceptances_merge_until_read',
      description: 'JavaScript reads one acceptance for three commits, with the newest sequence and all their release counts. The rejection comes after it.',
      slots: 4,
      events: 1,
      steps: [
        mount('1/1'),
        chunk('1/1', '1', [...add(id(1)), ...add(id(2)), { ...add(id(3))[0], node_kind: C.NODE_KIND_IMAGE }], queued),
        chunk('1/1', '2', remove(id(1)), queued),
        chunk('1/1', '3', [...remove(id(2)), ...remove(id(3))], queued),
        chunk('1/1', '4', [...add(id(4)), add(id(4))[0]], queued),
        step(applied),
        step(applied),
        step(applied),
        step({ status: 'rejected', error_code: C.ERR_NODE_ALREADY_EXISTS }),
        read('1/1', accepted('3', 3, 1)),
        read('1/1', { ...rejected('4', C.ERR_NODE_ALREADY_EXISTS), failed_op_index: 2 }),
        read('1/1', null),
      ],
    },
    {
      id: 'the_first_waiting_presentation_keeps_its_place',
      description: 'Of three presentation requests the first stays where it is and the third replaces the second. The third goes last, because it needs the commit sent just before it.',
      slots: 3,
      events: 1,
      steps: [
        mount('1/1'),
        chunk('1/1', '1', add(id(1)), queued),
        present('1/1', '1', queued),
        chunk('1/1', '2', add(id(2)), queued),
        present('1/1', '2', { ...queued, lane: ['chunk 1/1', 'present 1/1', 'chunk 1/1', 'present 1/1'] }),
        chunk('1/1', '3', add(id(3)), queued),
        present('1/1', '3', { ...queued, lane: ['chunk 1/1', 'present 1/1', 'chunk 1/1', 'chunk 1/1', 'present 1/1'] }),
        step(applied),
        step({ ...authorized, presented: { '1/1': ['1/1/1'] } }),
        step(applied),
        step(applied),
        step({ ...authorized, presented: { '1/1': ['1/1/1', '1/1/3'] } }),
      ],
    },
    {
      id: 'an_unfinished_commit_fails_at_the_next_entry',
      description: 'The rest of a commit in parts never comes. The next entry is for another root. The host rejects the unfinished commit first, and the other root is not affected. The next commit or presentation of the same root also ends one.',
      slots: 2,
      events: 1,
      steps: [
        mount('1/1'),
        mount('2/1'),
        chunk('1/1', '1', add(id(1)), queued, { part: [0, 2] }),
        chunk('2/1', '1', add(id(1)), queued),
        step({ status: 'staged', free_slots: 1 }),
        step({ ...applied, free_slots: 2 }),
        read('1/1', rejected('1', C.ERR_TRUNCATED)),
        read('2/1', accepted('1')),
        chunk('2/1', '2', add(id(2)), queued, { part: [0, 2] }),
        chunk('2/1', '3', add(id(2)), queued),
        step({ status: 'staged' }),
        step({ status: 'rejected', error_code: C.ERR_RESYNC_REQUIRED }),
        read('2/1', rejected('2', C.ERR_TRUNCATED)),
        mount('3/1'),
        chunk('3/1', '1', add(id(1)), queued, { part: [0, 2] }),
        present('3/1', '1', queued),
        step({ status: 'staged' }),
        step({ status: 'rejected', error_code: C.ERR_RESYNC_REQUIRED }),
        read('3/1', rejected('1', C.ERR_TRUNCATED)),
      ],
    },
    {
      id: 'an_unfinished_rebuild_closes_its_root_before_a_measure',
      description: 'The rest of a rebuild never comes, and the next entry is a measure of another root. The failed rebuild closes its root before the host lays anything out, so the room for its event is free while the measure still runs.',
      slots: 1,
      events: 1,
      steps: [
        mount('1/1'),
        mount('2/1'),
        chunk('2/1', '1', add(id(1)), queued),
        step(applied),
        read('2/1', accepted('1')),
        key_down('1/1', { status: 'delivered', free_events: 0 }),
        damaged('1/1', '1', queued),
        step({ status: 'rejected', error_code: C.ERR_BAD_MAGIC }),
        read('1/1', rejected('1', C.ERR_BAD_MAGIC)),
        resync('1/1', '1', queued),
        step({ status: 'resynced' }),
        chunk('1/1', '1', add(id(1)), queued, { epoch: '2', part: [0, 2] }),
        step({ status: 'staged', free_events: 0 }),
        measure('2/1', '1', id(1), queued),
        step({ status: 'pending', lane: ['measure 2/1'], free_events: 1 }),
        size('1/1', 2000000, { status: 'ignored' }),
        key_down('2/1', { status: 'delivered', free_events: 0 }),
        step({ measure_status: C.MEASURE_STATUS_OK, lane: [] }),
        read('1/1', rejected('1', C.ERR_TRUNCATED, '2')),
        read('1/1', closed(C.CLOSE_REASON_SYSTEM_SHUTDOWN), { roots: ['2/1'] }),
      ],
    },
    {
      id: 'a_closed_root_takes_nothing',
      description: 'JavaScript has closed a root. A late call for it does not take the place of an entry that is still in the lane, and a late read does not take the font notice, which the other root needs.',
      slots: 2,
      events: 1,
      steps: [
        mount('1/1'),
        mount('2/1'),
        chunk('1/1', '1', add(id(1)), queued),
        present('1/1', '1', queued),
        present('1/1', '1', queued),
        abort('1/1', '2', queued),
        close('1/1', { ...queued, lane: ['chunk 1/1', 'present 1/1', 'present 1/1', 'abort 1/1', 'close 1/1'] }),
        font(3000, { status: 'font_changed' }),
        present('1/1', '1', { status: 'closed' }),
        abort('1/1', '2', { status: 'closed', lane: ['chunk 1/1', 'present 1/1', 'present 1/1', 'abort 1/1', 'close 1/1'] }),
        read('1/1', null),
        fontNotice('2/1', { ctrl_kind: C.CTRL_FONT_EPOCH, font_epoch: '2', dpi_scale_milli: 3000 }),
        read('2/1', { event_kind: C.EV_RESIZE, new_resize_epoch: '2' }),
        read('2/1', null),
      ],
    },
    {
      id: 'a_commit_that_does_not_fit_is_rejected',
      description: 'The buffer cannot grow for the second part, so the host rejects the commit. The rebuild sends one part, which needs no buffer.',
      slots: 2,
      events: 1,
      buffer_bytes: 80,
      steps: [
        mount('1/1'),
        chunk('1/1', '1', add(id(1)), queued, { part: [0, 2] }),
        chunk('1/1', '1', add(id(1)), queued, { part: [1, 2] }),
        step({ status: 'staged' }),
        step({ status: 'rejected', error_code: C.ERR_TRUNCATED, free_slots: 2 }),
        read('1/1', rejected('1', C.ERR_TRUNCATED)),
        resync('1/1', '1', queued),
        chunk('1/1', '1', [...add(id(1)), ...add(id(2))], queued, { epoch: '2' }),
        present('1/1', '1', queued, { epoch: '2' }),
        step({ status: 'resynced' }),
        step(applied),
        step({ ...authorized, presented: { '1/1': ['2/1/1'] } }),
      ],
    },
    {
      id: 'a_new_abort_replaces_one_from_an_ended_epoch',
      description: 'JavaScript aborts the third commit before it reads that the second failed. In the next epoch it aborts again, while the first abort still waits. That one has nothing left to do, so it makes room. The abort of another root stays.',
      slots: 4,
      events: 1,
      steps: [
        mount('1/1'),
        mount('2/1'),
        chunk('1/1', '1', add(id(1)), queued),
        { ...damaged('1/1', '2', queued), frame_hex: '000000' },
        abort('1/1', '3', queued),
        abort('2/1', '1', queued),
        step(applied),
        step({ status: 'rejected', error_code: C.ERR_TRUNCATED }),
        read('1/1', accepted('1')),
        read('1/1', rejected('2', C.ERR_TRUNCATED)),
        resync('1/1', '1', { ...queued, lane: ['abort 1/1', 'abort 2/1', 'resync 1/1'] }),
        abort('1/1', '1', { ...queued, lane: ['abort 2/1', 'resync 1/1', 'abort 1/1'] }, '2'),
        step({ status: 'rejected', error_code: C.ERR_TRUNCATED }),
        read('2/1', rejected('1', C.ERR_TRUNCATED)),
        step({ status: 'resynced' }),
        step({ status: 'rejected', error_code: C.ERR_TRUNCATED }),
        read('1/1', rejected('1', C.ERR_TRUNCATED, '2')),
        read('1/1', closed(C.CLOSE_REASON_SYSTEM_SHUTDOWN), { roots: ['2/1'] }),
      ],
    },
    {
      id: 'a_full_event_pool_refuses_the_whole_event',
      description: 'The second event finds no room and is refused before Blood sees it. A commit and a size still go through. Once JavaScript has read the first event, the next one gets the next free sequence.',
      slots: 1,
      events: 1,
      steps: [
        mount('1/1'),
        key_down('1/1', { status: 'delivered', free_events: 0 }),
        key_down('1/1', { status: 'rejected', error_code: C.ERR_LIMIT_EXCEEDED, last_tree_event_seq: '1' }),
        chunk('1/1', '1', add(id(1)), queued),
        step(applied),
        size('1/1', 2000000, { status: 'resized' }),
        read('1/1', accepted('1')),
        read('1/1', { event_kind: C.EV_KEY, event_seq: '1' }, { free_events: 1 }),
        key_down('1/1', { status: 'delivered', free_events: 0, last_tree_event_seq: '3' }),
        read('1/1', { event_kind: C.EV_RESIZE, event_seq: '2', width_milli: 2000000 }),
        read('1/1', { event_kind: C.EV_KEY, event_seq: '3' }, { free_events: 1 }),
      ],
    },
    {
      id: 'closing_a_root_gives_back_its_events',
      description: 'The host closes a root whose event was never read. JavaScript reads what happened to its commit and then the close, and the room for the event is free at once.',
      slots: 1,
      events: 1,
      steps: [
        mount('1/1'),
        mount('2/1'),
        chunk('1/1', '1', add(id(1)), queued),
        step(applied),
        key_down('1/1', { status: 'delivered', free_events: 0 }),
        close_root('1/1', { status: 'closed', free_events: 1 }),
        key_down('2/1', { status: 'delivered', free_events: 0 }),
        read('1/1', accepted('1')),
        read('1/1', closed(C.CLOSE_REASON_USER), { roots: ['2/1'] }),
      ],
    },
    {
      id: 'a_root_is_mounted_again_before_its_last_mount_closes',
      description: 'JavaScript closes a root and mounts it again while the lane still has work for the old mount. The host finishes that work first and sends nothing back for it. An event that JavaScript had not read gives back its room at once.',
      slots: 2,
      events: 1,
      steps: [
        mount('1/1'),
        chunk('1/1', '1', add(id(1)), queued),
        key_down('1/1', { status: 'delivered', free_events: 0 }),
        close('1/1', { ...queued, lane: ['chunk 1/1', 'close 1/1'], free_events: 1 }),
        { ...mount('1/2'), expect: { roots: ['1/1', '1/2'] } },
        chunk('1/2', '1', add(id(1)), queued),
        present('1/2', '1', queued),
        read('1/1', null),
        step(applied),
        step({ status: 'closed', roots: ['1/2'] }),
        step(applied),
        step({ ...authorized, presented: { '1/2': ['1/1/1'] } }),
        read('1/2', accepted('1')),
        read('1/2', null),
      ],
    },
    {
      id: 'a_browser_handles_each_call_at_once',
      description: 'Without a second thread, every call has run when it returns. One slot is enough for a commit in two parts, and a measure has its answer.',
      slots: 1,
      events: 1,
      direct: true,
      steps: [
        mount('1/1'),
        chunk('1/1', '1', add(id(1)), { ...queued, free_slots: 1, lane: [] }, { part: [0, 2] }),
        chunk('1/1', '1', add(id(1)), { ...queued, free_slots: 1, lane: [] }, { part: [1, 2] }),
        measure('1/1', '1', id(1), { measure_status: C.MEASURE_STATUS_OK }),
        present('1/1', '1', { ...queued, presented: { '1/1': ['1/1/1'] } }),
        read('1/1', accepted('1')),
        close('1/1', { ...queued, roots: [] }),
      ],
    },
  ],
};
