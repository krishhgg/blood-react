/** Reads the source map of a bundle, as far as error messages need it. */

import type { SourceMapTable } from '../../core/src/stack.js';

const digits = new Map([...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'].map((digit, i) => [digit, i]));

/** The numbers of one segment, in base64 VLQ. */
function numbersOf(segment: string): number[] {
  const numbers: number[] = [];
  let value = 0;
  let shift = 0;
  for (const digit of segment) {
    const bits = digits.get(digit)!;
    value |= (bits & 31) << shift;
    shift += 5;
    if (bits & 32) continue;
    numbers.push(value & 1 ? -(value >> 1) : value >> 1);
    value = shift = 0;
  }
  return numbers;
}

/** Only what comes from the files that `isWanted` names, and a source of -1 where something else begins after it. Lines and columns count from 1. `skipped` lines come before the bundle. */
export function tableOf(map: string, isWanted: (source: string) => boolean, skipped: number): SourceMapTable {
  const { sources, mappings } = JSON.parse(map) as { sources: string[]; mappings: string };
  const wanted = sources.filter(isWanted);
  const places = sources.map(source => wanted.indexOf(source));
  const lines: Record<number, number[]> = {};
  let source = 0, line = 0, column = 0;
  mappings.split(';').forEach((segments, i) => {
    let from = 0;
    const parts: number[] = [];
    for (const segment of segments.split(',')) {
      const [toColumn = 0, toSource, toLine = 0, toSourceColumn = 0] = numbersOf(segment);
      from += toColumn;
      if (toSource === undefined) {
        end(parts, from + 1);
        continue;
      }
      source += toSource;
      line += toLine;
      column += toSourceColumn;
      const place = places[source]!;
      if (place === -1) end(parts, from + 1);
      else parts.push(from + 1, place, line + 1, column + 1);
    }
    if (parts.length > 0) lines[i + 1 + skipped] = parts;
  });
  return { sources: wanted, lines };
}

/** From this column on, the line comes from no wanted file. */
function end(parts: number[], column: number): void {
  if (parts.length > 0 && parts.at(-3) !== -1) parts.push(column, -1, 0, 0);
}
