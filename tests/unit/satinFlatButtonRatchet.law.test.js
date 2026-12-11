/**
 * NO NEW FLAT BUTTONS ON COMMANDER PAGES (Lane B, 2026-12-11)
 *
 * The Members satin depth (#347, #356) reached pages through broad CSS. A
 * page that authors its own Tailwind `bg-*` button or inline `background:`
 * is only raised if a selector happens to match it, and the owner kept
 * finding controls that nobody's selector matched. New controls use the
 * satin primitives (src/components/commander/shared/Satin.jsx), which carry
 * the raised edge, lower shadow and focus ring by construction.
 *
 * scripts/ci/flat-button-ratchet.json records the historical debt per file.
 * It may only shrink:
 *   - a file that is not listed must have zero raw flat buttons;
 *   - a listed file may not grow;
 *   - a listed file whose count fell must be lowered in the same change, and
 *     removed when it reaches zero, so the list never carries slack.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { scanFlatButtons, findFlatButtons } from '../../scripts/scan-flat-buttons.mjs';

const ROOT = join(__dirname, '..', '..');
const RATCHET = JSON.parse(readFileSync(join(ROOT, 'scripts/ci/flat-button-ratchet.json'), 'utf8'));

describe('flat-button scanner', () => {
  it('flags a raw bg-* button and an inline-background button', () => {
    const src = `export default () => (<>
      <button className="px-3 bg-[#132A42] rounded-lg">A</button>
      <button style={{ padding: 4, background: '#1981EC' }}>B</button>
      <button className={\`px-2 \${on ? 'bg-[#0C55C0]' : 'bg-[#0A1829]'}\`}>C</button>
      <button style={{ background: on ? '#0C55C0' : '#0A1829' }}>D</button>
    </>);`;
    expect(findFlatButtons(src).map((h) => h.reason)).toEqual(['bg-class', 'inline-background', 'bg-class', 'inline-background']);
  });

  it('does not flag primitives, approved satin classes, state-only variants or cleared backgrounds', () => {
    const src = `export default () => (<>
      <SatinButton variant="primary" className="px-3">A</SatinButton>
      <SatinChip selected>B</SatinChip>
      <button className="cmd-btn-primary bg-[#0C55C0]">C</button>
      <button className="px-2 hover:bg-[#132A42] underline">D</button>
      <button style={{ background: 'none', border: 'none' }}>E</button>
      <button className="bg-transparent">F</button>
    </>);`;
    expect(findFlatButtons(src)).toEqual([]);
  });
});

describe('no new raw flat buttons in pages/commander/**', () => {
  const counts = scanFlatButtons(ROOT);
  const baseline = RATCHET.baselineByFile;

  it('no page adds a raw flat button above its baseline (use SatinButton / SatinChip)', () => {
    const grew = Object.entries(counts)
      .filter(([file, n]) => n > (baseline[file] || 0))
      .map(([file, n]) => {
        const lines = findFlatButtons(readFileSync(join(ROOT, file), 'utf8'), file).map((h) => `L${h.line} ${h.reason}`);
        return `${file}: ${n} (baseline ${baseline[file] || 0}) at ${lines.join(', ')}`;
      });
    expect(grew, `Raw flat button(s) added. Use SatinButton/SatinChip from src/components/commander/shared/Satin.jsx:\n${grew.join('\n')}`).toEqual([]);
  });

  it('the ratchet only shrinks: a migrated file is lowered or delisted in the same change', () => {
    const slack = Object.entries(baseline)
      .filter(([file, n]) => (counts[file] || 0) < n)
      .map(([file, n]) => `${file}: baseline ${n}, now ${counts[file] || 0} -> ${counts[file] ? `set it to ${counts[file]}` : 'delete the entry'}`);
    expect(slack, `Lower scripts/ci/flat-button-ratchet.json:\n${slack.join('\n')}`).toEqual([]);
  });

  it('the total never exceeds totalMax, and totalMax equals the listed sum', () => {
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    const listed = Object.values(baseline).reduce((a, b) => a + b, 0);
    expect(total).toBeLessThanOrEqual(RATCHET.totalMax);
    expect(RATCHET.totalMax, 'totalMax must be lowered together with the per-file counts').toBe(listed);
  });

  it('the migrated high-traffic staff pages stay at zero', () => {
    for (const file of [
      'pages/commander/members.js',
      'pages/commander/tables.js',
      'pages/commander/floor.js',
      'pages/commander/dashboard.js',
      'pages/commander/tournaments/index.js',
    ]) {
      expect(counts[file] || 0, file).toBe(0);
      expect(baseline[file], `${file} must not be re-listed`).toBeUndefined();
    }
  });
});
