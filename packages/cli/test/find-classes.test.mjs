import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { findClassLists } from '../dist/packages/cli/src/find-classes.js';
import { withFiles } from './open-app.mjs';

const start = `import { clsx, View } from '@blood-react/core';\nimport classNames from 'clsx';\nimport { card, sizes as big } from './styles';\n`;
const styles = `export const card = 'card';\nexport const sizes = { sm: 'text-sm', lg: 'text-lg' } as const;\nexport let later = 'x';`;
const find = source => withFiles({ 'app.tsx': start + source, 'styles.ts': styles }, dir => findClassLists(join(dir, 'app.tsx')));
const listsOf = async value => {
  const { lists, problems } = await find(`declare const on: boolean, off: boolean, size: 'sm' | 'lg';\n<View className={${value}} />;`);
  assert.deepEqual(problems, []);
  return lists.map(({ className }) => className);
};

test('every list that an expression can give is found', async () => {
  for (const [value, ...lists] of [
    [`'p-1 m-1'`, 'p-1 m-1'],
    ['`p-1\n  m-1`', 'p-1\n  m-1'],
    [`on ? 'a' : 'b'`, 'a', 'b'],
    [`on && 'a'`, 'a'],
    [`on ? 'a' : undefined`, 'a'],
    [`(on ? 'a' : null) ?? 'b'`, 'a', 'b'],
    [`(on ? 'a' : '') || 'b'`, 'a', 'b'],
    [`clsx('p', (on ? 'a' : false) ?? 'b')`, 'p a', 'p', 'p b'],
    [`clsx('p', (on ? 'a' : undefined) ?? 'b')`, 'p a', 'p b'],
    [`clsx('p', (on && 'a') ?? 'b')`, 'p', 'p a', 'p b'],
    [`['p', (on && 'a') ?? 'b'].filter(Boolean).join(' ')`, 'p', 'p a', 'p b'],
    [`big[size] ?? 'b'`, 'text-sm', 'text-lg', 'b'],
    [`clsx('p', big.xl ?? 'b')`, 'p b'],
    [`'a-' + ((on ? 'b' : '') || 'c')`, 'a-b', 'a-c'],
    [`on && 'a' || null`, 'a'],
    [`false`],
    [`null`],
    ["`a ${on ? 'b' : 'c'} d-${size === 'sm' ? 1 + '' : '2'}`".replace("1 + ''", "'1'"), 'a b d-1', 'a b d-2', 'a c d-1', 'a c d-2'],
    [`'a ' + (on ? 'b' : 'c')`, 'a b', 'a c'],
    [`card`, 'card'],
    [`big.lg`, 'text-lg'],
    [`big['sm']`, 'text-sm'],
    [`big[size]`, 'text-sm', 'text-lg'],
    [`clsx('a', on && 'b')`, 'a', 'a b'],
    [`clsx('a', { b: on, 'c d': off })`, 'a', 'a c d', 'a b', 'a b c d'],
    [`clsx(['a', [on && 'b', card]], big[size])`, 'a card text-sm', 'a card text-lg', 'a b card text-sm', 'a b card text-lg'],
    [`classNames('a', on ? 'b' : 'c')`, 'a b', 'a c'],
    [`['a', on && 'b'].filter(Boolean).join(' ')`, 'a', 'a b'],
    [`('a' as string)!`, 'a'],
  ]) assert.deepEqual(await listsOf(value), lists, value);
});

