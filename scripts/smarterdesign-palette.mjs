#!/usr/bin/env node
/**
 * #SMARTERDESIGN palette migration for Club Commander (2026-11-27).
 *
 * Dan: "CLUB COMMANDER NEEDS THE SAME #SMARTERDESIGN UPGRADE TO EVERY SINGLE
 * PAGE, SUBPAGE, BUTTON AND EVERYTHING ELSE". Commander was built on the
 * Facebook dark palette (#18191A / #242526 / #3A3B3C, accent #1877F2) and used
 * amber and purple text that #SMARTERDESIGN prohibits (docs/SMARTERDESIGN.md in
 * World Hub: never yellow, gold, amber, purple, violet, lavender, pink or
 * magenta). This script moves every colour at its source to the
 * #SMARTERDESIGN tokens (styles/smarterdesign.css): ink #040D18, surface
 * #0A1829, line #445E77, text #F2F7FF, silver #BDD0E2, ice #86DAFF, cobalt.
 *
 * It is deterministic and idempotent, and runs unchanged on both
 * smarter-poker-commander and commander-shared, so vendored files that were
 * identical to upstream stay identical (the vendor-upstream ratchet).
 *
 * Usage: node scripts/smarterdesign-palette.mjs <dir> [<dir> ...]
 *        node scripts/smarterdesign-palette.mjs --check <dir> ...  (exit 1 if anything would change)
 */
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';

// key = old hex (upper). Value: per Tailwind prefix family, or `all`.
// `other` covers inline styles, JS constants, SVG fills and anything not
// written as a Tailwind arbitrary class.
const MAP = {
  '18191A': { all: '040D18' },
  '242526': { all: '0A1829' },
  '2D2E30': { all: '0F2236' },
  '3A3B3C': { bg: '132A42', border: '445E77', text: '7F97B0', other: '2A4560' },
  '4A4B4C': { bg: '1B3753', border: '5A7590', text: '8FA6BE', other: '3A5873' },
  '4E4F50': { bg: '1B3753', border: '5A7590', text: '8FA6BE', other: '3A5873' },
  'E4E6EB': { all: 'F2F7FF' },
  'B0B3B8': { all: 'BDD0E2' },
  '8A8D91': { all: '9FB3C8' },
  '64748B': { all: '9FB3C8' },
  '6A6B6D': { all: '93A9C0' },
  '94A3B8': { all: 'A9BDD1' },
  '4A5E78': { text: '8FA6BE', other: '445E77' },
  '1877F2': { bg: '1054AE', text: 'F2F7FF', other: '1054AE' },
  '1664D9': { all: '0A4AA8' },
  '1565D8': { all: '0A4AA8' },
  // Prohibited hues -> approved Add Player royal blue (#1054AE) for fills/borders and frost (#F2F7FF) for text.
  'F59E0B': { text: 'F2F7FF', other: '1054AE' },
  'F5A623': { text: 'F2F7FF', other: '1054AE' },
  'FBBF24': { text: 'F2F7FF', other: '1054AE' },
  'FCD34D': { text: 'F2F7FF', other: '1054AE' },
  'F6C760': { text: 'F2F7FF', other: '1054AE' },
  'F5B942': { text: 'F2F7FF', other: '1054AE' },
  'FFD700': { text: 'F2F7FF', other: '1054AE' },
  'EAB308': { text: 'F2F7FF', other: '1054AE' },
  'FACC15': { text: 'F2F7FF', other: '1054AE' },
  'F7B500': { text: 'F2F7FF', other: '1054AE' },
  'D97706': { text: 'F2F7FF', other: '1054AE' },
  'B45309': { text: 'F2F7FF', other: '0B4391' },
  '8B5CF6': { text: 'F2F7FF', other: '1054AE' },
  'A855F7': { text: 'F2F7FF', other: '1054AE' },
  '7C3AED': { text: 'F2F7FF', other: '1054AE' },
  'C084FC': { text: 'F2F7FF', other: '1054AE' },
  'A78BFA': { text: 'F2F7FF', other: '1054AE' },
  'EC4899': { text: 'F2F7FF', other: '1054AE' },
  // Gold / goldenrod / pale yellow (the waitlist board and badges).
  'D4AF37': { text: 'F2F7FF', other: '1054AE' },
  'DAA520': { text: 'F2F7FF', other: '1054AE' },
  'B8860B': { text: 'F2F7FF', other: '1054AE' },
  'F0AD4E': { text: 'F2F7FF', other: '1054AE' },
  'FEF3C7': { all: 'F2F7FF' },
  'FED7AA': { all: 'F2F7FF' },
  '52451E': { all: '1E3A52' },
  '6B5C2C': { all: '2C4A66' },
  // Remaining purples and magentas (including brand tints).
  '9333EA': { text: 'F2F7FF', other: '1054AE' },
  '9146FF': { text: 'F2F7FF', other: '1054AE' },
  '2E1065': { all: '0B1E3A' },
  '351E52': { all: '10264A' },
  '4B2C6B': { all: '17325A' },
  '6B2D8B': { all: '1E4A80' },
  '880E4F': { all: '0E3A5F' },
  'E4405F': { text: 'F2F7FF', other: '1054AE' },
  // Indigo reads as violet beside the cobalt; keep it in the blue family.
  '6366F1': { text: 'F2F7FF', other: '1054AE' },
  '4F46E5': { text: 'F2F7FF', other: '1054AE' },
  'FF3366': { text: 'F2F7FF', other: '1054AE' },
  'DB2777': { text: 'F2F7FF', other: '1054AE' },
  'F472B6': { text: 'F2F7FF', other: '1054AE' },
  'D946EF': { text: 'F2F7FF', other: '1054AE' },
};

