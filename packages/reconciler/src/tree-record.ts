import * as wire from '../../../wire/v1/constants.js';
import type { CommitOp } from './commit-frames.js';
import {
  a11yOps, checkEdit, checkNode, fieldOps, hasRelations, inputOps, maxBytes, moveSelection, newInput, noFields,
  resolveA11y, type InputEdit, type InputState, type NodeFields, type ResolvedA11y,
} from './node-fields.js';
import { NodeSlots } from './node-slots.js';
import { checkU64, type NodeId } from './wire-fields.js';

/** What the last sealed commit said about a node. It holds for one structural epoch. */
interface Sealed {
  readonly structural_epoch: bigint;
  readonly id: NodeId;
  /** Position among its siblings, or -1 before it is first placed. */
  index: number;
  children: readonly HostNode[];
  fields: NodeFields;
  /** What an input holds once every commit has applied, unless the user types again. */
  input_text: string;
  /** The last commit that brings the host a text and a selection for the current revision, or 0. */
  input_seq: bigint;
  hidden: boolean;
  a11y: ResolvedA11y | null;
}

/** One host instance, text or container. Its fields belong to the record, so read them only for debugging. */
export class HostNode {
  parent: HostNode | null = null;
  first: HostNode | null = null;
  last: HostNode | null = null;
  previous: HostNode | null = null;
  next: HostNode | null = null;
  hidden = false;
  removed = false;
  sealed: Sealed | null = null;
  readonly input: InputState | null;

  constructor(
    readonly record: TreeRecord,
    readonly role: 'root' | 'portal' | 'node',
    readonly kind: number,
    readonly focusable: boolean,
    public fields: NodeFields,
  ) {
    this.input = newInput(kind, fields);
  }
}

export interface SealedCommit {
  readonly structural_epoch: bigint;
  readonly commit_seq: bigint;
  readonly ops: readonly CommitOp[];
}

export interface EventAcknowledgment {
  readonly structural_epoch: bigint;
  /** The event's target. A portal container gets a new ID when it is emptied and filled again. */
  readonly node_id: NodeId;
  readonly event_seq: bigint;
  readonly event_bit: number;
  readonly prevented: boolean;
}

function* childrenOf(parent: HostNode): Iterable<HostNode> {
  for (let child = parent.first; child; child = child.next) yield child;
}

function unlink(child: HostNode): void {
  const { parent, previous, next } = child;
  if (previous) previous.next = next;
  else if (parent) parent.first = next;
  if (next) next.previous = previous;
  else if (parent) parent.last = previous;
  child.parent = child.previous = child.next = null;
}

function link(parent: HostNode, child: HostNode, before: HostNode | null): void {
  const previous = before ? before.previous : parent.last;
  child.parent = parent;
  child.previous = previous;
  child.next = before;
  if (previous) previous.next = child;
  else parent.first = child;
  if (before) before.previous = child;
  else parent.last = child;
}

/**
 * Operations apply in order, so a long list can be cut between any two of them. The
 * selection sent with an input's text stays with it, because the user can type in between.
 */
function splitOps(ops: readonly CommitOp[]): CommitOp[][] {
  let commit: CommitOp[] = [];
  let bytes = 0;
  const commits = [commit];
  for (let i = 0; i < ops.length; i++) {
    const op = ops[i]!;
    const next = ops[i + 1];
    const size = maxBytes(op);
    const selection = next?.kind === 'SetEditState' ? maxBytes(next) : 0;
    if (commit.length + (selection ? 2 : 1) > wire.MAX_OPS_PER_COMMIT ||
        (commit.length > 0 && bytes + size + selection > wire.MAX_COMMIT_PAYLOAD_BYTES)) {
      commits.push(commit = []);
      bytes = 0;
    }
    commit.push(op);
    bytes += size;
  }
  return commits;
}

/**
 * The bridge's own copy of one root's host tree. React's callbacks change it,
 * and `seal` compares it with what the last commit sent. A callback that throws
 * changes nothing. During a commit, call the record of the root React is committing,
 * not the one a portal's container came from.
 */
