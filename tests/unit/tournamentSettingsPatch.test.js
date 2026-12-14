import { describe, it, expect } from 'vitest';
import {
  validateSettingsPatch,
  mergeSettingsPatch,
  applyTournamentSettingsPatch,
  SETTINGS_PATCH_MAX_ATTEMPTS,
} from '../../src/lib/commander/tournamentSettingsPatch';

// Minimal commander_tournaments fake: select/update with eq/is filters and an
// optional hook that simulates another save landing between our read and write.
function fakeDb(row, { onBeforeWrite } = {}) {
  const state = { row: { ...row }, writes: 0, reads: 0 };
  const api = {
    from() {
      const filters = [];
      let mode = 'select';
      let payload = null;
      const chain = {
        select() { return chain; },
        update(p) { mode = 'update'; payload = p; return chain; },
        eq(col, val) { filters.push((r) => r[col] === val); return chain; },
        is(col, val) { filters.push((r) => r[col] === val); return chain; },
        async maybeSingle() {
          if (mode === 'select') {
            state.reads += 1;
            return { data: filters.every((f) => f(state.row)) ? { ...state.row } : null, error: null };
          }
          if (onBeforeWrite) onBeforeWrite(state);
          if (!filters.every((f) => f(state.row))) return { data: null, error: null };
          state.writes += 1;
          state.row = { ...state.row, ...payload };
          return { data: { ...state.row }, error: null };
        },
      };
      return chain;
    },
  };
  return { api, state };
}

describe('tournament settings patch', () => {
  it('validates keys and refuses the clock state', () => {
    expect(validateSettingsPatch({ keep_apart_groups: [['a', 'b']] }).patch).toBeTruthy();
    expect(validateSettingsPatch({ clock_state: {} }).error).toMatch(/Clock/);
    expect(validateSettingsPatch({ 'Bad-Key': 1 }).error).toBeTruthy();
    expect(validateSettingsPatch({}).error).toBeTruthy();
    expect(validateSettingsPatch([]).error).toBeTruthy();
    expect(validateSettingsPatch(Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`k${i}`, i]))).error).toBeTruthy();
  });

  it('merges only the sent keys and removes keys sent as null', () => {
    expect(mergeSettingsPatch({ a: 1, b: 2, c: 3 }, { b: 9, c: null })).toEqual({ a: 1, b: 9 });
    expect(mergeSettingsPatch(null, { a: 1 })).toEqual({ a: 1 });
  });

  it('keeps a setting another director saved between our read and write', async () => {
    let raced = false;
    const { api, state } = fakeDb(
      { id: 't1', venue_id: 7, updated_at: 'v1', settings: { shot_clock_seconds: 30, clock_state: { level: 4 } } },
      {
        onBeforeWrite(s) {
          if (raced) return;
          raced = true;
          s.row = { ...s.row, updated_at: 'v2', settings: { ...s.row.settings, shot_clock_seconds: 45, clock_state: { level: 5 } } };
        },
      }
    );
    const result = await applyTournamentSettingsPatch(api, { tournamentId: 't1', venueId: 7, patch: { keep_apart_groups: [['Ann', 'Bo']] } });
    expect(result.ok).toBe(true);
    expect(state.reads).toBe(2);
    expect(state.row.settings).toEqual({ shot_clock_seconds: 45, clock_state: { level: 5 }, keep_apart_groups: [['Ann', 'Bo']] });
  });

  it('gives up with a conflict when the row never stops changing, and writes nothing', async () => {
    const { api, state } = fakeDb(
      { id: 't1', venue_id: 7, updated_at: 'v0', settings: {} },
      { onBeforeWrite(s) { s.row = { ...s.row, updated_at: `${s.row.updated_at}x` }; } }
    );
    const result = await applyTournamentSettingsPatch(api, { tournamentId: 't1', venueId: 7, patch: { a: 1 } });
    expect(result.conflict).toBe(true);
    expect(state.writes).toBe(0);
    expect(state.reads).toBe(SETTINGS_PATCH_MAX_ATTEMPTS);
  });

  it('never writes to another venue\'s tournament', async () => {
    const { api, state } = fakeDb({ id: 't1', venue_id: 7, updated_at: 'v1', settings: {} });
    const result = await applyTournamentSettingsPatch(api, { tournamentId: 't1', venueId: 8, patch: { a: 1 } });
    expect(result.notFound).toBe(true);
    expect(state.writes).toBe(0);
  });
});
