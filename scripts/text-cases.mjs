// The test texts: `text/v1/cases.json`, and texts made at random from a seed.
//
// A case has the style of a text, its content, and the widths to lay it out at. The content is a list of
// strings and spans. A span is a list too: its style, then its content. `line-height` is in px or `normal`.
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT } from './style-contract.mjs';
import { randomFrom } from './random-commits.mjs';

export function loadCases() {
  return JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'text/v1/cases.json'), 'utf8'));
}

const INITIAL = { 'white-space': 'normal', 'text-align': 'left', 'font-size': '16px', 'line-height': '20px', 'letter-spacing': '0px', 'font-family': 'Sans',
  'max-lines': 'none', 'text-overflow': 'clip' };

const readStyle = (style) => Object.fromEntries(style.split(';').filter(Boolean).map((each) => each.split(':')));

/** The style of a case with the initial values of this file. */
export const styleOf = ({ style }) => ({ ...INITIAL, ...readStyle(style) });

/** All spans in order, first the text itself, each with its computed style and the place of its parent. */
export function spansOf(test) {
  const spans = [{ parent: 0, style: styleOf(test) }];
  const visit = (content, parent) => {
    for (const child of content) {
      if (typeof child === 'string') continue;
      spans.push({ parent, style: { ...spans[parent].style, ...readStyle(child[0]) } });
      visit(child.slice(1), spans.length - 1);
    }
  };
  visit(test.content, 0);
  return spans;
}

/** Whether a line can end in an ellipsis. */
export const canBeCut = (test) => styleOf(test)['max-lines'] !== 'none' || styleOf(test)['text-overflow'] === 'ellipsis';

/** Whether the text has parts from right to left. */
export const isRightToLeft = (test) => textsOf(test).some(({ text }) => /[\p{Script=Arabic}\p{Script=Hebrew}]/u.test(text));

/** The strings in order, each with the place of its span. A browser keeps nothing for an empty one. */
export const textsOf = (test) => allTextsOf(test).filter(({ text }) => text !== '');

function allTextsOf(test) {
  const texts = [];
  let count = 1;
  const visit = (content, span) => {
    for (const child of content) {
      if (typeof child === 'string') texts.push({ span, text: child });
      else visit(child.slice(1), count++);
    }
  };
  visit(test.content, 0);
  return texts;
}

const escapeHtml = (text) => text.replace(/[&<>\r]/g, (char) => `&#${char.codePointAt(0)};`);

/** The content as HTML. The style of each span is written by `cssOf`. */
export function htmlOf(test, cssOf) {
  const spans = spansOf(test);
  let count = 1;
  const visit = (content) => content.map((child) => {
    if (typeof child === 'string') return escapeHtml(child);
    const css = cssOf(spans[count++].style);
    return `<span style="${css}">${visit(child.slice(1))}</span>`;
  }).join('');
  return visit(test.content);
}

const milli = (px) => Math.round(parseFloat(px) * 1000);
const escapeText = (text) => text.replace(/\\/g, '\\s').replace(/\n/g, '\\n').replace(/\t/g, '\\t').replace(/\r/g, '\\r');

/** A case as pkg/text_check reads it, with what a browser or a shaper measured. */
export function encodeCase(test, { fonts, metrics = [], advances }, answers) {
  const style = styleOf(test);
  const lines = [[style['white-space'], style['text-align'], style['max-lines'] === 'none' ? 0 : style['max-lines'], style['text-overflow']]];
  spansOf(test).forEach(({ parent, style: own }, i) => {
    const lineHeight = own['line-height'] === 'normal' ? -1 : milli(own['line-height']);
    const { ascent, descent, gap, space, least_tab, hyphen, ellipsis } = fonts[i];
    lines.push(['span', parent, ascent, descent, gap, lineHeight, space, least_tab, hyphen, ellipsis]);
  });
  for (const each of metrics) lines.push(['metrics', ...each]);
  let measured = 0;
  for (const { span, text } of allTextsOf(test)) {
    lines.push(['text', span, escapeText(text), text === '' ? '' : advances[measured++].map((pair) => pair.join()).join(' ')]);
  }
  for (const { width, points = [], ranges = [] } of answers) {
    lines.push(['width', milli(width)]);
    for (const [x, y] of points) lines.push(['point', milli(x), milli(y)]);
    for (const [from, to] of ranges) lines.push(['range', from, to]);
  }
  return `${lines.map((fields) => fields.join('\t')).join('\n')}\n\n`;
}

