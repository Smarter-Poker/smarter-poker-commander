/**
 * Chip-count Playback (2026-12-08). The history is written by the database on
 * every stack change; the API reads it with the entries list's redaction.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildChipPlayback } from '../../src/lib/commander/chipPlayback';
import { stacksAt } from '../../src/lib/commander/chipPlaybackView';
import { publicAlias } from '../../src/lib/commander/publicAlias';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

describe('buildChipPlayback', () => {
  const rows = [
    { entry_id: 'a', chips: 20000, level_index: 0, recorded_at: '2026-12-08T10:00:00Z' },
    { entry_id: 'b', chips: 20000, level_index: 0, recorded_at: '2026-12-08T10:00:00Z' },
    { entry_id: 'c', chips: 20000, level_index: 0, recorded_at: '2026-12-08T10:00:00Z' },
    { entry_id: 'a', chips: 40000, level_index: 1, recorded_at: '2026-12-08T10:20:00Z' },
    { entry_id: 'b', chips: 0, level_index: 1, recorded_at: '2026-12-08T10:20:00Z' },
    { entry_id: 'c', chips: 20000, level_index: 1, recorded_at: '2026-12-08T10:25:00Z' },
  ];
  const entries = [
    { id: 'a', status: 'seated', current_chips: 40000 },
    { id: 'b', status: 'eliminated', current_chips: 0 },
    { id: 'c', status: 'seated', current_chips: 20000 },
  ];
  const names = new Map([['a', 'Ann L.'], ['b', 'Bob K.'], ['c', 'Cy D.']]);

  it('ranks live stacks first, biggest first, and keeps busted lines', () => {
    const out = buildChipPlayback(rows, entries, names, { top: 10 });
    expect(out.series.map((s) => s.entry_id)).toEqual(['a', 'c', 'b']);
    expect(out.series[2].points.at(-1).chips).toBe(0);
    expect(out.series[0].points.map((p) => p.level)).toEqual([1, 2]);
    expect(out.players_tracked).toBe(3);
    expect(out.first_at).toBe('2026-12-08T10:00:00.000Z');
    expect(out.last_at).toBe('2026-12-08T10:25:00.000Z');
  });

  it('removes an unlisted entry and its stack history before the top-N cut', () => {
    const out = buildChipPlayback(rows, entries.slice(1), names, { top: 1 });
    expect(out.players_tracked).toBe(2);
    expect(out.series.map(s => s.entry_id)).toEqual(['c']);
  });

  it('keeps only the top N', () => {
    expect(buildChipPlayback(rows, entries, names, { top: 1 }).series.map((s) => s.entry_id)).toEqual(['a']);
  });

  it('replays standings at a moment', () => {
    const { series } = buildChipPlayback(rows, entries, names, { top: 10 });
    const at = stacksAt(series, Date.parse('2026-12-08T10:10:00Z'));
    expect(at.map((s) => s.chips)).toEqual([20000, 20000, 20000]);
    const later = stacksAt(series, Date.parse('2026-12-08T10:21:00Z'));
    expect(later[0]).toMatchObject({ entry_id: 'a', chips: 40000 });
    expect(later.at(-1)).toMatchObject({ entry_id: 'b', chips: 0 });
  });
});

describe('chip history wiring', () => {
  it('the database writes history on every stack change, with no foreign key', () => {
    const sql = read('supabase/migrations/20261208183000_commander_tournament_chip_history.sql');
    expect(sql).toMatch(/AFTER INSERT OR UPDATE OF current_chips ON public\.commander_tournament_entries/);
    expect(sql).toMatch(/OLD\.current_chips IS NOT DISTINCT FROM NEW\.current_chips/);
    expect(sql).not.toMatch(/REFERENCES/i);
    expect(sql).toMatch(/ENABLE ROW LEVEL SECURITY/);
    expect(sql).toMatch(/lock_timeout = '3s'/);
  });

  it('the API redacts names the same way as the entries list', () => {
    const api = read('pages/api/tournaments/[id]/chip-history.js');
    expect(api).toMatch(/publicAlias\(e\.player_name\)/);
    expect(api).toMatch(/denyCrossVenue\(res, staffResult\.staff, tournament\)/);
    expect(read('pages/api/tournaments/[id]/entries.js')).toMatch(/import \{ publicAlias \} from/);
    expect(read('pages/api/tournaments/[id]/entries.js')).not.toMatch(/function publicAlias/);
    expect(publicAlias('Daniel Smith Jones')).toBe('Daniel J.');
  });

  it('the public event page and the TD Chips screen show the playback', () => {
    expect(read('pages/commander/tournaments/[id]/public.js')).toMatch(/<ChipPlaybackChart tournamentId=\{id\}/);
    expect(read('pages/commander/td/[tournamentId]/chips.js')).toMatch(/<ChipPlaybackChart tournamentId=\{tournamentId\}/);
  });
});
