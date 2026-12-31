#!/usr/bin/env node
/**
 * Asks Chromium how it breaks the test texts into lines. The answers are kept in `text/v1/chromium.json`
 * with the advances of the characters, and `scripts/compare-text.mjs` compares them with `pkg/text`.
 *
 * Usage:
 *   node scripts/text-chromium.mjs CHROMIUM          # ask again and write the answers
 *   node scripts/text-chromium.mjs CHROMIUM --check  # compare a Chromium of the same version with the record, write nothing
 *
 * It needs the fonts of `FONTS`. They are in the packages fonts-dejavu-core and blender-data of Ubuntu.
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { REPO_ROOT } from './style-contract.mjs';
import { canBeCut, htmlOf, isRightToLeft, loadCases, randomCase, spansOf, styleOf } from './text-cases.mjs';

const RECORD_PATH = 'text/v1/chromium.json';
const DEJAVU = '/usr/share/fonts/truetype/dejavu';
const NOTO = '/usr/share/blender/datafiles/fonts';

/** The first font of a list that has a character is used. */
export const FONTS = [
  ['Sans', `${DEJAVU}/DejaVuSans.ttf`, 'ae7b7855'],
  ['Mono', `${DEJAVU}/DejaVuSansMono.ttf`, 'c805f943'],
  ['Devanagari', `${NOTO}/NotoSansDevanagari-Regular.woff2`, 'f77f8a5b'],
  ['CJK', `${NOTO}/Noto Sans CJK Regular.woff2`, '264ed928'],
  ['Emoji', `${NOTO}/NotoEmoji-VariableFont_wght.woff2`, 'b74c9b37'],
  // None of them has a line gap, so one gets it here.
  ['Gap', `${NOTO}/NotoSansDevanagari-Regular.woff2`, 'f77f8a5b', 'line-gap-override: 40%'],
];
const FALLBACK = ['Devanagari', 'CJK', 'Emoji'];

/** The seeds of the random texts in the record. */
const SEEDS = Array.from({ length: 300 }, (_, i) => i + 1);

/** All texts of the record: the cases by name, then random ones by seed. */
export function recordedCases() {
  return [...loadCases(), ...SEEDS.map((seed) => ({ name: `random ${seed}`, ...randomCase(seed) }))];
}

/** Changes with the texts, their styles, the fonts and what the page does with them. */
export function questionsHash(cases) {
  const fonts = FONTS.map(([name, , hash, override]) => [name, hash, override]);
  return createHash('sha256').update(JSON.stringify([fonts, cases.map(questionOf)]) + ask).digest('hex').slice(0, 16);
}

export function loadRecord() {
  return JSON.parse(fs.readFileSync(path.join(REPO_ROOT, RECORD_PATH), 'utf8'));
}

function checkFonts() {
  for (const [name, file, hash] of FONTS) {
    const found = createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 8);
    if (found !== hash) throw new Error(`${file} is another version of ${name}: ${found}`);
  }
}

/** Advances are measured in letters this many times larger, because Chromium gives places in 1/64 px. */
const ENLARGED = 64;

/**
 * The style of a span. Kerning and the spacing of CJK punctuation depend on both sides of a line break. They
 * are the shaper's part, so this record is without them.
 */
const cssOf = (enlarged, hasLigatures = true) => (style) => {
  const px = (value) => `${parseFloat(value) * enlarged}px`;
  return `font-family:${style['font-family']},${FALLBACK.join()};font-size:${px(style['font-size'])};font-kerning:none;text-spacing-trim:space-all;` +
    `text-rendering:geometricPrecision;font-variant-ligatures:${hasLigatures && parseFloat(style['letter-spacing']) === 0 ? 'normal' : 'none'};` +
    `letter-spacing:${px(style['letter-spacing'])};line-height:${enlarged === 1 ? style['line-height'] : 'normal'}`;
};

/** `max-lines` has another name in Chromium, and needs a `display` there. */
const cutOf = ({ 'max-lines': most, 'text-overflow': overflow }) => `;text-overflow:${overflow}` +
  (most === 'none' ? '' : `;overflow:hidden;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:${most}`) +
  (overflow === 'clip' ? '' : ';overflow:hidden');

