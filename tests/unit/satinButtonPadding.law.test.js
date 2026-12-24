/**
 * LAW (2026-12-18): a satin key has its padding unless its caller says otherwise.
 *
 * Tailwind's base reset is `button { padding: 0 }` (0,0,1). The primitive wrote
 * its padding inside :where() (0,0,0), so the reset always won and every
 * SatinButton and SatinChip without a padding class of its own rendered flush
 * against its edge. The rule that applies the padding must therefore tie the
 * reset and come later, and must still lose to any single class.
 * docs/changelog/2026-12-18-satin-button-padding.md
 *
 * The same reset also makes a button inherit the page's font size, weight,
 * line height and colour, so a key without a text class showed 16px regular
 * words. The second half pins those four the same way.
 * docs/changelog/2026-12-18-satin-key-text.md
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

const TEXT = { 'font-size': '--cmd-satin-size', 'font-weight': '--cmd-satin-weight', 'line-height': '--cmd-satin-leading', color: '--cmd-satin-ink' };
const isKey = (selector) => /\.cmd-satin-(btn|chip)\b/.test(selector);
/** The last value `prop` gets from exactly this selector. */
function named(selector, prop) {
  let value;
  primitives.walkDecls(prop, (d) => { if (d.parent.selector === selector) value = d.value; });
  return value;
}

