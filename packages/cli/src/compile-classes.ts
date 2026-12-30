/** Turns the class lists of an app into the table that `packages/core` reads. */

import { conditionText, findConflicts, loadTranslator, rulesInOrder, type StyleCondition, type StyleEntry, type TranslatedClass } from '@blood-react/tailwind';
import { conditionBits, listKey, type ClassRule, type ClassTable } from '../../core/src/class-styles.js';
import type { StyleValue } from '../../reconciler/src/node-fields.js';
import type { ClassList, Problem, SourcePlace } from './find-classes.js';

/** What browsers and Tailwind's Preflight give to elements, as far as V1 can carry it. */
const elements: Readonly<Record<keyof ClassTable['elements'], string>> = {
  root: 'h-full font-sans leading-normal',
  button: 'cursor-default text-center',
  // The content of a button is in the middle of its height, unless the button is a container of its own.
  buttonContent: 'inline-flex flex-col justify-center',
  input: 'inline-block cursor-text text-start',
  area: 'inline-block cursor-text text-start',
  scroll: 'overflow-y-auto',
};

/** These only mark an element for others. The class that needs the mark is reported. */
const isMarker = (name: string): boolean => /^(?:group|peer)(?:\/|$)/.test(name);

/** `problems` stop the build. `gaps` are classes that do less than in a browser, each at the first place that has it. */
export async function compileClasses(lists: readonly ClassList[], theme?: string): Promise<{ table: ClassTable; problems: Problem[]; gaps: Problem[] }> {
  const { translate } = await loadTranslator(theme);
  const namesOf = (className: string) => listKey(className).split(' ').filter(name => name !== '');
  const texts = [...Object.values(elements), ...lists.map(({ className }) => className)];
  const classes = translate(texts.flatMap(namesOf));
  const classesOf = (className: string) => namesOf(className).map(name => classes.get(name)!);

  const compiled: Record<string, readonly ClassRule[]> = {};
  const problems: Problem[] = [];
  const gaps = new Map<string, Problem>();
  const known = new Set<string>();
  for (const { className, file, line, column } of lists) {
    const place = { file, line, column };
    const all = classesOf(className);
    // The same class in two lists of one expression is one mistake.
    const problem = (text: string) => {
      const id = `${file}:${line}:${column} ${text}`;
      if (!known.has(id)) problems.push({ ...place, text });
      known.add(id);
    };
    for (const each of all) {
      if (!each.isKnown && !isMarker(each.name)) problem(`Tailwind has no class \`${each.name}\``);
      const text = gapOf(each);
      if (text && !gaps.has(each.name)) gaps.set(each.name, { ...place, text });
    }
    for (const conflict of findConflicts(all.map(withoutOtherConditions))) {
      problem(`\`${conflict.className}\` cannot stand beside \`${conflict.otherClass}\`, because ${conflict.reason}. ` +
        'Choose one of the two lists with `?:`, or write the value in the class, such as `text-lg/6`');
    }
    compiled[listKey(className)] ??= rulesOf(all);
  }
  const table: ClassTable = {
    elements: Object.fromEntries(Object.entries(elements).map(([name, className]) => [name, rulesOf(classesOf(className))])) as unknown as ClassTable['elements'],
    lists: compiled,
  };
  return { table, problems, gaps: [...gaps.values()].sort(byPlace) };
}

const byPlace = (a: SourcePlace, b: SourcePlace) => a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line || a.column - b.column;

const bitOf = (condition: StyleCondition): number | undefined => (conditionBits as Readonly<Record<string, number>>)[conditionText(condition)];

/** The rules whose conditions an element can have. */
const withoutOtherConditions = (each: TranslatedClass): TranslatedClass =>
  ({ ...each, rules: each.rules.filter(({ conditions }) => conditions.every(condition => bitOf(condition) !== undefined)) });

/** What a browser would do for this class and the app will not, in words. */
function gapOf(each: TranslatedClass): string | undefined {
  const missing = new Set(each.gaps.map(({ reason }) => reason));
  for (const condition of each.rules.flatMap(({ conditions }) => conditions)) {
    if (bitOf(condition) === undefined) missing.add(`the variant ${conditionText(condition)} is not built yet`);
  }
  return missing.size === 0 ? undefined : `\`${each.name}\` does not all work: ${[...missing].join(', ')}`;
}

/** Rules without conditions that follow each other become one, with the last value of each property. */
function rulesOf(classes: readonly TranslatedClass[]): ClassRule[] {
  const rules: [bits: number, entries: Map<number, StyleValue>][] = [];
  for (const { conditions, entries } of rulesInOrder(classes.map(withoutOtherConditions))) {
    const bits = conditions.reduce((all, condition) => all | bitOf(condition)!, 0);
    let rule = rules.at(-1);
    if (rule?.[0] !== bits) rules.push(rule = [bits, new Map()]);
    for (const entry of entries) rule[1].set(entry.property, valueOf(entry));
  }
  return rules.map(([bits, entries]) => [bits, [...entries]]);
}

const wireKinds = {
  enum: 'Enum', milli_px: 'MilliPx', percent_milli: 'PercentMilli', float64: 'Float64', int32: 'Int32', color_rgba8: 'ColorRGBA8', string: 'String',
} as const;

const valueOf = ({ kind, value }: StyleEntry): StyleValue => ({ kind: wireKinds[kind], value }) as StyleValue;