export class TreeRecord {
  readonly root: HostNode;
  private commit_seq = 0n;
  /** The newest commit of this epoch that JavaScript knows was accepted. */
  private accepted_seq = 0n;
  private readonly slots = new NodeSlots();
  /** The nodes that have an ID, by its index. */
  private readonly nodes: (HostNode | undefined)[] = [];
  // Portal containers with content, in the order they first got some.
  private readonly portals = new Set<HostNode>();
  // Changes since the last seal. Only nodes that commit already knew appear here.
  private readonly restructured = new Set<HostNode>();
  private readonly updated = new Set<HostNode>();
  private removed: HostNode[] = [];
  private acknowledgments: { node: HostNode; ack: EventAcknowledgment }[] = [];
  // Relations can change when some other node does, so each seal checks these nodes again.
  private readonly related = new Set<HostNode>();
  private names: Map<string, NodeId> | null = null;

  constructor(private structural_epoch = 1n) {
    checkU64('structural_epoch', structural_epoch);
    this.root = new HostNode(this, 'root', wire.NODE_KIND_FRAGMENT_ROOT, false, noFields);
    this.sealRoot();
  }

  /** React may drop the new node without a word, so the record keeps no reference to it. */
  createNode(kind: number, fields: NodeFields, focusable = false): HostNode {
    checkNode(kind, focusable, fields);
    return new HostNode(this, 'node', kind, focusable, fields);
  }

  /** A container for `createPortal`. It is in the tree, after the root's own children, while it has content. */
  createPortalContainer(fields: NodeFields = noFields): HostNode {
    checkNode(wire.NODE_KIND_PORTAL, false, fields);
    return new HostNode(this, 'portal', wire.NODE_KIND_PORTAL, false, fields);
  }

  /** Inserts a new node, or moves one already under this parent. A null `before` means the end. */
  insertBefore(parent: HostNode, child: HostNode, before: HostNode | null = null): void {
    // A commit covers one root, so content cannot go to a container of another.
    if (parent.record !== this || child.record !== this) throw new Error('The node belongs to another root');
    if (child.role !== 'node' || child.removed || (child.parent && child.parent !== parent)) {
      throw new Error('Only a new node or a child of the same parent can be placed');
    }
    if (before && (before.parent !== parent || before === child)) throw new Error('The next sibling is not under this parent');
    for (let ancestor: HostNode | null = parent; ancestor; ancestor = ancestor.parent) {
      if (ancestor === child) throw new Error('A node cannot contain itself');
    }
    if (child.parent) unlink(child);
    link(parent, child, before);
    if (parent.role === 'portal' && !this.portals.has(parent)) {
      this.portals.add(parent);
      this.restructured.add(this.root);
    }
    if (this.sealedOf(parent)) this.restructured.add(parent);
  }

  removeChild(parent: HostNode, child: HostNode): void {
    // React also removes a child whose placement threw. Throwing again here would
    // make React skip the rest of the removal.
    if (child.parent !== parent) return;
    if (parent.record !== this) throw new Error('The node belongs to another root');
    unlink(child);
    child.removed = true;
    if (this.sealedOf(parent)) this.restructured.add(parent);
    if (this.sealedOf(child)) this.removed.push(child);
  }

  /** Removes the root's own children. React does this before it first fills an empty root. */
  clear(): void {
    while (this.root.first) this.removeChild(this.root, this.root.first);
  }

  update(node: HostNode, fields: NodeFields): void {
    this.checkOwn(node);
    checkNode(node.kind, node.focusable, fields);
    const { value } = fields;
    // The same value again says nothing about an edit that React may not have handled yet.
    if (value !== undefined && value !== node.fields.value) this.setInputText(node, value);
    node.fields = fields;
    if (this.sealedOf(node)) this.updated.add(node);
  }

  setHidden(node: HostNode, hidden: boolean): void {
    this.checkOwn(node);
    node.hidden = hidden;
    if (this.sealedOf(node)) this.updated.add(node);
  }