describe('satin key words', () => {
  it('the reset that makes a button inherit the page words is still an element rule, as the fix assumes', async () => {
    const { root } = await postcss([tailwind({ content: [{ raw: '' }] })]).process('@tailwind base;', { from: undefined });
    for (const prop of Object.keys(TEXT)) {
      const resets = [];
      root.walkDecls(prop, (d) => { if (/^(inherit|100%)$/.test(d.value) && d.parent.selectors?.includes('button')) resets.push(d.value); });
      expect(resets.length, prop).toBeGreaterThan(0);
    }
  });

  it.each(Object.entries(TEXT))('a rule that ties the reset applies %s from %s to keys and chips', (prop, name) => {
    const applied = [];
    primitives.walkDecls(prop, (d) => { if (d.value === `var(${name})`) applied.push(...d.parent.selectors); });
    expect(applied).toContain('button:where(.cmd-satin-btn, .cmd-satin-chip)');
    expect(specificity('button:where(.cmd-satin-btn, .cmd-satin-chip)')).toEqual([0, 1]);
    // The reset takes a link's colour too.
    if (prop === 'color') expect(applied).toContain('a:where(.cmd-satin-btn, .cmd-satin-chip)');
  });

  it('a size or variant names its words; none writes them where the reset wins', () => {
    primitives.walkDecls((d) => {
      const selectors = d.parent.selectors || [];
      if (!(d.prop in TEXT) || !selectors.some(isKey)) return;
      for (const selector of selectors) {
        if (specificity(selector).join() === '0,0') expect(d.value, `${selector} { ${d.prop} }`).toBe(`var(${TEXT[d.prop]})`);
      }
    });
  });

  it('only a lit key outranks a caller for size, weight, leading or colour', () => {
    // The cobalt and garnet materials own their weight, and a lit key its white words.
    const strong = [];
    primitives.walkDecls((d) => {
      if (!(d.prop in TEXT)) return;
      for (const selector of d.parent.selectors || []) if (isKey(selector) && specificity(selector)[0] > 0) strong.push(`${d.prop} ${selector}`);
    });
    expect(strong.filter((s) => !/^color .*(\[aria-pressed="true"\]|\.cmd-satin-badge)/.test(s))).toEqual([
      'font-weight .cmd-satin-btn[data-variant="primary"]', 'font-weight .cmd-satin-btn[data-variant="danger"]',
    ]);
  });

  it('the sizes are the ones the standard documents', () => {
    const sizes = {
      sm: named(':where(.cmd-satin-btn[data-size="sm"])', '--cmd-satin-size'), md: named(':where(.cmd-satin-btn)', '--cmd-satin-size'),
      lg: named(':where(.cmd-satin-btn[data-size="lg"])', '--cmd-satin-size'), chip: named(':where(.cmd-satin-chip)', '--cmd-satin-size'),
    };
    expect(sizes).toEqual({ sm: '.8125rem', md: '.875rem', lg: '1rem', chip: '.8125rem' });
    for (const base of [':where(.cmd-satin-btn)', ':where(.cmd-satin-chip)']) {
      expect(named(base, '--cmd-satin-weight'), base).toBe('600');
      expect(named(base, '--cmd-satin-leading'), base).toBe('1.2');
      expect(named(base, '--cmd-satin-ink'), base).toMatch(/^var\(--sd-(text|silver), #/);
    }
    const standard = read('docs/design/COMMANDER-SATIN-STANDARD.md');
    expect(standard).toContain('`sm` 13px, `md` 14px, `lg` 16px, chips 13px');
  });

  it('on a phone every key and chip is at least 44px tall unless its caller says otherwise', () => {
    const tall = [];
    primitives.walkDecls('min-height', (d) => {
      if (d.value === '44px' && d.parent.parent.type === 'atrule' && d.parent.parent.params === '(max-width: 639px)') tall.push(d.parent.selector);
    });
    expect(tall).toEqual(expect.arrayContaining([':where(.cmd-satin-btn)', ':where(.cmd-satin-btn[data-size="sm"])', ':where(.cmd-satin-chip)']));
  });

  it('no key on a staff page or a phone page sets a height under 44px without a wider screen in front of it', () => {
    // Screens that are never a phone, whose own fixed layout sizes the keys.
    const DEVICE = [
      [/^pages\/commander\/displays\/(?!index|l-bar)|displays\/(SplitClockDisplay|DisplayPreviewBackButton)/, 'TV screens'],
      [/^pages\/commander\/(dealer|tablet)\/|commander\/tablets\/(?!TabletFleetPanels|FleetPairingQrSheetModal|TabletQuickPairModal)/, 'table and dealer tablets'],
      [/^pages\/commander\/(td\/\[tournamentId\]\/clock|tournaments\/\[id\]\/clock-display)\.js$/, 'clock consoles'],
    ];
    const files = execFileSync('git', ['ls-files', 'pages/commander', 'src'], { cwd: ROOT, encoding: 'utf8' }).split('\n')
      .filter((f) => /\.jsx?$/.test(f) && !DEVICE.some(([where]) => where.test(f)));
    const short = [];
    for (const file of files) {
      const src = read(file);
      for (const m of src.matchAll(/<Satin(?:Button|Chip)\b/g)) {
        let i = m.index;
        for (let depth = 0; i < src.length; i += 1) {
          if (src[i] === '{') depth += 1;
          else if (src[i] === '}') depth -= 1;
          else if (src[i] === '>' && depth === 0 && src[i - 1] !== '=') break;
        }
        const tag = src.slice(m.index, i);
        // A 48px wide on and off switch is a drawn control, not a key with words.
        if (/(?<![\w:-])w-12 h-[67](?!\w)/.test(tag)) continue;
        const classes = [...tag.matchAll(/(?<![\w:-])(min-h|h)-(?:\[(\d+)px\]|(\d+)(?![\w./]))/g)]
          .map(([, prop, px, step]) => ({ prop, px: px ? Number(px) : step * 4 }));
        const floor = classes.some((c) => c.prop === 'min-h' && c.px >= 44);
        const low = classes.filter((c) => c.px > 0 && c.px < 44 && !floor);
        const inline = [...tag.matchAll(/\b(?:minHeight|height): *['"]?(\d+)/g)].filter((h) => Number(h[1]) > 0 && Number(h[1]) < 44);
        if (low.length || inline.length) short.push(`${file}:${src.slice(0, m.index).split('\n').length}`);
      }
    }
    expect(short).toEqual([]);
  });
});
