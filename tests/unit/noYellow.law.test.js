/**
 * No yellow anywhere on smarter.poker (the owner's rule, 2026-12-17). Warnings
 * here use white, blue or red. The files below are pictures, not interface: the
 * mystery chests and the metal of the tablet themes.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';

const ARTWORK = new Set([
  'src/components/commander/MysteryChestEffects.jsx',
  'src/components/commander/MysteryChestStage.module.css',
  'src/lib/commander/tabletTheme.js',
  'styles/commander-tablet-reference-art.css',
  'styles/commander-tablet-reference.css',
  'styles/commander-tablet-themes.css',
]);

function isYellow([r, g, b]) {
  const max = Math.max(r, g, b);
  const spread = max - Math.min(r, g, b);
  if (spread <= 30 || b === max) return false;
  const hue = max === r ? 60 * ((g - b) / spread) : 60 * (2 + (b - r) / spread);
  return hue >= 30 && hue <= 70;
}

function yellowsIn(text) {
  const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const hex = [...code.matchAll(/#([0-9a-f]{6})\b/gi)].map((m) => [m[0], [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16))]);
  const rgb = [...code.matchAll(/rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/g)].map((m) => [m[0], m.slice(1, 4).map(Number)]);
  const named = [...code.matchAll(/\b(?:text|bg|border|ring|from|to|via|fill|stroke)-(?:yellow|amber)-\d+/g)].map((m) => m[0]);
  return [...[...hex, ...rgb].filter(([, c]) => isYellow(c)).map(([name]) => name), ...named];
}

describe('no yellow on staff screens', () => {
  it('knows yellow from red, blue, white and grey', () => {
    expect(yellowsIn('a{color:#FFD27A;b:rgba(255, 210, 122, .9)} text-amber-300')).toHaveLength(3);
    expect(yellowsIn('a{color:#EF4444;b:#1054AE;c:#F2F7FF;d:#BDD0E2;e:#FFC1C5} /* #FFD27A */')).toEqual([]);
  });

  it('no style, page or component uses one', () => {
    const files = execFileSync('git', ['ls-files', 'src', 'pages', 'styles'], { encoding: 'utf8' }).split('\n')
      .filter((f) => /\.(css|jsx?|tsx?)$/.test(f) && !ARTWORK.has(f));
    const found = files.flatMap((f) => yellowsIn(readFileSync(f, 'utf8')).map((c) => `${f}: ${c}`));
    expect(found).toEqual([]);
  });
});
