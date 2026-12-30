#!/usr/bin/env node
/**
 * Breaks the compiled translation in one place at a time and expects the tests to fail each time.
 * Nothing on disk changes: a hook edits the module while Node loads it.
 *
 * Usage, after `pnpm build`: node test/breaks.mjs
 */

import { spawn } from 'node:child_process';
import { registerHooks } from 'node:module';

/** File, text and what to put in its place. The text must be there exactly once. */
const BREAKS = [
  ['values.js', 'const ROOT_FONT_SIZE_PX = 16', 'const ROOT_FONT_SIZE_PX = 15'],
  ['values.js', 'pt: [4n, 3n]', 'pt: [1333n, 1000n]'],
  ['values.js', '(2n * dividend + divisor)', '(2n * dividend + divisor - 1n)'],
  ['values.js', 'decimal, factor, unit: isLength', 'decimal: String(token[4].value), factor, unit: isLength'],
  ['values.js', "[1n, 1n], 'cut'", "[1n, 1n], 'nearest'"],
  ['values.js', '- 9), 99);', '- 9), 9);'],
  ['values.js', "if (unit !== 'em' && node.tokens()", "if (false && node.tokens()"],
  ['values.js', 'checkMath(tokens, UNITS);', ';'],
  ['values.js', "checkMath(node.tokens(), [...UNITS, 'em']);", ';'],
  ['values.js', "[...UNITS, 'em']", 'UNITS'],
  ['values.js', '(?:log|sin|cos|tan)', '(?:log)'],
  ['values.js', 'own && IN_SRGB.has(own.colorNotation)', 'false'],
  ['values.js', 'withoutNoise(finite, 14)', 'finite'],
  ['values.js', 'withoutNoise(finite, 14)', 'withoutNoise(finite, 13)'],
  ['values.js', 'value: intoFinite(token[4].value), decimal', 'value: token[4].value, decimal'],
  ['values.js', '* 255, 13) + 0.5)', '* 255, 13))'],
  ['values.js', 'Math.min(Math.max(channel || 0, 0), 1)', '(channel || 0)'],
  ['values.js', "unit === 'em' ? [100n, 1n]", "unit === 'em' ? [1n, 1n]"],
  ['values.js', "=== 'unset')\n        return wideKeyword(STYLE_PROPERTIES[property].inherits ? 'inherit' : 'initial')", "=== 'unset')\n        return wideKeyword('initial')"],
  ['values.js', 'if (!clamp && !isCalculated)', 'if (false)'],
  ['values.js', "thin: '1px'", "thin: '9px'"],
  ['values.js', 'if (meanings && Object.hasOwn(meanings, keyword))', 'if (meanings && meanings[keyword])'],
  ['values.js', '&& minimum(accepts, unit) === 0)', '&& false)'],
  ['values.js', '!isCalculated && !isInteger', '!isCalculated && !Number.isInteger(value)'],
  ['values.js', 'if (!Number.isInteger(weight))', 'if (false)'],
  ['values.js', 'if (isSign &&', 'if (false &&'],
  ['values.js', 'Math.min(Math.max(value, I32_MIN), I32_MAX)', 'value'],
  ['values.js', 'return quote(first[4].value);', 'return PLAIN_NAME.test(first[4].value) ? first[4].value : quote(first[4].value);'],
  ['declarations.js', 'parts[i] ?? parts[i - 2] ?? parts[0]', 'parts[i] ?? parts[0]'],
  ['declarations.js', "parts[at] ?? '0%'", "parts[at] ?? 'auto'"],
  ['declarations.js', "property !== 'max-lines'", 'true'],
  ['declarations.js', 'parts.length > 1 && parts.some(isWideKeyword)', 'false'],
  ['declarations.js', "parts.length === 3 && !isBasis.includes(true) && Number(parts[2]) === 0", 'false'],
  ['declarations.js', 'at === 1 && parts.length === 3', 'false'],
  ['declarations.js', '!isBasis.includes(true) && ', ''],
  ['conditions.js', "query !== '(hover: hover)'", 'true'],
  ['conditions.js', "if (usesHover !== media.includes('(hover: hover)'))", 'if (false)'],
  ['conditions.js', "name: `group-${state.name}`", 'name: state.name'],
  ['conditions.js', "unit === 'rem' ? 16 : 1", '16'],
  ['conditions.js', 'groupStates?.length !== 1', '!groupStates?.length'],
  ['variables.js', 'if (scope.open.includes(name))', 'if (false)'],
  ['variables.js', 'reads.push(name);', ';'],
  ['variables.js', 'if (others.length > 0 ||', 'if ('],
  ['variables.js', 'if (fallback.some(', 'if (false && fallback.some('],
  ['variables.js', 'checkSyntax(nodes);', ';'],
  ['variables.js', '&& !isSimpleBlockNode(node)', ''],
  ['variables.js', 'if (isSimpleBlockNode(node))', 'if (false)'],
  ['variables.js', 'if (own !== NONE && variables.elsewhere.has(name))', 'if (false)'],
  ['variables.js', 'if (own !== NONE && variables.elsewhere.has(name))', 'if (variables.elsewhere.has(name))'],
  ['variables.js', '`${before}/**/${after}`', 'before + after'],
  ['rules.js', 'if (important) {', 'if (false) {'],
  ['rules.js', "if (important)\n                report(", "if (false)\n                report("],
  ['rules.js', '!context.registered.has(property) &&', 'false &&'],
  ['rules.js', "isLineClamp && (property === 'display'", "false && (property === 'display'"],
  ['rules.js', "values.get('display') !== display ||", ''],
  ['rules.js', "|| values.get('-webkit-box-orient') !== orient", ''],
  ['rules.js', 'declarations.filter(({ important }) => !important).map(', 'declarations.map('],
  ['rules.js', "return clamp === 'unset' || isNumberOfLines(clamp, variables)", 'return true'],
  ['rules.js', 'if (sharesBorder(declaration, declarations, others))', 'if (false)'],
  ['rules.js', "&& keywordOf(other.value) !== 'solid'", ''],
  ['rules.js', 'if (isHidden)', 'if (false)'],
  ['rules.js', '...own.filter(({ important }) => !important), ...own.filter(({ important }) => important)', '...own'],
  ['rules.js', "report(declaration, 'it only sets a variable for other classes to read')", 'null'],
  ['variables.js', 'if (EMPTY_VARIABLES.has(name) || OTHER_VARIABLES.has(name))', "if (name.startsWith('--tw-'))"],
  ['variables.js', 'if (EMPTY_VARIABLES.has(name) || OTHER_VARIABLES.has(name))', 'if (EMPTY_VARIABLES.has(name))'],
  ['variables.js', "keyword === 'initial'", 'false'],
  ['variables.js', 'keywordOf(withoutEscapes(text))', 'keywordOf(text)'],
  ['variables.js', 'text: withoutEscapes(resolveText(text, { own: variables.own, open: [] }))', 'text: resolveText(text, { own: variables.own, open: [] })'],
  ['variables.js', 'own !== NONE && (variables.registered.has(name) || isEmpty)', '(variables.registered.has(name) || isEmpty)'],
  ['variables.js', 'own !== NONE && (variables.registered.has(name) || isEmpty)', 'own !== NONE && isEmpty'],
  ['variables.js', 'EMPTY_VARIABLES.has(name) && (own.has(name) ||', '(own.has(name) ||'],
  ['variables.js', '(own.has(name) || variables.theme(name) === undefined)', '(variables.theme(name) === undefined)'],
  ['variables.js', '(own.has(name) || variables.theme(name) === undefined)', 'true'],
  ['values.js', 'PLAIN_NAME.test(token[4].value) ?', 'true ?'],
  ['variables.js', 'own: NONE, open:', 'own, open:'],
  ['variables.js', 'own === NONE ? [...open, name] : [name]', '[...open, name]'],
  ['variables.js', 'own === NONE ? [...open, name] : [name]', '[name]'],
  ['values.js', '`/**/${Object.is(', '`${Object.is('],
  ['values.js', 'Object.is(value, -0)', 'false'],
  ['values.js', 'if (!Number.isFinite(value))', 'if (false)'],
  ['variables.js', 'if (source.own === NONE)', 'if (false)'],
  ['variables.js', 'if (error instanceof NoValue)', 'if (false)'],
  ['variables.js', 'if (error instanceof NoValue)', 'if (true)'],
  ['values.js', "PX[lowerCase(unit)].map(Number) : [1, 1]", "PX[unit].map(Number) : [1, 1]"],
  ['values.js', "&& end && isTokenEOF(end) ?", '?'],
  ['values.js', 'const css = forCalc(withoutSpaces(text));', 'const css = withoutSpaces(text);'],
  ['values.js', 'text.replace(/[A-Z]+/g, letters => letters.toLowerCase())', 'text.toLowerCase()'],
  ['values.js', 'lowerCase(withoutSpaces(text))', 'lowerCase(text.trim())'],
  ['values.js', 'code < 0x80 ?', 'true ?'],
  ['values.js', 'all.filter(token => !isTokenComment(token))', 'all'],
  ['rules.js', "name.startsWith('--') ? name : lowerCase(name)", 'node.property'],
  ['rules.js', "name.startsWith('--') ? name : lowerCase(name)", 'name'],
  ['variables.js', 'if (!found.has(name))', 'if (false)'],
  ['variables.js', 'open.at(-1) === true || word', 'word'],
  ['variables.js', 'if (open.at(-1) &&', 'if ('],
  ['variables.js', 'open.pop();', ';'],
  ['variables.js', "/^[ \\t\\n:,=<>/()]$/", "/^[ \\t\\n:,=<>/()*]$/"],
  ['values.js', 'tokenize({ css }, { onParseError })', 'tokenize({ css })'],
  ['values.js', '), { onParseError });', '), {});'],
  ['index.js', 'variables.has(name) && value === undefined', 'false'],
  ['index.js', 'const value = variables.get(name)', "const value = variables.get(name.split('/')[0])"],
  ['tailwind.js', 'options & REFERENCE', 'false'],
  ['tailwind.js', '`${design.theme.prefix}:${name}`', 'name'],
  ['values.js', '|math|-webkit-body)', '|math)'],
  ['conditions.js', '(\\d*\\.?\\d+)(rem|px)', '([\\d.]+)(rem|px)'],
  ['rules.js', "className.split(':').at(-1) === `border-${value}`", 'true'],
  ['rules.js', "className.split(':').at(-1) === `border-${value}`", 'false'],
  ['rules.js', 'readImportant(node.value)', '{ value: node.value, important: false }'],
  ['index.js', 'readImportant(value).value', 'value'],
  ['values.js', "lowerCase(word[4].value) === 'important'", "word[4].value === 'important'"],
  ['variables.js', 'if (!isWideKeyword(keyword))', 'if (true)'],
  ['variables.js', "if (keyword === 'initial')", 'if (true)'],
  ['index.js', '.sort((a, b) => a.order - b.order)', ''],
  ['index.js', 'rule.order = i;', ''],
  ['order.js', 'a.place - b.place', 'b.place - a.place'],
  ['order.js', 'if (rules.length < 2)', 'if (true)'],
  ['order.js', 'inOrder[end]?.name === name', 'false'],
  ['order.js', 'together.length >= splits.get(name).length', 'false'],
  ['order.js', '`rule ${id} ${i}`', '`rule ${i}`'],
  ['order.js', '`${name} ${i}`, {', '`${i} ${name}`, {'],
  ['order.js', "root, variants, important,", "root, variants, important: false,"],
  ['order.js', "root, variants, important,", "root, variants: [], important,"],
  ['order.js', '.replaceAll(from, () => to)', ''],
  ['cascade.js', 'stateCount(a) - stateCount(b) || a.order - b.order', 'a.order - b.order'],
  ['cascade.js', 'stateCount(a) - stateCount(b) || a.order - b.order', 'a.conditions.length - b.conditions.length || a.order - b.order'],
  ['cascade.js', '!(compareRules(rule, other) > 0 && rule.links.sets.has(variable))', 'true'],
  ['cascade.js', 'other.links.sets.has(variable) &&', ''],
  ['cascade.js', 'wins || !other.entries.some(({ property }) => property === id)', 'wins'],
  ['cascade.js', 'wins || !other.entries.some(({ property }) => property === id)', 'true'],
  ['cascade.js', 'wins || !other.links.borders.has(side)', 'wins'],
  ['cascade.js', 'wins || !other.links.borders.has(side)', 'true'],
  ['cascade.js', '!(isHidden ? hidesBorder(style) : showsBorder(style))', 'hidesBorder(style)'],
  ['cascade.js', '!(isHidden ? hidesBorder(style) : showsBorder(style))', '!showsBorder(style)'],
  ['cascade.js', 'return wins && isHidden', 'return isHidden'],
  ['cascade.js', 'rule.links.borders.has(side) !== hasWidth', '!rule.links.borders.has(side) && hasWidth'],
  ['cascade.js', 'rule.links.borders.has(side) !== hasWidth', 'rule.links.borders.has(side) && !hasWidth'],
  ['cascade.js', 'rule.links.borders.has(side) !== hasWidth', 'true'],
  ['conditions.js', "if (inside.startsWith('.'))", 'if (false)'],
];
/** Without the test that only asks whether the page in the docs is new. */
const TESTS = ['values.test.mjs', 'translate.test.mjs', 'cascade.test.mjs', 'chromium.test.mjs'];
const PARALLEL = 4;