const FAMILY = {
  bg: 'bg', from: 'bg', to: 'bg', via: 'bg', fill: 'bg',
  border: 'border', ring: 'border', outline: 'border', divide: 'border', stroke: 'border',
  text: 'text', placeholder: 'text', decoration: 'text', caret: 'text', accent: 'text', shadow: 'other',
};

// A green-dominant source colour uses the same blue family on charts, controls and gradients.
// Keep dark surfaces dark and give solid action backgrounds a legible white foreground.
function greenReplacement(r, g, b, family) {
  if (g <= r || g <= b) return null;
  if (g - Math.min(r, b) < 10) return g > 180 ? 'DFE9F2' : null;
  if (g < 85) return '132A42';
  if (g < 150) return '285681';
  if (family === 'bg' || family === 'border') return '1054AE';
  return family === 'text' ? 'F2F7FF' : '1054AE';
}

function pick(hex, family) {
  const m = MAP[hex.toUpperCase()];
  if (!m) {
    const [r, g, b] = hex.match(/../g).map((pair) => parseInt(pair, 16));
    return greenReplacement(r, g, b, family);
  }
  return m.all || m[family] || m.other || null;
}

// rgba() forms of the prohibited hues.
const RGBA = [
  [/rgba?\(\s*245\s*,\s*158\s*,\s*11\b/g, 'rgba(16, 84, 174'],
  [/rgba?\(\s*245\s*,\s*166\s*,\s*35\b/g, 'rgba(16, 84, 174'],
  [/rgba?\(\s*251\s*,\s*191\s*,\s*36\b/g, 'rgba(16, 84, 174'],
  [/rgba?\(\s*255\s*,\s*215\s*,\s*0\b/g, 'rgba(16, 84, 174'],
  [/rgba?\(\s*139\s*,\s*92\s*,\s*246\b/g, 'rgba(16, 84, 174'],
  [/rgba?\(\s*168\s*,\s*85\s*,\s*247\b/g, 'rgba(16, 84, 174'],
  [/rgba?\(\s*236\s*,\s*72\s*,\s*153\b/g, 'rgba(16, 84, 174'],
  [/rgba?\(\s*24\s*,\s*119\s*,\s*242\b/g, 'rgba(16, 84, 174'],
  [/rgba?\(\s*212\s*,\s*175\s*,\s*55\b/g, 'rgba(16, 84, 174'],
  [/rgba?\(\s*180\s*,\s*150\s*,\s*60\b/g, 'rgba(16, 84, 174'],
  [/rgba?\(\s*80\s*,\s*60\s*,\s*10\b/g, 'rgba(10, 40, 70'],
  [/rgba?\(\s*255\s*,\s*51\s*,\s*102\b/g, 'rgba(16, 84, 174'],
];

const NAMED_RE = /\b((?:[a-z-]+:)*)(text|bg|border|from|to|via|ring|fill|stroke|decoration|placeholder|accent|outline|divide|shadow|caret)-(yellow|amber|purple|violet|fuchsia|pink|green|emerald|lime|teal)-(\d{2,3})\b/g;

export function migrate(src) {
  let out = src;
  // 1. Tailwind arbitrary classes: prefix-[#HEX] (with optional alpha and /opacity).
  out = out.replace(/\b([a-z]+)-\[#([0-9a-fA-F]{6})([0-9a-fA-F]{2})?\]/g, (all, prefix, hex, alpha) => {
    const fam = FAMILY[prefix];
    if (!fam) return all;
    const to = pick(hex, fam);
    return to ? `${prefix}-[#${to}${alpha || ''}]` : all;
  });
  // 2. Every other literal hex (inline styles, constants, SVG).
  out = out.replace(/#([0-9a-fA-F]{6})([0-9a-fA-F]{2})?(?![0-9a-fA-F])/g, (all, hex, alpha) => {
    const to = pick(hex, 'other');
    return to ? `#${to}${alpha || ''}` : all;
  });
  // Short hex colours only in colour-literal contexts, preserving issue numbers in prose.
  out = out.replace(/(["'`:(,\[=]\s*)#([\da-f]{3})([\da-f])?(?![\da-z])/gi, (all, lead, rgb, alpha) => {
    const [r, g, b] = rgb.split('').map((c) => parseInt(c + c, 16));
    const to = greenReplacement(r, g, b, 'other');
    return to ? lead + '#' + to + (alpha ? alpha + alpha : '') : all;
  });
  out = out.replace(/(rgba?\(\s*)(\d+)\s*(,\s*|\s+)(\d+)\s*(,\s*|\s+)(\d+)(?=[\s,/)])/gi,
    (all, lead, r, sep, g, sep2, b) => {
      const to = greenReplacement(+r, +g, +b, 'other');
      if (!to) return all;
      const vals = to.match(/../g).map((pair) => parseInt(pair, 16));
      return lead + vals[0] + sep + vals[1] + sep2 + vals[2];
    });
  // CSS and JSX colour declarations may use names without a Tailwind utility.
  // Scope to paint properties so physical chip colour names and API enum keys survive.
  out = out.replace(/(\b(?:color|background(?:-color|Color)?|border(?:-color|Color)|fill|stroke|outline-color)\s*:\s*["']?)(green|forestgreen|darkgreen|lightgreen|palegreen|limegreen|seagreen|mediumseagreen|springgreen|mediumspringgreen|mediumaquamarine|aquamarine|teal|turquoise|lime|chartreuse|greenyellow|yellowgreen|olivedrab|darkolivegreen|lawngreen)\b/gi,
    (all, lead) => lead + (lead.toLowerCase().includes('background') ? '#1054AE' : '#F2F7FF'));
  out = out.replace(/\bhsla?\(\s*(-?[\d.]+)(deg|turn|grad|rad)?([,\s]+)([\d.]+)%([,\s]+)([\d.]+)%/gi,
    (all, angle, unit, sep, saturation, sep2, lightness) => {
      const factor = { deg: 1, turn: 360, grad: 0.9, rad: 180 / Math.PI }[unit || 'deg'];
      const hue = (((Number(angle) * factor) % 360) + 360) % 360;
      if (hue < 72 || hue > 180 || +saturation === 0) return all;
      return all.replace(angle + (unit || ''), '214');
    });
  out = out.replace(/(rgba?\(\s*)([\d.]+)%([,\s]+)([\d.]+)%([,\s]+)([\d.]+)%/gi,
    (all, lead, r, sep, g, sep2, b) => {
      const to = greenReplacement(r * 2.55, g * 2.55, b * 2.55, 'other');
      if (!to) return all;
      const vals = to.match(/../g).map((pair) => parseInt(pair, 16));
      return lead + vals[0] + sep + vals[1] + sep2 + vals[2];
    });
  // 3. rgba() of prohibited hues and the old accent.
  for (const [re, to] of RGBA) out = out.replace(re, to);
  // 4. Named Tailwind prohibited hues -> approved royal blue / frost.
  out = out.replace(NAMED_RE, (all, variants, prefix) => `${variants}${prefix}-[#${FAMILY[prefix] === 'text' ? 'F2F7FF' : '1054AE'}]`);
  return out;
}

const EXT = new Set(['.js', '.jsx', '.ts', '.tsx', '.mjs', '.css']);
const SKIP_DIR = new Set(['node_modules', '.next', '.git', 'tests', '__tests__', 'test']);

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIR.has(name)) continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) yield* walk(p);
    else if (EXT.has(extname(name)) && !/\.test\.|\.spec\./.test(name)) yield p;
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const check = args[0] === '--check';
  const dirs = check ? args.slice(1) : args;
  let changed = 0;
  for (const d of dirs) {
    for (const f of walk(d)) {
      if (f.endsWith('smarterdesign-palette.mjs')) continue;
      const src = readFileSync(f, 'utf8');
      const out = migrate(src);
      if (out !== src) {
        changed++;
        if (check) console.log(`would change: ${f}`);
        else writeFileSync(f, out);
      }
    }
  }
  console.log(`${check ? 'would change' : 'changed'} ${changed} file(s)`);
  if (check && changed) process.exit(1);
}