// --- Random texts ----------------------------------------------------------------------------

const WORDS = {
  latin: ['a', 'on', 'the', 'office', 'waffle', 'naïve', 'co-op', 'and/or', 'e\u0301te\u0301', 'https://example.org/a/b?c=d&e=f', '3.14',
    '-1', 'x-2', '(see', 'below)', '“quoted”', 'it’s', 'end.', 'what?!', '$5', '50%', 'soft\u00adhy\u00adphen', 'no\u00a0break', '[1]', 'f(x)', 'a—b', '1–2',
    'zero\u200bwidth', 'don\u2060t'],
  cjk: ['日本語', '「引用」', 'テスト。', '中文，文字', '한국어', '문장', 'カッコ（注）', '一二三', 'ちょっと', '100円', '…', '東京・大阪'],
  arabic: ['مرحبا', 'بالعالم', 'العربية', 'كِتَاب', '١٢٣', 'نعم،'],
  hebrew: ['שלום', 'עולם', 'עִבְרִית', 'צה״ל', 'בית־ספר'],
  devanagari: ['नमस्ते', 'दुनिया', 'क्षत्रिय', 'हिन्दी', 'भाषा।'],
  emoji: ['👋🏽', '👨‍👩‍👧‍👦', '🇺🇸🇩🇪', '❤️', '🎉', '1️⃣'],
};
const SCRIPTS = Object.keys(WORDS);
const SIZES = ['12px', '16px', '16px', '20px', '29.5px'];
const LINE_HEIGHTS = ['8px', '16px', '20px', '24px', '33.3px'];
const SPACINGS = ['0px', '0px', '1px', '-0.5px', '2.4px'];

/** A text made from a seed. */
export function randomCase(seed) {
  const random = randomFrom(seed);
  const whiteSpace = random.pick(['normal', 'normal', 'normal', 'pre-wrap', 'pre-wrap', 'pre-line', 'break-spaces', 'nowrap', 'pre']);
  const isPlain = random.chance(0.4);
  const scripts = isPlain ? ['latin'] : [random.pick(SCRIPTS), random.pick(SCRIPTS), 'latin'];
  const align = random.pick(['left', 'left', 'center', 'right']);
  // Chromium moves a line whose white space with a tab sticks out of the space. Firefox and the draft don't.
  const tabs = align === 'left' || whiteSpace !== 'pre-wrap' ? ['\t', ' \t'] : [];
  const separator = () => (random.chance(0.75) ? ' ' : random.pick(['', '  ', '\n', ' \n ', '-', '   ', ...tabs]));
  const words = (count) => Array.from({ length: count }, () => random.pick(WORDS[random.pick(scripts)]) + separator()).join('');
  const spanStyle = () => [
    ...(random.chance(0.6) ? [`font-size:${random.pick(SIZES)}`] : []),
    ...(random.chance(0.4) ? [`line-height:${random.pick(LINE_HEIGHTS)}`] : []),
    ...(random.chance(0.2) ? [`letter-spacing:${random.pick(SPACINGS)}`] : []),
    ...(random.chance(0.2) ? ['font-family:Mono'] : []),
  ].join(';');
  const content = [words(1 + random.below(8))];
  while (random.chance(0.45) && content.length < 7) {
    const span = [spanStyle(), words(1 + random.below(3))];
    if (random.chance(0.2)) span.push([spanStyle(), words(1)]);
    content.push(span, words(1 + random.below(4)));
  }
  const own = spanStyle();
  const widths = Array.from({ length: 3 }, () => random.pick([20, 60, 100, 150, 220, 300]) + random.below(100) / 4 + 0.1);
  const cuts = [
    ...(random.chance(0.25) ? [`max-lines:${1 + random.below(4)}`] : []),
    ...(random.chance(0.25) ? ['text-overflow:ellipsis'] : []),
  ];
  const lineHeight = random.chance(0.35) ? ['line-height:normal'] : [];
  const style = [`white-space:${whiteSpace}`, `text-align:${align}`, own, ...cuts, ...lineHeight].filter(Boolean).join(';');
  // Chromium does not say where the letters are beside a soft hyphen in a line that it cuts.
  const kept = cuts.length === 0 ? content : JSON.parse(JSON.stringify(content).replaceAll('\u00ad', ''));
  return { style, content: kept, widths };
}
