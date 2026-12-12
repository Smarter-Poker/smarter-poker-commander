/**
 * NO BABY BLUE LAW (2026-12-11, owner direction).
 *
 * "who authorized the use of baby blue? use the same color blue that is
 * inside this '+add table' button. replace any and all baby blue with that
 * color blue inside the '+add table' button globally inside of club
 * commander."
 *
 * The one blue is the Add Table key face #2D53D3 (key highlight #3B71E5, deep
 * lower face #101D51): src/lib/commander/sdBlue.js, var(--sd-blue, #2d53d3) in
 * CSS. Fills, borders, bars, badges, rings and glows use it. Text and small
 * icons that used to be baby blue use the light text colour #F2F7FF, because
 * #2D53D3 text on the dark staff background fails contrast.
 *
 * This is a STATIC scan of every Commander staff and public screen source. A
 * colour is "baby blue" when its hue is 180-235 degrees with saturation of at
 * least 50% and lightness 45-88% (58-88% above hue 218, so the deep royal
 * blues stay legal), or it is a strong cyan (hue 180-200, saturation 70%+,
 * lightness 40%+). The Add Table key colours themselves are legal. Tailwind's
 * sky/cyan 200-600 and blue 200-500 utilities are banned for the same reason.
 *
 * A colour a venue SAVED (TV clock theme, desk theme, game type, plan) is
 * the venue's: it is read from venue settings and is not in source, so this
 * scan cannot see it and src/lib/commander/sdPalette.js does not rewrite it.
 * The defaults, starter themes and swatches offered in source are ours and
 * are covered here.
 *
 * The ALLOWED list below is the whole set of exclusions, each with a reason.
 * Do not add to it to make a screen pass: use #2D53D3 (fills) or #F2F7FF
 * (text) instead.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync, existsSync } from 'fs';
import { join, relative } from 'path';
import { SD_BLUE, SD_TEXT, isSdBlue, legibleText } from '../../src/lib/commander/sdBlue';

const ROOT = join(__dirname, '..', '..');
const SCAN = [
  'pages/commander',
  'src/components/commander',
  'styles',
  'vendor/commander-shared/src/components/commander',
  'tailwind.config.js',
];

const KEY_COLOURS = new Set(['2d53d3', '3b71e5', '101d51']);

/** Files that ARE the approved global header / masthead artwork (Lane G owns them). */
const ALLOWED_FILES = [
  /(^|\/)GlobalHeader\.jsx$/,
  /(^|\/)StandaloneGlobalHeader\.jsx$/,
  /(^|\/)headerSceneVariants\.js$/,
  /(^|\/)CommanderImageHeader\.jsx$/,
];

/** Lines that may carry a light blue, and why. */
const ALLOWED_LINES = [
  // The shared key-face and bevel materials (cobalt/control/danger keys and
  // their depth highlights) are the approved key artwork, recut in their own
  // change; they are what the Add Table key is drawn with.
  { re: /--sd-(cobalt|control|danger-key|key-depth|row-depth|field-depth|panel-depth)\s*:/, why: 'approved key-face material' },
  // Global header / navigation artwork.
  { re: /data-cobalt-global-header|approved-global-header|cmd-approved-header/, why: 'global header artwork' },
];

/** Rules nested under these selectors are header artwork or World Hub-only surfaces. */
const ALLOWED_BLOCKS = /cmd-approved-header|cmd-clubbuttons/;

function hsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b); const mn = Math.min(r, g, b);
  let h = 0; let s = 0; const l = (mx + mn) / 2;
  if (mx !== mn) {
    const d = mx - mn;
    s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
    if (mx === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
  }
  return [h, s, l];
}