  /**
   * Records an edit the host has already made, or a selection it moved. Call this for each
   * such input event as soon as it is read, before React handles it and before the next message
   * is read. Returns whether React should hear of it: only of a text that it does not know, and
   * not if the event is out of date or its node was removed.
   */
  recordEdit(node: HostNode, edit: InputEdit): boolean {
    this.checkOwn(node);
    checkEdit(edit);
    // First, because the ID in a late event can be that of another kind of node by now.
    if (edit.structural_epoch !== this.structural_epoch) return false;
    const input = this.inputOf(node);
    const sealed = this.attachedSeal(node);
    if (!sealed) return false;
    const edit_rev = this.editRevision(input);
    if (edit.edit_rev < edit_rev) return false;
    // A new selection can have a new revision too.
    const isNewer = edit.edit_rev > edit_rev;
    const isChanged = isNewer && edit.text !== input.text;
    if (isNewer) {
      input.text = sealed.input_text = edit.text;
      sealed.input_seq = 0n; // The host leaves out what a commit says of an older revision.
    }
    // At the same revision, a commit on its way will still replace this selection with its own. Once it
    // is accepted, the host has dropped the selections from before it (Wire V1 §9.7).
    if (sealed.input_seq <= this.accepted_seq) {
      input.selection = moveSelection([edit.sel_start_utf16, edit.sel_end_utf16], edit.text, input.text);
    }
    input.structural_epoch = edit.structural_epoch;
    input.edit_rev = edit.edit_rev;
    return isChanged;
  }

  /**
   * Puts the value React gave a controlled input back over what the user typed. Call this
   * once React has handled an edit and committed. If it accepted the edit, nothing changes.
   * Returns whether the host has to be told.
   */
  restoreValue(node: HostNode): boolean {
    const input = this.inputOf(node);
    const sealed = this.attachedSeal(node);
    if (!sealed) return false;
    if (node.fields.value !== undefined) this.setInputText(node, node.fields.value);
    return input.text !== sealed.input_text;
  }

  /** Puts another text into an input, as if the app had just given it. A value of React's own stays what `restoreValue` returns to. */
  setText(node: HostNode, text: string): void {
    this.inputOf(node);
    checkNode(node.kind, node.focusable, { value: text });
    this.setInputText(node, text);
  }

  /** Queues the answer to an event for the next commit. It is dropped if the target or epoch is gone. */
  acknowledgeEvent(node: HostNode, ack: EventAcknowledgment): void {
    this.checkOwn(node);
    this.acknowledgments.push({ node, ack });
  }

  /** Call for each acceptance, in the order in which messages are read. Slots that were deleted can then be used again. */
  acknowledgeCommit(structural_epoch: bigint, commit_seq: bigint, acked_delete_seq: bigint): void {
    if (structural_epoch !== this.structural_epoch) return;
    this.accepted_seq = commit_seq;
    this.slots.acknowledge(acked_delete_seq);
  }

  /** Null until a commit that contains the node is sealed, and again once its delete is. */
  nodeId(node: HostNode): NodeId | null {
    return node === this.root ? null : this.sealedOf(node)?.id ?? null;
  }

  /** The node that an event of the host is about, or null if React has removed it or the epoch has ended. */
  findNode(structural_epoch: bigint, { index, gen }: NodeId): HostNode | null {
    const node = structural_epoch === this.structural_epoch ? this.nodes[index] : undefined;
    return node && node.sealed?.id.gen === gen && this.attachedSeal(node) ? node : null;
  }

  /**
   * Describes the changes since the last seal, as one commit unless they are over the
   * Wire V1 limits. Send every commit, in order, even one with no operations, and ask
   * to present only the last.
   */
  seal(): SealedCommit[] {
    const { structural_epoch } = this;
    const commits = splitOps(this.takeChanges()).map(ops => ({ structural_epoch, commit_seq: ++this.commit_seq, ops }));
    this.slots.holdUntil(this.commit_seq);
    for (const { commit_seq, ops } of commits) {
      for (const op of ops) if (op.kind === 'SetEditState') this.nodes[op.node_id.index]!.sealed!.input_seq = commit_seq;
    }
    return commits;
  }

  /** Like `seal`, but describes the whole tree for a new, empty structural epoch. */
  rebuild(structural_epoch: bigint): SealedCommit[] {
    checkU64('structural_epoch', structural_epoch);
    if (structural_epoch <= this.structural_epoch) throw new RangeError('structural_epoch must increase');
    this.structural_epoch = structural_epoch;
    this.commit_seq = this.accepted_seq = 0n;
    this.slots.reset();
    this.nodes.length = 0;
    this.restructured.clear();
    this.updated.clear();
    this.removed = [];
    this.acknowledgments = [];
    this.related.clear();
    this.names = null;
    this.sealRoot();
    this.restructured.add(this.root);
    return this.seal();
  }

