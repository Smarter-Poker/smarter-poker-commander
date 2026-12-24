/**
 * LAW (2026-12-18): every satin button on the Cashier sets its own padding.
 *
 * styles/commander-satin-primitives.css writes the button's padding inside
 * :where(), which has no specificity, so Tailwind's base reset
 * (`button { padding: 0 }`) always beats it: a SatinButton with no padding of
 * its own renders with none. "Daily Cage Drawer", the scanner pill, History,
 * Print Card and the void dialog's keys were flush against their own edges.
 * Until the primitive itself is corrected (a change to every Commander
 * screen), a cashier button must say its padding, or a fixed size.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '../..');
const DIR = 'src/components/commander/cashier';
const files = ['pages/commander/cashier.js', ...readdirSync(join(ROOT, DIR)).filter((f) => f.endsWith('.jsx')).map((f) => `${DIR}/${f}`)];

function openingTags(src) {
  const tags = [];
  for (const m of src.matchAll(/<SatinButton\b/g)) {
    let i = m.index + m[0].length;
    for (let depth = 0; i < src.length; i += 1) {
      if (src[i] === '{') depth += 1;
      else if (src[i] === '}') depth -= 1;
      else if (src[i] === '>' && depth === 0 && src[i - 1] !== '=') break;
    }
    tags.push({ line: src.slice(0, m.index).split('\n').length, tag: src.slice(m.index, i) });
  }
  return tags;
}
// Own padding utility, a fixed width, or a class from the cashier's own sheets.
const SIZED = /(?<![\w-])(?:p|px|py|pl|pr|w|size)-[[\d]|\b(?:dlg|styles|cashierStyles)\./;

describe('cashier buttons', () => {
  it('reads real buttons', () => expect(files.flatMap((f) => openingTags(readFileSync(join(ROOT, f), 'utf8'))).length).toBeGreaterThan(60));
  it.each(files)('%s: no button relies on the padding the reset removes', (file) => {
    const bare = openingTags(readFileSync(join(ROOT, file), 'utf8')).filter(({ tag }) => !SIZED.test((tag.match(/className=("[^"]*"|\{[\s\S]*\})/) || [''])[0]));
    expect(bare.map(({ line }) => `${file}:${line}`)).toEqual([]);
  });
});