/** What the page is asked for a case. */
const questionOf = (test) => {
  // Chromium does not cut a ligature, but nobody can see where one is.
  const [css, largeCss] = [1, ENLARGED].map((enlarged) => cssOf(enlarged, !canBeCut(test)));
  return {
    css: `${css(styleOf(test))};white-space:${styleOf(test)['white-space']};text-align:${styleOf(test)['text-align']}${cutOf(styleOf(test))}`,
    html: htmlOf(test, css),
    largeCss: `${largeCss(styleOf(test))};white-space:pre;width:max-content`,
    largeHtml: htmlOf(test, largeCss),
    spans: spansOf(test).map(({ style }) => [css(style), largeCss(style)]),
    // Which font a character has is only asked for where it matters, because it takes long.
    hasNormalHeight: spansOf(test).some(({ style }) => style['line-height'] === 'normal'),
    widths: test.widths,
    isMixed: isRightToLeft(test),
    canBeCut: canBeCut(test),
  };
};

/** Runs in the page. All lengths are in 1/1000 px, but `width`, `left` and `points` are in px. */
function ask(questions, enlarged) {
  const host = document.getElementById('host');
  const milli = (px) => Math.round(px * 1000);
  const segmenter = new Intl.Segmenter('en', { granularity: 'grapheme' });
  const show = (css, html) => {
    host.innerHTML = '<div></div>';
    host.firstChild.style.cssText = css;
    host.firstChild.innerHTML = html;
    return host.firstChild;
  };
  /** Each text node with the characters in it: from and to in the node, and the offset of the node. */
  const nodesOf = (root) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = [];
    let base = 0;
    while (walker.nextNode()) {
      const node = walker.currentNode;
      nodes.push({ node, base, parts: [...segmenter.segment(node.data)].map(({ index, segment }) => [index, index + segment.length]) });
      base += node.data.length;
    }
    return nodes;
  };
  const rangeOf = (node, from, to) => {
    const range = document.createRange();
    range.setStart(node, from);
    range.setEnd(node, to);
    return range;
  };
  const widthOf = (css, text) => milli(show(`${css};white-space:pre;width:max-content`, text).getBoundingClientRect().width / enlarged);
  /** Half a zero, as the draft and Firefox have it. Chromium 161 does too, but Chromium 159 took half a space. */
  const leastTab = (css) => {
    const [space, zero] = [widthOf(css, ' '), widthOf(css, '0')];
    const room = (8 * space - 0.45 * zero) * enlarged / 1000;
    const root = show(`${css};white-space:pre`, `<span style="display:inline-block;width:${room}px"></span><span>\t</span>`);
    const isSkipped = root.lastChild.getBoundingClientRect().width * 1000 / enlarged > zero;
    return Math.round((isSkipped ? zero : space) / 2);
  };
  const MARK = '<span style="display:inline-block;width:0;height:0"></span>';
  /** Of the first font: a zero width space takes no other one. */
  const metricsOf = (css) => {
    const root = show(`${css};line-height:normal`, `\u200b${MARK}`);
    const letter = rangeOf(root.firstChild, 0, 1).getBoundingClientRect();
    const baseline = root.lastChild.getBoundingClientRect().bottom;
    const [ascent, descent] = [milli(baseline - letter.top), milli(letter.bottom - baseline)];
    return { ascent, descent, gap: milli(root.getBoundingClientRect().height) - ascent - descent };
  };
  /** How far a line reaches above and below its baseline. */
  const reachOf = (css, text) => {
    const root = show(`${css};line-height:normal;white-space:pre`, MARK);
    root.append(text);
    const above = root.firstChild.getBoundingClientRect().bottom;
    return [above, root.getBoundingClientRect().height - above];
  };
  const reaches = new Map();
  const keptReach = (css, text) => {
    const key = `${css}|${text}`;
    if (!reaches.has(key)) reaches.set(key, reachOf(css, text));
    return reaches.get(key);
  };
  /**
   * The place of the font of a character in the families of its span: the first one with which the height of a
   * line that has only this character is explained.
   */
  const fontIn = (css, families, text) => {
    const own = keptReach(css, '');
    const found = keptReach(css, text);
    const place = families.findIndex((family) => {
      const other = keptReach(css.replace(/font-family:[^;]*/, `font-family:${family}`), '');
      return own.every((length, i) => Math.abs(Math.max(length, other[i]) - found[i]) < 0.01);
    });
    if (place < 0) throw new Error(`no font explains the height of ${text}: ${found}`);
    return place;
  };
  const fontOf = ([css, largeCss]) => {
    const { ascent, descent, gap } = metricsOf(css);
    const plain = `${largeCss};letter-spacing:0`;
    return { ascent, descent, gap, space: widthOf(largeCss, ' '), least_tab: leastTab(plain), hyphen: widthOf(plain, '\u2010'), ellipsis: widthOf(plain, '\u2026') };
  };
  return questions.map(({ css, html, largeCss, largeHtml, spans, widths, isMixed, canBeCut, hasNormalHeight }) => {
    const fonts = spans.map(fontOf);
    const large = show(largeCss, largeHtml);
    const elements = [large, ...large.querySelectorAll('span')];
    const nodes = nodesOf(large).map(({ node, parts }) => ({ parts, text: node.data, span: elements.indexOf(node.parentElement),
      advances: parts.map(([from, to]) => milli(rangeOf(node, from, to).getBoundingClientRect().width / enlarged)) }));
    const metrics = [];
    const advances = nodes.map(({ parts, text, span, advances: own }) => {
      const [css] = spans[span];
      const families = css.match(/font-family:([^;]*)/)[1].split(',');
      return parts.map(([from, to], i) => {
        const place = hasNormalHeight && !/^[ \t\r\n]$/.test(text.slice(from, to)) ? fontIn(css, families, text.slice(from, to)) : 0;
        if (place === 0) return [to - from, own[i]];
        const found = metricsOf(css.replace(/font-family:[^;]*/, `font-family:${families[place]}`));
        const key = JSON.stringify([found.ascent, found.descent, found.gap]);
        if (!metrics.includes(key)) metrics.push(key);
        return [to - from, own[i], metrics.indexOf(key) + 1];
      });
    });
    const widest = ['min-content', 'max-content'].map((width) => milli(show(`${css};width:${width}`, html).getBoundingClientRect().width));
    return { fonts, ...(metrics.length > 0 ? { metrics: metrics.map((each) => JSON.parse(each)) } : {}), advances, widest, answers: widths.map((width) => answer(show(`${css};width:${width}px`, html), width, fonts, isMixed, canBeCut)) };
  });

  /** The offset at a point, or null. */
  function placeAt(nodes, x, y) {
    const found = document.caretPositionFromPoint(x, y);
    const place = nodes.find(({ node }) => node === found?.offsetNode);
    // Chromium can put a caret inside of a Devanagari syllable that is one character in UAX 29.
    return place?.parts.some((part) => part.includes(found.offset)) ? place.base + found.offset : null;
  }

  function answer(root, width, fonts, isMixed, canBeCut) {
    const elements = [root, ...root.querySelectorAll('span')];
    const { height } = root.getBoundingClientRect();
    // The first line below the last one that `max-lines` leaves. Those are still there, but don't count.
    const { lineHeight, webkitLineClamp } = getComputedStyle(root);
    const letters = fonts[0].ascent + fonts[0].descent;
    const above = fonts[0].ascent + (lineHeight === 'normal' ? 0 : Math.floor((parseFloat(lineHeight) * 1000 - letters) / 2000) * 1000);
    const end = webkitLineClamp === 'none' ? Infinity : milli(height) + above;
    const lines = [];
    const nodes = nodesOf(root);
    for (const { node, base, parts } of nodes) {
      const { ascent } = fonts[elements.indexOf(node.parentElement)];
      for (const [from, to] of parts) {
        if (node.data.slice(from, to) === '\u00ad') continue;
        const boxes = [...rangeOf(node, from, to).getClientRects()].filter((each) => each.width > 0);
        // Where Chromium cuts a part, what is left of it is there twice. It can cut a Devanagari syllable that is one
        // character in UAX 29, and then only a part of it is.
        const isAgain = boxes.length > 1 && ['left', 'top'].every((each) => Math.abs(boxes.at(-2)[each] - boxes.at(-1)[each]) < 0.1);
        const box = isAgain ? boxes.at(-2) : boxes.at(-1);
        if (!box || milli(box.top) + ascent > end - 40) continue;
        // The space after a soft hyphen that ends a line has the box of the hyphen.
        const { space, hyphen } = fonts[elements.indexOf(node.parentElement)];
        if (node.data.slice(from - 1, to) === '\u00ad ' && Math.abs(milli(box.width) - hyphen) < Math.abs(milli(box.width) - space)) continue;
        const baseline = milli(box.top) + ascent;
        if (lines.length === 0 || Math.abs(lines.at(-1).baseline - baseline) > 40) lines.push({ from: base + from, left: box.left, right: box.right, baseline });
        const line = lines.at(-1);
        line.left = Math.min(line.left, box.left);
        line.right = Math.max(line.right, box.right);
        if (isAgain && Math.abs(boxes.at(-1).width - box.width) < 0.1) line.cut = Math.max(line.cut ?? 0, box.right);
      }
    }
    /** The line, the left and the width of what is selected. Parts that touch are one. */
    const selectedIn = (from, to) => {
      const boxes = nodes.flatMap(({ node, base }) => {
        const [start, end] = [from, to].map((at) => Math.min(Math.max(at - base, 0), node.data.length));
        const { ascent } = fonts[elements.indexOf(node.parentElement)];
        return start === end ? [] : [...rangeOf(node, start, end).getClientRects()].filter((box) => box.width > 0)
          .map((box) => ({ line: lines.findIndex(({ baseline }) => Math.abs(baseline - milli(box.top) - ascent) < 500), left: box.left, right: box.right }));
      });
      boxes.sort((a, b) => a.line - b.line || a.left - b.left);
      const parts = [];
      for (const box of boxes) {
        const last = parts.at(-1);
        if (last && last.line === box.line && box.left - last.right < 0.04) last.right = Math.max(last.right, box.right);
        else parts.push({ ...box });
      }
      return parts.map(({ line, left, right }) => [line, milli(left), milli(right - left)]);
    };
    // Where the letters of a line reach into another one, Chromium takes the one that is drawn last.
    const isApart = elements.length === 1 && (lineHeight === 'normal' || parseFloat(lineHeight) * 1000 >= fonts[0].ascent + fonts[0].descent);
    // Where white space sticks out of a line, Chromium does not look for the part from left to right.
    const { whiteSpace } = getComputedStyle(root);
    const isOdd = isMixed && whiteSpace === 'pre-wrap';
    // The spaces of `break-spaces` at the end of a wrapped line have no fixed side in Chromium: it depends on what
    // the next line starts with.
    const isTurning = isMixed && whiteSpace === 'break-spaces' && lines.length > 1;
    const points = !isApart || isTurning || canBeCut ? [] : lines.slice(0, 3).filter((_, i) => !isOdd || i + 1 === lines.length).flatMap(({ baseline }, i) => [0.13, 0.48, 0.91].map((part) => {
      const [x, y] = [Math.round((width * part + i) * 10) / 10, Math.round(baseline / 1000) - 2];
      // Not where the nearest place changes, because Chromium rounds the ends of parts to whole px.
      const [at, before, after] = [x, x - 0.7, x + 0.7].map((each) => placeAt(nodes, each, y));
      return at !== null && at === before && at === after ? [x, y, at] : null;
    })).filter(Boolean);
    // Parts of the text, and in a text from right to left each character.
    const content = nodes.map(({ node }) => node.data).join('');
    const all = nodes.flatMap(({ base, parts }) => parts.map(([from, to]) => [base + from, base + to]));
    // The order of several spaces that stick out is the other way around in Chromium.
    const isBetweenSpaces = (at) => /^[ \t]{2}$/.test(content.slice(Math.max(at - 1, 0), at + 1));
    const isUnclear = ([from, to]) => isTurning || (isOdd && (isBetweenSpaces(from) || isBetweenSpaces(to))) ||
      // The box of a character near a soft hyphen can have the hyphen too.
      /\u00ad/.test(isMixed ? content : content.slice(Math.max(from - 1, 0), from + 1));
    const wanted = [[0.2, 0.6], [0.35, 0.9]].map((ends) => ends.map((part) => all[Math.floor(part * all.length)]?.[0] ?? 0)).concat(isMixed ? all : []).slice(0, canBeCut ? 0 : undefined)
      .filter((ends) => !isUnclear(ends));
    const ranges = wanted.map(([from, to]) => [from, to, selectedIn(from, to)]).filter(([,, found]) => found.length > 0);
    return { width, height: milli(height), ranges, lines: lines.map(({ from, left, right, baseline, cut }) => [from, milli(left), milli(right - left), baseline, ...(cut ? [milli(cut)] : [])]), points };
  }
}