  private sealRoot(): void {
    this.root.sealed = {
      structural_epoch: this.structural_epoch,
      id: { index: wire.NULL_NODE_INDEX, gen: wire.NULL_NODE_GEN },
      index: 0, children: [], fields: noFields, input_text: '', input_seq: 0n, hidden: false, a11y: null,
    };
  }

  /** Nothing said in an earlier epoch still holds, and the IDs of another root mean other nodes here. */
  private sealedOf(node: HostNode): Sealed | null {
    return node.record === this && node.sealed?.structural_epoch === this.structural_epoch ? node.sealed : null;
  }

  /** The root is only a container. Wire V1 has no ID for it, so nothing can be said about it. */
  private checkOwn(node: HostNode): void {
    if (node.record !== this || node.role === 'root') throw new Error('Not a node of this root');
  }

  private inputOf(node: HostNode): InputState {
    this.checkOwn(node);
    if (!node.input) throw new TypeError('Only Input and TextArea nodes can be edited');
    return node.input;
  }

  /**
   * Null once React has removed the node or an ancestor. What was sealed for them stays until
   * the delete is, which can be long after: nothing is sealed while an epoch has failed.
   */
  private attachedSeal(node: HostNode): Sealed | null {
    let top = node;
    while (top.parent) top = top.parent;
    return top === this.root || this.portals.has(top) ? this.sealedOf(node) : null;
  }

  /** The last edit JavaScript heard of in this epoch. A rebuilt input starts again at zero. */
  private editRevision({ structural_epoch, edit_rev }: InputState): bigint {
    return structural_epoch === this.structural_epoch ? edit_rev : 0n;
  }

  private setInputText(node: HostNode, text: string): void {
    const input = node.input!;
    input.selection = moveSelection(input.selection, input.text, text);
    input.text = text;
    if (this.sealedOf(node)) this.updated.add(node);
  }

  private takeChanges(): CommitOp[] {
    // Waiting until now lets a commit replace a portal's content without moving the portal.
    for (const portal of this.portals) {
      if (portal.first) continue;
      this.portals.delete(portal);
      this.removed.push(portal);
      this.restructured.add(this.root);
    }

    // Deletes are sent last, but forgetting these nodes first keeps them out of everything below.
    const deletes: CommitOp[] = [];
    for (const node of this.removed) {
      const sealed = this.sealedOf(node);
      if (!sealed) continue; // Never sent, or an ancestor's delete covers it.
      deletes.push({ kind: 'DeleteSubtree', node_id: sealed.id });
      this.forget(node);
    }
    this.removed = [];

    // Blood drops the events of a deleted node itself. An answer that a split puts in an
    // earlier commit than the delete would still count.
    const acks: CommitOp[] = [];
    for (const { node, ack: { structural_epoch, ...ack } } of this.acknowledgments) {
      const id = this.sealedOf(node)?.id;
      if (structural_epoch === this.structural_epoch && id?.index === ack.node_id.index && id.gen === ack.node_id.gen) {
        acks.push({ kind: 'EventAck', ...ack });
      }
    }
    this.acknowledgments = [];

    // First pass: every new node gets its ID.
    const creates: CommitOp[] = [];
    const parents = [...this.restructured].filter(node => this.sealedOf(node));
    const updated = [...this.updated].filter(node => this.sealedOf(node));
    this.restructured.clear();
    this.updated.clear();
    const placements: { parent: HostNode; children: HostNode[] }[] = [];
    for (const parent of parents) {
      const children = [...childrenOf(parent), ...(parent === this.root ? this.portals : [])];
      placements.push({ parent, children });
      for (const child of children) {
        if (this.sealedOf(child)) continue;
        creates.push(this.create(child));
        updated.push(child);
        if (child.first) parents.push(child); // The loop goes on to visit it.
      }
    }

    // Second pass: every ID is known, so nodes can refer to each other.
    const changes: CommitOp[] = [];
    for (const { parent, children } of placements) this.placeChildren(parent, children, changes);
    if (changes.length > 0) this.names = null; // A move can change which of two equal names comes first.
    for (const node of updated) this.updateFields(node, changes);
    const relations: CommitOp[] = [];
    for (const node of updated) this.updateA11y(node, relations);
    for (const node of this.related) this.updateA11y(node, relations); // A second time gives no operations.
    return [...acks, ...creates, ...changes, ...relations, ...deletes];
  }

