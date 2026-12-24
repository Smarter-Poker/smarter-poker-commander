/**
 * LAW (2026-12-18): a satin key has its padding unless its caller says otherwise.
 *
 * Tailwind's base reset is `button { padding: 0 }` (0,0,1). The primitive wrote
 * its padding inside :where() (0,0,0), so the reset always won and every
 * SatinButton and SatinChip without a padding class of its own rendered flush
 * against its edge. The rule that applies the padding must therefore tie the
 * reset and come later, and must still lose to any single class.
 * docs/changelog/2026-12-18-satin-button-padding.md
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import postcss from 'postcss';
import tailwind from 'tailwindcss';

const ROOT = join(__dirname, '../..');
const read = (file) => readFileSync(join(ROOT, file), 'utf8');
const primitives = postcss.parse(read('styles/commander-satin-primitives.css'));

/** Specificity with :where() worth nothing; enough for the selectors in this sheet. */
function specificity(selector) {
  let s = selector;
  for (let i = s.indexOf(':where('); i >= 0; i = s.indexOf(':where(')) {
    let end = i + 7;
    for (let depth = 1; depth; end += 1) depth += { '(': 1, ')': -1 }[s[end]] || 0;
    s = s.slice(0, i) + s.slice(end);
  }
  const classes = (s.match(/\.[\w-]+|\[[^\]]+\]|:(?!:)[\w-]+/g) || []).length;
  const elements = (s.replace(/\.[\w-]+|\[[^\]]+\]|::?[\w-]+/g, ' ').match(/[a-z][\w-]*/gi) || []).length;
  return [classes, elements];
}

const paddingRules = [];
primitives.walkDecls('padding', (decl) => {
  if (/\.cmd-satin-(btn|chip)\b/.test(decl.parent.selector)) paddingRules.push({ selector: decl.parent.selector, value: decl.value });
});

describe('satin key padding', () => {
  it('the reset that takes the padding away is still an element rule, as the fix assumes', async () => {
    const { root } = await postcss([tailwind({ content: [{ raw: '' }] })]).process('@tailwind base;', { from: undefined });
    const resets = [];
    root.walkDecls('padding', (d) => { if (d.value === '0' && d.parent.selectors?.includes('button')) resets.push(d.parent.selector); });
    expect(resets.length).toBeGreaterThan(0);
  });

  it('a rule that ties the reset applies the padding to keys and chips', () => {
    const applied = paddingRules.find((r) => r.value === 'var(--cmd-satin-pad)' && r.selector.startsWith('button'));
    expect(applied?.selector).toBe('button:where(.cmd-satin-btn, .cmd-satin-chip)');
    expect(specificity(applied.selector)).toEqual([0, 1]);
  });

  it('no padding rule outranks a single class from the caller, and none is hidden below the reset', () => {
    for (const { selector, value } of paddingRules) {
      const [classes, elements] = specificity(selector);
      expect(classes, selector).toBe(0);
      // The (0,0,0) rule serves links and summaries, which the reset leaves alone.
      if (elements === 0) expect([selector, value]).toEqual([':where(.cmd-satin-btn, .cmd-satin-chip)', 'var(--cmd-satin-pad)']);
    }
  });

  it('every size names real side padding, and only a card names none', () => {
    const pads = [];
    primitives.walkDecls('--cmd-satin-pad', (d) => pads.push([d.parent.selector, d.value]));
    expect(pads.length).toBeGreaterThanOrEqual(9);
    for (const [selector, value] of pads) {
      if (selector.includes('"card"')) { expect(value).toBe('0'); continue; }
      expect(parseFloat(value.split(' ')[1]) * 16, `${selector} ${value}`).toBeGreaterThanOrEqual(10);
    }
  });

  it('the primitives load after the Tailwind reset, so the tie goes to them', () => {
    const app = read('pages/_app.js');
    expect(app.indexOf("'../styles/globals.css'")).toBeGreaterThan(-1);
    expect(app.indexOf("'../styles/commander-satin-primitives.css'")).toBeGreaterThan(app.indexOf("'../styles/globals.css'"));
    expect(read('styles/globals.css')).toContain('@tailwind base');
  });

  it('a key fixed to a pixel width in its style says its own padding, so its icon is not squeezed', () => {
    const files = execFileSync('git', ['ls-files', 'pages', 'src'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter((f) => /\.jsx?$/.test(f));
    const squeezed = [];
    let tags = 0;
    for (const file of files) {
      const src = read(file);
      for (const m of src.matchAll(/<Satin(?:Button|Chip)\b/g)) {
        tags += 1;
        let i = m.index;
        for (let depth = 0; i < src.length; i += 1) {
          if (src[i] === '{') depth += 1;
          else if (src[i] === '}') depth -= 1;
          else if (src[i] === '>' && depth === 0 && src[i - 1] !== '=') break;
        }
        const tag = src.slice(m.index, i);
        if (/[{,\s]width: *['"]?\d+(?:px)?['"]?\s*[,}]/.test(tag) && !/padding/.test(tag) && !/className=[^>]*(?<![\w-])p-/.test(tag)) squeezed.push(`${file}:${src.slice(0, m.index).split('\n').length}`);
      }
    }
    expect(tags).toBeGreaterThan(2000);
    expect(squeezed).toEqual([]);
  });
});
