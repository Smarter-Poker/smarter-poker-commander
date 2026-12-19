/**
 * PRINT IS PLAIN BLACK ON WHITE (2026-12-11)
 *
 * Print Station tickets, receipts and reports, and any staff page printed with
 * the browser's Print, must come out black on white: no satin textures,
 * bezels, shadows, text glows or dark faces.
 *
 *  1. The in-app print sheet (styles/commander-print.css) is loaded last and
 *     sits in a cascade layer, so its !important resets outrank the satin
 *     skin's own !important rules whatever their specificity.
 *  2. The staff-relief sheet paints only on screen.
 *  3. The separate print documents (thermal tickets, receipts, report and
 *     W-2G sheets) carry no shadow, no gradient and no dark fill.
 *
 * Verified in Chromium with emulateMedia('print') against the production
 * build: see docs/changelog/2026-12-11-print-plain.md.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const stripComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');

/** Top-level blocks of a stylesheet as [selector, body] pairs. */
function topLevelBlocks(css) {
  const src = stripComments(css);
  const out = [];
  let depth = 0;
  let start = 0;
  let selectorText = '';
  for (let i = 0; i < src.length; i += 1) {
    const c = src[i];
    if (c === '{') {
      if (depth === 0) { selectorText = src.slice(start, i).trim(); start = i + 1; }
      depth += 1;
    } else if (c === '}') {
      depth -= 1;
      if (depth === 0) { out.push([selectorText, src.slice(start, i)]); start = i + 1; }
    } else if (c === ';' && depth === 0) {
      start = i + 1;
    }
  }
  return out;
}

