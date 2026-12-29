/** Replaces `var()` in a value. */

import { isFunctionNode, isTokenNode, type ComponentValue } from '@csstools/css-parser-algorithms';
import { isTokenComma, isTokenIdent } from '@csstools/css-tokenizer';
import { Unsupported, parseList } from './values.js';

export interface Variables {
  /** The value of a theme variable. */
  readonly theme: (name: string) => string | undefined;
  /** Tailwind's own `--tw-*` variables, as this rule and `@property` set them. */
  readonly tailwind: ReadonlyMap<string, string>;
}

export interface Resolved {
  readonly text: string;
  /** The `--tw-*` variables that the value reads. Another class on the element may set them. */
  readonly reads: readonly string[];
}

export function resolveVariables(text: string, variables: Variables): Resolved {
  const reads: string[] = [];
  const resolveText = (value: string, open: readonly string[]) => resolveNodes(parseList(value), open);

  function resolveNodes(nodes: readonly ComponentValue[], open: readonly string[]): string {
    return nodes.map(node => {
      if (!isFunctionNode(node)) return node.toString();
      if (node.getName().toLowerCase() === 'var') return resolveVar(node.value, open);
      return `${node.name[1]}${resolveNodes(node.value, open)})`;
    }).join('');
  }

  function resolveVar(argument: readonly ComponentValue[], open: readonly string[]): string {
    const comma = argument.findIndex(node => isTokenNode(node) && isTokenComma(node.value));
    const token = argument.find(node => isTokenNode(node) && isTokenIdent(node.value))?.tokens()[0];
    // Without escapes, as the theme has it: --spacing-1.5 and not --spacing-1\\.5.
    const name = token && isTokenIdent(token) ? token[4].value : '';
    if (open.includes(name)) throw new Unsupported(`${name} refers to itself`);
    if (!name.startsWith('--tw-')) {
      const value = variables.theme(name);
      if (value === undefined) throw new Unsupported(`V1 has no CSS variables, and ${name} is not in the theme`);
      return resolveText(value, [...open, name]);
    }
    reads.push(name);
    const value = variables.tailwind.get(name);
    if (value !== undefined) return resolveText(value, [...open, name]);
    if (comma < 0) throw new Unsupported(`${name} has no value`);
    return resolveNodes(argument.slice(comma + 1), open);
  }

  return { text: resolveText(text, []), reads };
}