test('what only running the app would tell is an error with its place', async () => {
  for (const [value, wrong, text] of [
    [`later`, 'later', /cannot know the classes of `later`/],
    [`pick()`, 'pick()', /cannot know the classes of `pick\(\)`/],
    [`clsx('a', props.color)`, 'props.color', /cannot know/],
    ['`text-${props.size}`', 'props.size', /cannot know/],
    ["`a ${on && 'b'}`", "on && 'b'", /a class named "false"/],
    ["`a ${(on && 'b') ?? 'c'}`", "(on && 'b') ?? 'c'", /a class named "false"/],
    [`['a', on && 'b'].join(' ')`, `['a', on && 'b'].join(' ')`, /cannot know/],
    [`clsx({ ['a' + size]: on })`, `['a' + size]: on`, /cannot know/],
    [`loop`, 'other', /cannot know/],
    [`['a', { b: on }].filter(Boolean).join(' ')`, '{ b: on }', /cannot know/],
    [`['a', ['b', 'c']].filter(Boolean).join(' ')`, `['b', 'c']`, /cannot know/],
  ]) {
    const source = `import { later } from './styles';\ndeclare const props: any, on: boolean, size: string;\ndeclare function pick(): string;\nconst loop = other, other = loop;\n<View className={${value}} />;`;
    const { problems } = await find(source);
    assert.equal(problems.length, 1, value);
    const [{ line, column, text: found, file }] = problems;
    assert.match(found, text);
    assert.match(file, /app\.tsx$/);
    assert.ok((start + source).split('\n')[line - 1].slice(column - 1).startsWith(wrong), `${value} points to line ${line}, column ${column}`);
  }
});

test('a component may pass its className on, but not add to it', async () => {
  const { lists, problems } = await find(`
    const A = ({ className }: { className: string }) => <View className={className} />;
    const B = (props: { className: string }) => <View className={props.className} />;
    const C = ({ className }: { className: string }) => <View className={clsx('p-1', className)} />;
    const D = ({ className = 'm-1' }: { className?: string }) => <View className={className} />;
    const all = [<A className="a" />, <B className="b" />, { className: 'c' }];`);
  assert.deepEqual(lists.map(({ className }) => className), ['a', 'b', 'c']);
  assert.deepEqual(problems.map(({ line }) => line - 4), [3, 4]);
});

test('a parameter that is only called className is not one that is passed on', async () => {
  const { lists, problems } = await find(`
    ['p-1'].map(className => <View className={className} />);
    const A = ({ styleClass: className }: any) => <View className={className} />;
    const B = ({ box: { className } }: any) => <View className={className} />;
    const C = ({ ...className }: any) => <View className={className} />;
    const D = ({ box }: any) => <View className={box.className} />;
    const E = ({ className: mine }: any) => <View className={mine} />;
    [{ className: 'e' }].map(({ className }) => <View className={className} />);`);
  assert.deepEqual(lists.map(({ className }) => className), ['e']);
  assert.deepEqual(problems.map(({ line }) => line - 4), [1, 2, 3, 4, 5]);
  assert.match(problems[0].text, /cannot know the classes of `className`/);
});

test('an entity in a class list is an error, and an & is none', async () => {
  const { lists, problems } = await find(`<><View className="p-1&#10;m-2" /><View className="[&_p]:p-1" /></>;`);
  assert.deepEqual(problems.map(({ line, column, text }) => [line, column, text]), [[4, 19, '`&#10;` in a class list is not built yet. Write the character itself']]);
  assert.deepEqual(lists.map(({ className }) => className), ['[&_p]:p-1']);
});

test('another function called clsx is not trusted, nor a shadowed constant', async () => {
  const { problems } = await find(`{ const clsx = (a: string) => a + '-x'; <View className={clsx('a')} />; }
    ((card: string) => <View className={card} />)('b');`);
  assert.equal(problems.length, 2);
});

test('a call with too many lists is refused, and quickly', async () => {
  const many = Array.from({ length: 40 }, (_, i) => `on${i} && 'c${i}'`).join(', ');
  const { problems } = await find(`<View className={clsx(${many})} />`);
  assert.match(problems[0].text, /more than 4096 class lists/);
});

test('a mistake in the syntax has its place, and CSS files are found', async () => {
  const { problems } = await find(`const a = ;`);
  assert.deepEqual(problems.map(({ line, text }) => [line, text]), [[4, 'Expression expected.']]);
  const { styles: found } = await withFiles({ 'app.tsx': `import './app.css';`, 'app.css': '' }, dir => findClassLists(join(dir, 'app.tsx')));
  assert.match(found[0], /app\.css$/);
});
