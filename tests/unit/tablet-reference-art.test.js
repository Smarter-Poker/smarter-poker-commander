import { describe, expect, it } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';

const read = (path) => readFileSync(path, 'utf8');
const ids = ['cobalt-edge','midnight-reserve','arena-command','emerald-club','arctic-steel'];

describe('reference-derived tablet art', () => {
  it('uses distinct static table art instead of color-filtering one table', () => {
    const paths = ['public/images/club-arena-table/tablet-cobalt-edge.webp', ...ids.slice(1).map(id => 'public/images/tablet-designs/' + id + '-table.svg')];
    const hashes = paths.map(path => createHash('sha256').update(readFileSync(path)).digest('hex'));
    expect(new Set(hashes).size).toBe(5);
    const table = read('src/components/commander/shared/ClubArenaTable.jsx');
    for (const id of ids) expect(table).toContain("'" + id + "':");
    expect(table).toContain('tabletTheme ? tabletTableArt(tabletTheme)');
    expect(read('styles/commander-tablet-themes.css')).not.toContain('--tt-felt-filter');
  });
  it('keeps original reference frame and six service icon atlases separate', () => {
    for (const id of ids.slice(0,3)) {
      expect(existsSync('public/images/tablet-designs/' + id + '-frame.webp')).toBe(true);
      expect(existsSync('public/images/tablet-designs/' + id + '-icons.png')).toBe(true);
    }
    const picker = read('src/components/commander/tablets/TabletThemeChoices.jsx');
    expect(picker).toContain('Array.from({ length: 9 }');
    expect(picker).toContain('tabletTableArt(theme)');
    expect(picker).not.toContain('[0, 1, 2, 3, 4, 5]');
    for (const action of ['floor','chips','food','high-hand','tournament-clock','call-clock']) expect(picker).toContain("'" + action + "'");
  });
});
