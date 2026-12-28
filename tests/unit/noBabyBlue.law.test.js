/**
 * NO UNAUTHORIZED BABY BLUE IN CLUB COMMANDER (2026-12-12, owner direction)
 *
 * Every unauthorized baby blue / sky / cyan / ice blue across all Club Commander
 * pages, sub-pages, components, stylesheets and vendored shared files must use
 * the approved Add Player blue (#1054AE) for fills/borders/accents and frost
 * (#F2F7FF) for legible text on dark surfaces.
 *
 * Excluded: World Hub's approved global header skin (approvedHeaderSkin.js) and
 * legacy header rules in CommanderLayout.jsx.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = join(__dirname, '..', '..');

const BANNED_BABY_BLUE = /#(?:3A8FC0|86DAFF|22D3EE|38BDF8|5AA9FF|1981EC|60A5FA|93C5FD|7DD3FC|00D4FF|06B6D4|3B82F6|56BDFF|4AC8FF|3AAEF2|52C9FF|00AEFF|0EA5E9|0284C7|65D6FF|9EE3FF|A6E3FF|94DEFF|83D4FF|40C7FF|8FCFFF|A8DEFB|B4DFF4|00B4FF|45CEFF|009CFF|0AB2FF|8BDFFF|44CAFF|39C4FF|009FF3|18B8FF|7ED3FF|9EE4FF|80DFFF|72B9F4|3AA5FF|9FE2FF|49B1FF|2B97FF|1E8FFF|3D93E0|BFE6FF|79DCFF|74D6FF|8BDEFF|79D4FF|2387C3|9BDCFF|1F8FFF|8CEFFF|82F1FF|7CC4FF|168EFF|69E7FC|129ED2|67E8F9|0EA5C6|5BBCFF|45ADFF|9BE8FF|9BD8FF|B5E8FF|9CCBFF)(?![0-9A-F])|rgba?\(\s*(?:34,\s*211,\s*238|90,\s*169,\s*255|134,\s*218,\s*255|25,\s*129,\s*236|56,\s*189,\s*248|58,\s*143,\s*192|0,\s*212,\s*255|105,\s*231,\s*252|103,\s*232,\s*249|18,\s*158,\s*210)\b|\b(?:bg|text|border|from|to|via|ring)-(?:cyan|sky)-\d{2,3}\b/i;

function hexToHsl(hex) {
  const h = hex.replace('#', '');
  const r = parseInt(h.slice(0, 2), 16) / 255;
  const g = parseInt(h.slice(2, 4), 16) / 255;
  const b = parseInt(h.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let hue = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) hue = ((g - b) / d + (g < b ? 6 : 0)) * 60;
    else if (max === g) hue = ((b - r) / d + 2) * 60;
    else hue = ((r - g) / d + 4) * 60;
  }
  return { h: hue, s: s * 100, l: l * 100 };
}

function hasCyanOrBabyBlueHex(line) {
  const re = /#([0-9a-fA-F]{6})\b/g;
  let m;
  while ((m = re.exec(line))) {
    const { h, s, l } = hexToHsl(m[1]);
    if (h >= 175 && h <= 212 && s >= 65 && l >= 42 && l <= 86) return true;
  }
  return false;
}

// public/ holds hand-written static assets the browser loads as-is (the
// service worker's offline page, boot scripts, the TV failover page). They are
// scanned too (2026-12-28, Phase 6 P6-03: public/sw.js carried #1981EC in its
// offline page). Vendor-copied OCR/barcode bundles (tesseract, zxing, wasm) are
// third-party build output copied at prebuild and are not ours to recolour.
const PUBLIC_SKIP_DIRS = new Set(['public/tesseract', 'public/zxing']);
const PUBLIC_EXT = /\.(jsx?|mjs|css|html|svg)$/;

const SKIP_FILES = new Set([
  'src/components/commander/shared/approvedHeaderSkin.js',
  'src/components/commander/shared/ApprovedWorldHubHeader.jsx',
  'styles/approved-global-header.css',
]);

function scan(dir, out = [], ext = /\.(jsx?|tsx?|css|mjs)$/) {
  for (const name of readdirSync(join(ROOT, dir))) {
    if (name === 'node_modules' || name === '.next' || name === '.git') continue;
    const rel = join(dir, name);
    const full = join(ROOT, rel);
    if (statSync(full).isDirectory()) {
      if (PUBLIC_SKIP_DIRS.has(rel) || /wasm/i.test(name)) continue;
      scan(rel, out, ext);
    } else if (ext.test(name) && !/\.wasm/i.test(name) && !SKIP_FILES.has(rel)) {
      readFileSync(full, 'utf8').split('\n').forEach((line, idx) => {
        if (/cmd-approved-header|cmd-clubbuttons|approved-global-header|sp-header-/.test(line)) return;
        if (rel === 'vendor/commander-shared/src/components/commander/shared/CommanderLayout.jsx' && /outline:\s*3px solid #20a9ff/i.test(line)) return;
        if (/^\s*\*\s*@param\b/.test(line)) return;
        if (BANNED_BABY_BLUE.test(line) || hasCyanOrBabyBlueHex(line)) out.push(`${rel}:${idx + 1}: ${line.trim().slice(0, 100)}`);
      });
    }
  }
  return out;
}

describe('no unauthorized baby blue in Club Commander', () => {
  it('pages/, src/, styles/, public/ and vendor/commander-shared/src/ contain zero baby blues', () => {
    const hits = [
      ...scan('pages'),
      ...scan('src'),
      ...scan('styles'),
      ...scan('public', [], PUBLIC_EXT),
      ...scan('vendor/commander-shared/src'),
    ];
    expect(hits, `Unauthorized baby blue remaining:\n${hits.slice(0, 30).join('\n')}`).toEqual([]);
  });

  it('the public/ scan covers the service worker and static pages (not silently skipped)', () => {
    const seen = [];
    const walk = (dir) => {
      for (const name of readdirSync(join(ROOT, dir))) {
        const rel = join(dir, name);
        if (statSync(join(ROOT, rel)).isDirectory()) {
          if (!PUBLIC_SKIP_DIRS.has(rel) && !/wasm/i.test(name)) walk(rel);
        } else if (PUBLIC_EXT.test(name)) seen.push(rel);
      }
    };
    walk('public');
    expect(seen).toContain(join('public', 'sw.js'));
    expect(seen).toContain(join('public', 'tv-failover.html'));
    expect(seen).toContain(join('public', 'images', 'tablet-designs', 'arena-command-table.svg'));
  });
});