const PAINT = /(background(-image)?\s*:\s*(var\(--sd|url\(|linear-gradient|radial-gradient)|box-shadow\s*:\s*(?!none)|border-image\s*:)/;

/** True when a #rgb / #rrggbb colour is darker than mid-grey. */
function isDarkHex(hex) {
  let h = hex.replace('#', '');
  if (h.length === 3 || h.length === 4) h = h.slice(0, 3).split('').map((c) => c + c).join('');
  h = h.slice(0, 6);
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 128;
}

/** Problems in a print document's CSS (style blocks and inline styles). */
function printProblems(source) {
  const problems = [];
  for (const m of source.matchAll(/(box-shadow|text-shadow)\s*:\s*([^;"'`}]+)/g)) {
    if (!/^none\b/.test(m[2].trim())) problems.push(m[0]);
  }
  for (const m of source.matchAll(/background(?:-color|-image)?\s*:\s*([^;"'`}]+)/g)) {
    const value = m[1].trim();
    if (/gradient|url\(/.test(value)) problems.push(m[0]);
    const hex = value.match(/#[0-9a-f]{3,8}\b/i);
    if (hex && isDarkHex(hex[0])) problems.push(m[0]);
    if (/^(black|navy)\b/i.test(value)) problems.push(m[0]);
  }
  return problems;
}

describe('the in-app print sheet', () => {
  const css = read('styles/commander-print.css');

  it('is a cascade layer around @media print', () => {
    expect(css).toMatch(/@layer commander-print \{\s*@media print \{/);
  });

  it('drops satin textures, bezels, shadows, glows and dark faces with !important', () => {
    for (const decl of [
      'background-color: transparent !important;',
      'background-image: none !important;',
      'border-image: none !important;',
      'box-shadow: none !important;',
      'text-shadow: none !important;',
      'filter: none !important;',
      'color: #000 !important;',
      '-webkit-text-fill-color: currentColor !important;',
      'transition: none !important;',
    ]) {
      expect(css).toContain(decl);
    }
    expect(css).toMatch(/\.cmd-sd \*,\s*\.cmd-sd \*::before,\s*\.cmd-sd \*::after \{/);
    expect(css).toMatch(/html,\s*body,\s*\.cmd-sd \{\s*background: #fff !important;\s*color: #000 !important;/);
  });

  it('leaves the screen chrome off the paper', () => {
    for (const sel of [
      '.cmd-sd-header-wrap',
      '[data-cobalt-global-header]',
      '[data-artwork="approved-global-header"]',
      '[aria-label="Mobile Commander Navigation"]',
      '[data-power-host]',
      '[data-page-help]',
    ]) {
      expect(css).toContain(sel);
    }
    expect(css).toMatch(/\[data-page-help\] \{\s*display: none !important;/);
  });

  it('collapses Cashier Station 3D artwork, interactive chrome and scroll clipping so multi-page Transaction Logs print black on white', () => {
    for (const hiddenSel of [
      '[data-cashier-station] picture',
      'img[src*="/images/commander/cashier-station/"]',
      '[data-cashier-part="hero"] svg',
      '[data-testid="practice-bar"]',
      '[data-testid="cashier-toast"]',
      '[aria-label="Close Cashier Station"]',
      '[data-cashier-part="tool-heading"]',
      '[data-cashier-action]',
      '[data-testid="cashier-log-load-more"]',
    ]) {
      expect(css, `print hides ${hiddenSel}`).toContain(hiddenSel);
    }
    expect(css).toMatch(/\[class\*="divide-y"\] > \*,\s*\[data-cashier-station\],\s*\[data-cashier-station\] \* \{\s*border-color: #999 !important;/);
    expect(css).toMatch(/\[data-cashier-part="hero"\] \{\s*min-height: 0 !important;/);
    expect(css).toContain('grid-template-columns: minmax(0, 1fr) !important;');
    for (const unclipSel of [
      '[data-cashier-station] [class*="max-h-"]',
      '[data-cashier-station] [class*="overflow-"]',
      '[data-cashier-part="transaction-log"]',
    ]) {
      expect(css, `print unclips ${unclipSel}`).toContain(unclipSel);
    }
    expect(css).toContain('max-height: none !important;');
    expect(css).toContain('overflow: visible !important;');
  });

  it('is imported by _app after every satin sheet', () => {
    const app = read('pages/_app.js');
    const imports = [...app.matchAll(/^import '\.\.\/styles\/([^']+\.css)';$/gm)].map((m) => m[1]);
    expect(imports.at(-1)).toBe('commander-print.css');
    for (const sheet of ['smarterdesign.css', 'commander-smarterdesign.css', 'commander-staff-relief.css', 'commander-device-materials.css']) {
      expect(imports.indexOf(sheet)).toBeGreaterThanOrEqual(0);
      expect(imports.indexOf(sheet)).toBeLessThan(imports.indexOf('commander-print.css'));
    }
  });

  it('no other stylesheet declares a cascade layer that could outrank it, except the help key the sheet hides', () => {
    // An earlier-declared layer's !important beats a later layer's. The only
    // one is sd-header-help (the painted "?" skin), and print hides that key.
    for (const sheet of ['globals.css', 'smarterdesign.css', 'commander-smarterdesign.css', 'commander-staff-relief.css', 'commander-device-materials.css', 'single-field-focus.css']) {
      const layers = [...stripComments(read(`styles/${sheet}`)).matchAll(/@layer\s+([\w-]+)/g)].map((m) => m[1]);
      expect(layers.filter((l) => !['base', 'components', 'utilities', 'sd-header-help'].includes(l)), sheet).toEqual([]);
    }
    const helpLayer = stripComments(read('styles/smarterdesign.css')).match(/@layer sd-header-help \{([\s\S]*?)\n\}/)[1];
    expect(helpLayer.match(/^\s*\S[^{]*\{/gm).every((sel) => sel.includes('.sd-header-help'))).toBe(true);
    expect(read('src/components/commander/shared/PageHelp.jsx')).toMatch(/className=\{embedded \? 'sd-header-help'[^}]*\}[\s\S]{0,400}data-page-help=""/);
  });
});

// Device materials also carry a few unconditional staff-page rules (the TV hub
// summary); the print layer above resets those like the rest of the skin.
describe('staff-relief materials paint only on screen', () => {
  for (const sheet of ['styles/commander-staff-relief.css']) {
    it(sheet, () => {
      const offScreen = topLevelBlocks(read(sheet))
        .filter(([selectorText]) => !/^@media screen\b/.test(selectorText))
        .filter(([selectorText]) => !/^@media \(forced-colors: active\)/.test(selectorText))
        .filter(([, body]) => PAINT.test(body))
        .map(([selectorText]) => selectorText);
      expect(offScreen).toEqual([]);
    });
  }
});

describe('print documents are black on white', () => {
  const printStation = read('pages/commander/print-station.js');
  const stationTemplates = printStation.slice(
    printStation.indexOf('const THERMAL_80MM_CSS'),
    printStation.indexOf('export default function PrintStation'),
  );
  const cashier = read('src/components/commander/cashier/cashierUtils.js');
  const thermal = cashier.slice(
    cashier.indexOf('export function buildThermalReceiptHtml'),
    cashier.indexOf('export function printThermalReceipt'),
  );

  const documents = {
    'print-station thermal tickets': stationTemplates,
    'receiptTemplates (seat cards, buy-in, payout, results, reconciliation, bag tags)': read('src/lib/commander/receiptTemplates.js'),
    'reportExport (printed reports, W-2G)': read('src/lib/commander/reportExport.js'),
    'cashier thermal receipt': thermal,
  };

  it('the slices were found', () => {
    expect(stationTemplates).toContain('@page { margin: 0; size: 80mm auto; }');
    expect(stationTemplates.length).toBeGreaterThan(2000);
    expect(thermal).toContain('<style>');
  });

  for (const [name, source] of Object.entries(documents)) {
    it(name, () => {
      expect(printProblems(source)).toEqual([]);
    });
  }

  it('the checker itself refuses shadows, gradients and dark fills', () => {
    expect(printProblems('.a { box-shadow: 0 1px 2px #000; }')).toHaveLength(1);
    expect(printProblems('.a { background: linear-gradient(#fff, #000); }').length).toBeGreaterThan(0);
    expect(printProblems('.a { background: #0A1829; }')).toHaveLength(1);
    expect(printProblems('<div style="background:#111;color:#fff">')).toHaveLength(1);
    expect(printProblems('.a { background: #fff; box-shadow: none; } .b { background: #F3F4F6; }')).toEqual([]);
  });
});