  private create(node: HostNode): CommitOp {
    const id = this.slots.allocate();
    const { structural_epoch } = this;
    const { hidden } = node;
    this.nodes[id.index] = node;
    node.sealed = {
      structural_epoch, id, index: -1, children: [], fields: noFields, input_text: '', input_seq: 0n, hidden, a11y: null,
    };
    return {
      kind: 'CreateNode', node_id: id, node_kind: node.kind,
      initial_flags: (hidden ? wire.NODE_FLAG_HIDDEN : 0) | (node.focusable ? wire.NODE_FLAG_FOCUSABLE : 0),
    };
  }

  /** Clears the IDs that a delete covers. Blood still has the children of the last commit, not of the record. */
  private forget(top: HostNode): void {
    const stack = [top];
    for (let node = stack.pop(); node; node = stack.pop()) {
      const sealed = this.sealedOf(node);
      if (!sealed) continue;
      this.slots.release(sealed.id);
      this.nodes[sealed.id.index] = undefined;
      if (sealed.fields.name !== undefined) this.names = null;
      this.related.delete(node);
      node.sealed = null;
      for (const child of sealed.children) stack.push(child);
    }
  }

  /** Children still in their old order stay. Each of the others goes before the next one that stays. */
  private placeChildren(parent: HostNode, children: HostNode[], ops: CommitOp[]): void {
    const { id } = parent.sealed!;
    let moving: HostNode[] = [];
    const place = (before: HostNode | null): void => {
      for (const child of moving) {
        const sealed = child.sealed!;
        ops.push({
          kind: sealed.index === -1 ? 'InsertBefore' : 'MoveBefore',
          parent: id, child: sealed.id, before_sibling: before && before.sealed!.id,
        });
      }
      moving = [];
    };
    let last = -1;
    for (const child of children) {
      const { index } = child.sealed!;
      if (index > last) {
        place(child);
        last = index;
      } else {
        moving.push(child);
      }
    }
    place(null);
    children.forEach((child, index) => { child.sealed!.index = index; });
    parent.sealed!.children = children;
  }

  private updateFields(node: HostNode, ops: CommitOp[]): void {
    const sealed = node.sealed!;
    const { fields, hidden, input } = node;
    for (const op of fieldOps(sealed.id, sealed.fields, fields)) ops.push(op);
    if (input && input.text !== sealed.input_text) {
      ops.push(...inputOps(sealed.id, input, this.editRevision(input)));
      sealed.input_text = input.text;
    }
    if (sealed.hidden !== hidden) ops.push({ kind: 'SetHidden', node_id: sealed.id, hidden });
    if (sealed.fields.name !== fields.name) this.names = null;
    if (hasRelations(fields)) this.related.add(node);
    else this.related.delete(node);
    sealed.fields = fields;
    sealed.hidden = hidden;
  }

  private updateA11y(node: HostNode, ops: CommitOp[]): void {
    const sealed = node.sealed!;
    if (!node.fields.a11y && !sealed.a11y) return;
    const a11y = resolveA11y(node.fields, name => (this.names ??= this.findNames()).get(name) ?? null);
    for (const op of a11yOps(sealed.id, sealed.a11y, a11y)) ops.push(op);
    sealed.a11y = a11y;
  }

  /** The first node in the tree has the name, even if it is hidden, as with IDs in the DOM. */
  private findNames(): Map<string, NodeId> {
    const names = new Map<string, NodeId>();
    const stack = [this.root];
    for (let node = stack.pop(); node; node = stack.pop()) {
      const { id, fields: { name }, children } = node.sealed!;
      if (name !== undefined && !names.has(name)) names.set(name, id);
      for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]!);
    }
    return names;
  }
}
