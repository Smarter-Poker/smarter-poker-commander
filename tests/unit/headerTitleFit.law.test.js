/**
 * MASTHEAD TITLE FIT LAW (2026-12-11)
 *
 * At 390px "Tournament Leaderboards", "Tournament Calendar", "Tournament
 * Manager", "Responsible Gaming", "Leaderboard Builder" and "Tournament
 * Settings" wrapped to two lines while every other masthead held one. The
 * rule now: the title is min(its normal size, 96% of the copy column / its
 * measured width in em), never below 1.05rem, and never truncated. This law
 * pins the wiring (component -> CSS variable -> container query units) and
 * proves, with the stylesheet's own geometry, that every registered title
 * fits on one line at 360, 390 and 430px and keeps its desktop size at 1440.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PAGE_HEADERS } from '../../src/components/commander/shared/pageHeaders.js';
import {
  headerTitleEm,
  HEADER_TITLE_FLOOR_REM,
  HEADER_TITLE_FILL,
} from '../../src/components/commander/shared/headerTitleFit.js';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const css = read('styles/commander-smarterdesign.css');
const REM = 16;
const clamp = (lo, v, hi) => Math.min(hi, Math.max(lo, v));

// Geometry from commander-smarterdesign.css (asserted textually below).
function copyColumn(vw) {
  const wrapPad = clamp(8, 0.02 * vw, 24);
  const header = Math.min(vw - 2 * wrapPad, 1600 - 2 * wrapPad);
  if (vw <= 600) {
    const seal = clamp(49, 0.14 * vw, 75);
    return header - 2 * 12 - seal - 10 - 49;
  }
  const pad = clamp(13, 0.025 * vw, 30);
  const seal = clamp(62, 0.08 * vw, 110);
  const gap = clamp(9, 0.018 * vw, 23);
  return header - 2 * pad - seal - gap - 38;
}
const baseSize = (vw) => (vw <= 600 ? clamp(1.7 * REM, 0.07 * vw, 2.55 * REM) : clamp(1.85 * REM, 0.045 * vw, 3.85 * REM));
const fittedSize = (vw, em) =>
  Math.max(HEADER_TITLE_FLOOR_REM * REM, Math.min(baseSize(vw), (HEADER_TITLE_FILL * copyColumn(vw)) / em));

const TITLES = [...new Set(Object.values(PAGE_HEADERS).flatMap((e) => [e.title, ...Object.keys(e.toolSealByTitle || {})]))];

describe('masthead title fit: wiring', () => {
  it('the header puts the measured width on the h1', () => {
    const header = read('src/components/commander/shared/CommanderImageHeader.jsx');
    expect(header).toMatch(/import \{ headerTitleEm \} from '\.\/headerTitleFit';/);
    expect(header).toMatch(/<h1 className="cmd-sd-header__title" style=\{\{ '--cmd-title-em': headerTitleEm\(title\) \}\}>\{title\}<\/h1>/);
  });

  it('the copy column is the size container and the title steps down from its normal size', () => {
    expect(css).toMatch(/\.cmd-sd-header__copy \{[^}]*padding-right: 38px;[^}]*container-type: inline-size;/);
    expect(css).toMatch(/--cmd-title-size: clamp\(1\.85rem, 4\.5vw, 3\.85rem\);\s*font-size: var\(--cmd-title-size\);/);
    expect(css).toContain('.cmd-sd-header .cmd-sd-header__title { --cmd-title-size: clamp(1.7rem, 7vw, 2.55rem); }');
    expect(css).toContain(
      `font-size: max(${HEADER_TITLE_FLOOR_REM}rem, min(var(--cmd-title-size), calc(${HEADER_TITLE_FILL * 100}cqi / var(--cmd-title-em, 0.01))));`,
    );
    // The mobile block only redefines the normal size; it must not bypass the fit.
    expect(css).not.toMatch(/\.cmd-sd-header \.cmd-sd-header__title \{ font-size: clamp/);
  });

  it('never truncates: wrapping stays allowed and no ellipsis or clipping is added', () => {
    const rule = css.match(/\.cmd-sd-header \.cmd-sd-header__title \{[^}]*\}/)[0];
    expect(rule).toContain('overflow-wrap: anywhere;');
    expect(rule).not.toMatch(/text-overflow|white-space: nowrap|-webkit-line-clamp|overflow: hidden/);
  });

  it('the geometry this law computes with is the stylesheet geometry', () => {
    expect(css).toContain('padding: clamp(8px, 1.6vw, 16px) clamp(8px, 2vw, 24px) clamp(6px, 1vw, 10px);');
    expect(css).toContain('--seal-size: clamp(62px, 8vw, 110px);');
    expect(css).toContain('gap: clamp(9px, 1.8vw, 23px);');
    expect(css).toContain('padding: clamp(13px, 2vw, 23px) clamp(13px, 2.5vw, 30px);');
    expect(css).toContain('.cmd-sd-header.cmd-sd-header { --seal-size: clamp(49px, 14vw, 75px); gap: 10px; padding: 13px 12px; }');
    expect(css).toContain('.cmd-sd-header__copy { padding-right: 49px; }');
    expect(css).toMatch(/letter-spacing: -\.03em;/);
    expect(css).toMatch(/font-family: Arial, sans-serif;\s*font-weight: 700;\s*font-style: italic;/);
  });
});

// Arial Bold advance widths per 1000 em, ASCII 32-126 (Liberation Sans Bold
// and Bold Italic carry the same advances).
const ARIAL_BOLD = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611,
  975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556,
  333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611,
  611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584,
];

describe('masthead title fit: measurement', () => {
  it('the compact width string is Arial Bold to within 0.015em per glyph', () => {
    for (let code = 32; code <= 126; code += 1) {
      const ch = String.fromCharCode(code);
      const measured = headerTitleEm(ch + ch) - headerTitleEm(ch); // one glyph incl. tracking
      expect(Math.abs(measured - (ARIAL_BOLD[code - 32] / 1000 - 0.03)), ch).toBeLessThan(0.015 + 0.01);
    }
  });

  it('measures with Arial Bold advances and the -.03em tracking', () => {
    // "Cashier": C722 a556 s556 h611 i278 e556 r389 = 3.668em, minus 7 x .03
    expect(headerTitleEm('Cashier')).toBeCloseTo(3.46, 2);
    expect(headerTitleEm('Tournament Leaderboards')).toBeCloseTo(11.98, 2);
    expect(headerTitleEm('')).toBeGreaterThan(0);
    // Non-ASCII is measured wide, never as zero.
    expect(headerTitleEm('É')).toBeGreaterThan(headerTitleEm('E'));
  });
});

describe('masthead title fit: every registered title', () => {
  for (const vw of [360, 390, 430]) {
    it(`fits on one line at ${vw}px`, () => {
      const wraps = TITLES.filter((t) => fittedSize(vw, headerTitleEm(t)) * headerTitleEm(t) > copyColumn(vw) * HEADER_TITLE_FILL + 0.01);
      expect(wraps).toEqual([]);
    });
  }

  it('the six titles that used to wrap at 390px now step down instead', () => {
    for (const t of ['Tournament Leaderboards', 'Tournament Calendar', 'Tournament Manager', 'Responsible Gaming', 'Leaderboard Builder', 'Tournament Settings']) {
      expect(TITLES).toContain(t);
      const em = headerTitleEm(t);
      expect(baseSize(390) * em).toBeGreaterThan(copyColumn(390)); // wrapped before
      expect(fittedSize(390, em)).toBeLessThan(baseSize(390));
      expect(fittedSize(390, em)).toBeGreaterThanOrEqual(HEADER_TITLE_FLOOR_REM * REM);
    }
  });

  it('short titles keep their normal size at 390px', () => {
    for (const t of ['Cashier', 'Dashboard', 'Members', 'Staff']) {
      if (!TITLES.includes(t)) continue;
      expect(fittedSize(390, headerTitleEm(t))).toBe(baseSize(390));
    }
  });

  it('desktop keeps its look: every title is at its normal size at 1024 and 1440px', () => {
    for (const vw of [1024, 1440]) {
      const shrunk = TITLES.filter((t) => fittedSize(vw, headerTitleEm(t)) < baseSize(vw));
      expect(shrunk).toEqual([]);
    }
  });
});
