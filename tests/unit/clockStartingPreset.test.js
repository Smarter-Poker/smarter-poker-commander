import { describe, expect, it } from 'vitest';
import { DEFAULT_CLOCK_DISPLAY_OPTIONS, DEFAULT_CLOCK_THEME } from '../../src/lib/commander/clockDisplayDefaults';
import { clockDefaultChange, clockPresetOptions } from '../../src/lib/commander/clockPresetOptions';

describe('Starting clock preset', () => {
  it('uses the same board options as unassigned TVs in every new room, without a placeholder database key', () => {
    for (const rows of [[], [{ id: 'other', is_default: false }]]) {
      const [clock] = clockPresetOptions(rows);
      expect(clock).toMatchObject({ name: 'Tournament Clock', id: '', is_default: true });
      expect(clock.theme).toBe(DEFAULT_CLOCK_THEME);
      expect(clock.display_options).toBe(DEFAULT_CLOCK_DISPLAY_OPTIONS);
      expect(clockDefaultChange(clock, rows)).toBeNull();
      expect(clockPresetOptions([clock, ...rows])).toHaveLength(rows.length + 1);
    }
  });

  it('retains the chosen room default and restores the original without deleting or modifying the saved design', () => {
    const saved = Object.freeze({ id: 'local', name: 'Custom', theme: { accent: '#EF4444' }, is_default: true });
    const rows = Object.freeze([saved]);
    const choices = clockPresetOptions(rows);
    expect(choices.filter(p => p.is_default)).toEqual([saved]);
    expect(clockDefaultChange(choices[0], rows)).toEqual({ id: saved.id, is_default: false });
    expect(clockDefaultChange(saved, rows)).toBeNull();
    const restored = clockPresetOptions([{ ...saved, is_default: false }]);
    expect(restored[0].is_default).toBe(true);
    expect(restored[1].theme).toBe(saved.theme);
    expect(clockDefaultChange(restored[1], restored)).toEqual({ id: saved.id, is_default: true });
  });

  it('keeps the original independent of account switches, matching names and deleted defaults', () => {
    const room = clockPresetOptions([{ id: 'local', name: 'Tournament Clock', is_default: true }]);
    expect(room[0].is_default).toBe(false);
    expect(clockPresetOptions()[0].is_default).toBe(true);
    expect(room[0].is_default).toBe(false);
    expect(clockDefaultChange(room[0], [])).toBeNull();
  });
});