if (process.env.BREAK === undefined) {
  await runAll();
} else if (process.env.BREAK !== 'none') {
  const [file, text, replacement] = BREAKS[Number(process.env.BREAK)];
  registerHooks({
    load(url, context, nextLoad) {
      const loaded = nextLoad(url, context);
      if (!url.endsWith(`/dist/packages/tailwind/src/${file}`)) return loaded;
      const parts = String(loaded.source).split(text);
      if (parts.length !== 2) {
        console.error(`BAD BREAK: the text is there ${parts.length - 1} times`);
        process.exit(9);
      }
      return { ...loaded, source: parts.join(replacement) };
    },
  });
}

/** Runs the tests in one process, so that PARALLEL is also the number of processes. */
function runTests(environment) {
  const program = TESTS.map(name => `import ${JSON.stringify(new URL(name, import.meta.url).href)};`).join('');
  const args = ['--import', import.meta.url, '--test-reporter=tap', '--input-type=module', '--eval', program];
  return new Promise(resolve => {
    const child = spawn(process.execPath, args, { env: { ...process.env, ...environment } });
    let output = '';
    child.stdout.on('data', data => { output += data; });
    child.stderr.on('data', data => { output += data; });
    child.once('close', () => {
      const count = pattern => [...output.matchAll(pattern)].length;
      resolve({ passed: count(/^ok \d/gm), failed: count(/^not ok \d/gm), isBad: output.includes('BAD BREAK'), output });
    });
  });
}

async function runAll() {
  const { passed: total, failed: failedBefore, output } = await runTests({ BREAK: 'none' });
  if (total === 0 || failedBefore > 0) throw new Error(`the tests have to pass before anything is broken:\n${output}`);
  const waiting = [...BREAKS.keys()];
  let unnoticed = 0;
  await Promise.all(Array.from({ length: PARALLEL }, async () => {
    for (let index = waiting.shift(); index !== undefined; index = waiting.shift()) {
      const { passed, failed, isBad } = await runTests({ BREAK: String(index) });
      const [file, text, replacement] = BREAKS[index];
      // A run that did not reach every test proves nothing.
      const isNoticed = !isBad && failed > 0 && passed + failed === total;
      if (!isNoticed) unnoticed++;
      console.log(`${isNoticed ? 'noticed' : 'NOT NOTICED'} by ${failed} of ${passed + failed} tests: ${file}: ${JSON.stringify(text)} -> ${JSON.stringify(replacement)}`);
    }
  }));
  console.log(unnoticed === 0 ? `ok: all ${BREAKS.length} breaks were noticed` : `FAIL: ${unnoticed} of ${BREAKS.length} breaks were not noticed`);
  process.exitCode = unnoticed === 0 ? 0 : 1;
}
