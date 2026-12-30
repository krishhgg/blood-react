/** Finds the places of the rules among those of other classes. */

import type { CssNode, TailwindDesign } from './tailwind.js';

/** Rules of one class with none of another class between them. */
export interface PlacedNodes {
  readonly place: number;
  readonly nodes: readonly CssNode[];
}

/** For each class, classes that each have one of its rules. Kept from call to call, as Tailwind keeps them too. */
export type Splits = Map<string, string[]>;

/**
 * The CSS of each class that Tailwind knows. An app can add to a utility of Tailwind, as with `@utility w-4 { ... }`.
 * Then the class has two rules, and one of `w-2` can stand between them. Tailwind only tells the place of the first.
 */
export function placeRules(design: TailwindDesign, names: readonly string[], splits: Splits): Map<string, PlacedNodes[]> {
  for (const name of names) if (!splits.has(name)) splits.set(name, splitClass(design, name, splits.size));
  // A class with two rules has the keys `w-4 0` and `w-4 1`. They sort like `w-4`, as nothing in a name comes before a space.
  const pieces = new Map(names.flatMap(name => {
    const own = splits.get(name)!;
    return own.length < 2 ? [[name, { name, piece: name }] as const] : own.map((piece, i) => [`${name} ${i}`, { name, piece }] as const);
  }));
  const ofPieces = { ...design, parseCandidate: (key: string) => design.parseCandidate(pieces.get(key)!.piece) };
  const inOrder = design.getClassOrder.call(ofPieces, [...pieces.keys()])
    .flatMap(([key, place]) => typeof place === 'bigint' ? [{ ...pieces.get(key)!, place }] : [])
    .sort((a, b) => Number(a.place - b.place));

  const placed = new Map<string, PlacedNodes[]>();
  const nodesOf = (className: string) => design.candidatesToAst([className])[0]!;
  for (let place = 0; place < inOrder.length;) {
    const { name } = inOrder[place]!;
    let end = place + 1;
    while (inOrder[end]?.name === name) end++;
    const together = inOrder.slice(place, end);
    const isWhole = together.length >= splits.get(name)!.length;
    const own = isWhole ? [{ place, nodes: nodesOf(name) }] : together.map(({ piece }, i) =>
      ({ place: place + i, nodes: renamed(nodesOf(piece), selectorOf(design, piece), selectorOf(design, name)) }));
    placed.set(name, [...placed.get(name) ?? [], ...own]);
    place = end;
  }
  return placed;
}

function splitClass(design: TailwindDesign, name: string, id: number): string[] {
  const rules = design.parseCandidate(name).flatMap(candidate => {
    const { variants, important } = candidate;
    return design.compileAstNodes({ ...candidate, variants: [], important: false }).map(({ node }) => ({ node, variants, important }));
  });
  if (rules.length < 2) return [name];
  return rules.map(({ node, variants, important }, i) => {
    // No class of an app can have this name, because of the space.
    const root = `rule ${id} ${i}`;
    design.utilities.static(root, () => structuredClone(node.kind === 'rule' ? node.nodes : []));
    return design.printCandidate({ kind: 'static', root, variants, important, raw: root });
  });
}

/** The class as it stands in the selectors. */
function selectorOf(design: TailwindDesign, name: string): string {
  const [first] = design.parseCandidate(name).flatMap(candidate => design.compileAstNodes(candidate));
  return first?.node.kind === 'rule' ? first.node.selector : '';
}

const renamed = (nodes: readonly CssNode[], from: string, to: string): CssNode[] => nodes.map(node => {
  if (!('nodes' in node)) return node;
  const inside = renamed(node.nodes, from, to);
  return node.kind === 'rule' ? { ...node, selector: node.selector.replaceAll(from, () => to), nodes: inside } : { ...node, nodes: inside };
});