/** The page that asks all cases, and then has the answers as its text. */
function pageOf(cases, urlOf) {
  const faces = FONTS.map(([name, font,, more = '']) => `@font-face { font-family: ${name}; src: url("${urlOf(font)}"); ${more} }`).join('\n');
  const questions = JSON.stringify(cases.map(questionOf)).replace(/</g, '\\u003c');
  return `<!doctype html><meta charset="utf-8"><style>
${faces}
body { margin: 0 }
</style><body><div id="host"></div><script>
${ask}
const answer = (value) => { document.body.textContent = 'answers:' + encodeURIComponent(JSON.stringify(value)) + ':end'; };
Promise.all(${JSON.stringify(FONTS.map(([name]) => `20px ${name}`))}.map((font) => document.fonts.load(font)))
  .then((fonts) => answer(fonts.every(({ length }) => length === 1) ? ask(${questions}, ${ENLARGED}) : 'a font is missing'))
  .catch((error) => answer(String(error.stack)));
</script>`;
}

/** The answers for each case, in the order of `questionOf`. */
export function askChromium(executable, cases) {
  checkFonts();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'text-chromium-'));
  try {
    const file = path.join(dir, 'page.html');
    fs.writeFileSync(file, pageOf(cases, (font) => pathToFileURL(font).href));
    const html = execFileSync(executable, [
      '--headless', '--no-sandbox', '--disable-gpu', '--no-first-run', '--allow-file-access-from-files',
      `--user-data-dir=${path.join(dir, 'profile')}`, '--virtual-time-budget=10000', '--dump-dom', pathToFileURL(file).href,
    ], { encoding: 'utf8', timeout: 55_000, maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] });
    const match = html.match(/answers:([^\s']*(?:'[^\s]*)*):end/);
    if (!match) throw new Error('Chromium gave no answers');
    const answers = JSON.parse(decodeURIComponent(match[1]));
    if (typeof answers === 'string') throw new Error(`Chromium failed: ${answers}`);
    return answers;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
  }
}

