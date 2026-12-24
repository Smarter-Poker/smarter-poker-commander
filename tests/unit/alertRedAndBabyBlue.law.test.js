/**
 * LAW (2026-12-24): two colours that kept coming back by hand.
 *
 * 1. Light words on the alert red #EF4444 read at 3.5 to 3.8 to 1, under the
 *    4.5 that small words need. The stylesheet deepens the class form, but it
 *    cannot reach `style={{ background: '#EF4444' }}`. The exception count on
 *    the Tournament Director page was written that way and failed the
 *    accessibility check (pull request 780, device shard 2 of 4).
 * 2. The baby blues #22D3EE and #5AA9FF are banned in the palette, but the
 *    palette law reads settings pickers only, so six tints stayed on Incidents.
 * docs/changelog/2026-12-18-satin-key-text.md
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

const ROOT = join(__dirname, '../..');
const read = (file) => readFileSync(join(ROOT, file), 'utf8');
const sources = execFileSync('git', ['ls-files', 'pages', 'src'], { cwd: ROOT, encoding: 'utf8' })
  .split('\n').filter((f) => /\.(jsx?|tsx?|css)$/.test(f));
const lineOf = (src, index) => src.slice(0, index).split('\n').length;

function contrast(a, b) {
  const light = (hex) => {
    const [r, g, bl] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [light(a), light(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Inline alert-red faces that carry light words of their own. */
function lightWordsOnAlertRed(src) {
  const found = [];
  for (const m of src.matchAll(/\bbackground(?:Color)?:[^,\n}]*(?<!== )['"]#(EF4444|DC2626)['"]/gi)) {
    let start = m.index;
    for (let depth = 0; start > 0; start -= 1) {
      if (src[start] === '}') depth += 1;
      else if (src[start] === '{' && (depth -= 1) < 0) break;
    }
    let end = m.index;
    for (let depth = 0; end < src.length; end += 1) {
      if (src[end] === '{') depth += 1;
      else if (src[end] === '}' && (depth -= 1) < 0) break;
    }
    const style = src.slice(start, end);
    const tag = src.slice(src.lastIndexOf('<', start), start);
    const words = [...style.matchAll(/\bcolor:[^\n,]*/g)].flatMap(([c]) => c.match(/#[0-9a-f]{3,6}\b/gi) || []);
    if (/\btext-white\b/.test(tag)) words.push('#fff');
    const full = words.map((w) => (w.length === 4 ? `#${[...w.slice(1)].map((c) => c + c).join('')}` : w));
    if (full.some((w) => /^#(f2f7ff|ffffff)$/i.test(w) && contrast(w, `#${m[1]}`) < 4.5)) found.push(lineOf(src, m.index));
  }
  return found;
}

describe('light words on the alert red', () => {
  it('the scan sees the badge that failed, and passes the deeper red with white words', () => {
    expect(lightWordsOnAlertRed("<b style={{ background: ok ? '#132240' : '#EF4444', color: '#F2F7FF' }}>")).toEqual([1]);
    expect(lightWordsOnAlertRed("<b className=\"text-white\" style={{ background: '#EF4444' }}>")).toEqual([1]);
    expect(lightWordsOnAlertRed("<b style={{ background: '#DC2626', color: '#F2F7FF' }}>")).toEqual([1]);
    expect(lightWordsOnAlertRed("<b style={{ background: '#DC2626', color: '#FFFFFF' }}>")).toEqual([]);
    expect(lightWordsOnAlertRed("<i style={{ background: '#EF4444' }} />")).toEqual([]);
  });

  it('no inline style puts them there', () => {
    expect(sources.flatMap((f) => lightWordsOnAlertRed(read(f)).map((line) => `${f}:${line}`))).toEqual([]);
  });

  it('the class form is deepened by the skin, with words that pass on it', () => {
    const rule = read('styles/commander-smarterdesign.css')
      .match(/\.cmd-sd \.bg-\\\[\\#EF4444\\\]:is\(([^{]+)\) \{ background-color: (#[0-9a-f]{6}); color: (#fff); \}/);
    expect(rule).toBeTruthy();
    for (const words of ['.text-white', '.text-\\[\\#FFFFFF\\]', '.text-\\[\\#F2F7FF\\]']) expect(rule[1]).toContain(words);
    expect(contrast(rule[2], '#ffffff')).toBeGreaterThanOrEqual(4.5);
  });
});

describe('baby blue', () => {
  it('neither #22D3EE nor #5AA9FF, in any form, is left in pages or src', () => {
    const banned = /#(?:22D3EE|5AA9FF)|rgba?\(\s*(?:34\s*,\s*211\s*,\s*238|90\s*,\s*169\s*,\s*255)\b/gi;
    expect(sources.flatMap((f) => { const src = read(f); return [...src.matchAll(banned)].map((m) => `${f}:${lineOf(src, m.index)} ${m[0]}`); })).toEqual([]);
  });
});