export function isBabyBlue(r, g, b) {
  const hex = [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('');
  if (KEY_COLOURS.has(hex)) return false;
  const [H, S, L] = hsl(r, g, b);
  if (H >= 180 && H <= 200 && S >= 0.7 && L >= 0.4 && L <= 0.88) return true;
  if (H < 180 || H > 235 || S < 0.5 || L > 0.88) return false;
  return H > 218 ? L >= 0.58 : L >= 0.45;
}

const COLOUR_RE = /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![0-9a-zA-Z_])|rgba?\(\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*[, ]\s*(\d{1,3})/g;
const PALETTE_RE = /(?:^|[\s"'`{(:])!?(?:text|bg|border(?:-[trblxy])?|ring|from|to|via|fill|stroke|shadow|outline|divide|accent|placeholder|decoration)-(sky|cyan|blue)-(\d{2,3})(?:\/\d+)?(?![\w-])/g;

function rgbOf(m) {
  if (m.startsWith('#')) {
    let h = m.slice(1);
    if (h.length <= 4) h = h.slice(0, 3).split('').map((c) => c + c).join('');
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }
  const n = m.match(/\d{1,3}/g).map(Number);
  return n.slice(0, 3);
}

function files() {
  const out = [];
  const walk = (p) => {
    if (!existsSync(p)) return;
    if (statSync(p).isFile()) { if (/\.(jsx?|tsx?|mjs|css)$/.test(p)) out.push(p); return; }
    for (const e of readdirSync(p)) if (e !== 'node_modules') walk(join(p, e));
  };
  for (const s of SCAN) walk(join(ROOT, s));
  return out;
}

export function scanSource(rel, src) {
  const hits = [];
  if (ALLOWED_FILES.some((re) => re.test(rel))) return hits;
  let lastSelector = '';
  src.split('\n').forEach((line, i) => {
    if (/\{\s*$/.test(line)) lastSelector = line;
    if (ALLOWED_BLOCKS.test(lastSelector)) return;
    if (ALLOWED_LINES.some((a) => a.re.test(line) && (!a.file || a.file.test(rel)))) return;
    for (const m of line.matchAll(COLOUR_RE)) {
      const [r, g, b] = rgbOf(m[0]);
      if (isBabyBlue(r, g, b)) hits.push(`${rel}:${i + 1}: ${m[0]}`);
    }
    for (const m of line.matchAll(PALETTE_RE)) {
      const n = Number(m[2]);
      const banned = m[1] === 'blue' ? n >= 200 && n <= 500 : n >= 200 && n <= 600;
      if (banned) hits.push(`${rel}:${i + 1}: ${m[0].trim()}`);
    }
  });
  return hits;
}

describe('No baby blue in Club Commander', () => {
  it('the scan sees the Commander screens', () => {
    const list = files();
    expect(list.length).toBeGreaterThan(300);
    expect(list.some((f) => f.endsWith('pages/commander/tables.js'))).toBe(true);
  });

  it('no Commander staff or public screen source uses a baby blue', () => {
    const offenders = files().flatMap((f) => scanSource(relative(ROOT, f).split('\\').join('/'), readFileSync(f, 'utf8')));
    expect(offenders, `Baby blue found. Use #2D53D3 for fills/borders/bars/glows and #F2F7FF for text:\n${offenders.slice(0, 40).join('\n')}`).toEqual([]);
  });

  it('the detector catches the colours the owner saw and spares the Add Table key', () => {
    for (const hex of ['#5AA9FF', '#60A5FA', '#93C5FD', '#7DD3FC', '#38BDF8', '#22D3EE', '#86DAFF', '#4DA3FF', '#1981EC', '#06B6D4', '#3A8FC0']) {
      expect(scanSource('x.js', `a { color: ${hex}; }`), hex).toHaveLength(1);
    }
    expect(scanSource('x.js', 'background: rgb(104, 158, 249);')).toHaveLength(1);
    expect(scanSource('x.js', "className='bg-sky-400 text-cyan-300'")).toHaveLength(2);
    for (const ok of ['#2D53D3', '#3B71E5', '#101D51', '#F2F7FF', '#BDD0E2', '#0C55C0', '#0A1829', '#EF4444']) {
      expect(scanSource('x.js', `a { color: ${ok}; }`), ok).toEqual([]);
    }
  });

  it('the Tables live-table header bar is the Add Table key face, not #5AA9FF', () => {
    const src = readFileSync(join(ROOT, 'pages/commander/tables.js'), 'utf8');
    expect(src).not.toMatch(/#5AA9FF/i);
    expect(src).toContain("'linear-gradient(180deg, #3B71E5 0%, #2D53D3 45%, #101D51 100%)'");
  });

  it('a shared accent turns into legible text, every other colour is kept', () => {
    expect(SD_BLUE).toBe('#2D53D3');
    expect(legibleText('#2D53D3')).toBe(SD_TEXT);
    expect(legibleText('#2d53d344')).toBe(SD_TEXT);
    expect(legibleText('rgba(45, 83, 211, 0.5)')).toBe(SD_TEXT);
    expect(legibleText('#EF4444')).toBe('#EF4444');
    expect(legibleText(undefined)).toBe(undefined);
    expect(isSdBlue('#2D53D3')).toBe(true);
  });

  it('inline-style key faces still recognise the Add Table blue (Add Table keeps its cobalt key)', () => {
    const css = readFileSync(join(ROOT, 'styles/commander-smarterdesign.css'), 'utf8');
    expect(css).toContain('[style*="background:#2D53D3" i]');
    expect(css).toContain('[style*="background: rgb(45, 83, 211)"]');
    expect(css).toContain('.bg-\\[\\#2D53D3\\]');
  });
});