/** One line for each text, so that a change is easy to read. */
const format = ({ browser, questions, texts }) => `{
  "browser": ${JSON.stringify(browser)},
  "questions": ${JSON.stringify(questions)},
  "texts": [
${texts.map((text) => `    ${JSON.stringify(text)}`).join(',\n')}
  ]
}
`;

function main() {
  const [executable, ...rest] = process.argv.slice(2);
  if (executable === undefined || executable.startsWith('--') || rest.some((arg) => arg !== '--check')) {
    console.error('Usage: node scripts/text-chromium.mjs CHROMIUM [--check]');
    process.exit(2);
  }
  const browser = execFileSync(executable, ['--version'], { encoding: 'utf8' }).trim();
  const major = (name) => /(\d+)\./.exec(name)?.[1];
  if (rest.includes('--check') && major(browser) !== major(loadRecord().browser)) {
    // Chromium 161 has another least width for a tab, for example.
    console.error(`FAIL: the record is from ${loadRecord().browser}, and this is ${browser}. Compare it with scripts/compare-text.mjs --chromium`);
    process.exit(1);
  }
  const cases = recordedCases();
  const answers = askChromium(executable, cases);
  const record = { browser, questions: questionsHash(cases), texts: cases.map((test, i) => ({ ...test, ...answers[i] })) };
  if (!rest.includes('--check')) {
    fs.writeFileSync(path.join(REPO_ROOT, RECORD_PATH), format(record));
    console.log(`ok: recorded ${cases.length} texts from ${browser}`);
    return;
  }
  const recorded = loadRecord();
  if (recorded.questions !== record.questions) {
    console.error('FAIL: the page asks something else than for the record; run scripts/text-chromium.mjs');
    process.exitCode = 1;
    return;
  }
  const wrong = record.texts.filter((text, i) => JSON.stringify(text) !== JSON.stringify(recorded.texts[i]));
  if (wrong.length > 0 || recorded.texts.length !== cases.length) {
    console.error(`FAIL: ${browser} and the record of ${recorded.browser} disagree on ${wrong.map(({ name }) => name).join(', ')}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${browser} agrees with the record of ${recorded.browser} on ${cases.length} texts`);
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) main();
