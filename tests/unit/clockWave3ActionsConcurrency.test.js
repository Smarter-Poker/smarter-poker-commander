/**
 * 2026-12-14: the Wave 3 clock actions used to write the WHOLE settings object
 * they had read, so a second tablet's "table ready", a time-bank grant or the
 * live clock state saved in between could be erased. The settings-only actions
 * now re-derive their change from the fresh row; the clock-moving actions write
 * only the version they read.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { call, harness, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { default: clock } = await import('../../pages/api/tournaments/[id]/clock');

const TD = staffRow('st-floor', 7, 'floor');
const T_ID = '22222222-2222-4222-8222-222222222222';
const LIVE_CLOCK = { isRunning: true, levelStartedAt: '2026-12-14T01:00:00.000Z', pausedDuration: 0 };

function seed(extraSettings = {}) {
  return harness.reset({
    commander_staff: [TD],
    poker_venues: [{ id: 7, timezone: 'America/Chicago' }],
    commander_tournaments: [{
      id: T_ID, venue_id: 7, name: 'Main Event', status: 'running', current_level: 3,
      updated_at: '2026-12-14T01:00:00.000Z',
      blind_structure: [{ level: 1, small_blind: 100, big_blind: 200, duration: 20 }, { level: 2, small_blind: 200, big_blind: 400, duration: 20 }, { level: 3, small_blind: 300, big_blind: 600, duration: 20 }, { level: 4, small_blind: 400, big_blind: 800, duration: 20 }],
      settings: { clock_state: LIVE_CLOCK, ...extraSettings },
    }],
  });
}

const post = async (body) => call(clock, { method: 'POST', query: { id: T_ID }, headers: await staffHeader(TD), body });
const row = () => harness.db.tables.commander_tournaments[0];

describe('Wave 3 clock actions never erase another save', () => {
  beforeEach(() => seed({ break_readiness_checks: { 2: { dealer_seated: true } } }));

  it('records a table as ready without erasing a table another tablet saved first', async () => {
    const res = await post({ action: 'table_break_ready', table_number: 5, dealer_seated: true, color_up_verified: true, bags_unbagged: true });
    expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
    const checks = row().settings.break_readiness_checks;
    expect(Object.keys(checks).sort()).toEqual(['2', '5']);
    expect(checks['5'].color_up_verified).toBe(true);
    expect(row().settings.clock_state).toEqual(LIVE_CLOCK);
  });

  it('re-derives a time-bank grant from a row another save changed in between, keeping the live clock', async () => {
    row().settings.shot_clock = { enabled: true, seconds: 30, time_bank_chips: 6 };
    // Simulate a clock save landing after this request read the row: bump updated_at and move the clock.
    const db = harness.db;
    const baseFrom = db.client.from;
    let bumped = false;
    db.client.from = (name) => {
      const b = baseFrom(name);
      if (name === 'commander_tournaments' && !bumped) {
        const baseUpdate = b.update;
        b.update = (payload) => {
          if (!bumped) {
            bumped = true;
            const r = db.tables.commander_tournaments[0];
            r.updated_at = '2026-12-14T01:05:00.000Z';
            r.settings = { ...r.settings, clock_state: { ...LIVE_CLOCK, levelStartedAt: '2026-12-14T01:05:00.000Z' }, global_time_bank_grants: [{ id: 'tbg_other', count: 1 }] };
          }
          return baseUpdate(payload);
        };
      }
      return b;
    };
    const res = await post({ action: 'fleet_time_bank_grant', count: 2, reason: 'ITM' });
    expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
    const s = row().settings;
    expect(s.global_time_bank_grants.map((g) => g.id)).toEqual(['tbg_other', expect.stringMatching(/^tbg_/)]);
    expect(s.global_time_bank_grants[1].count).toBe(2);
    expect(s.clock_state.levelStartedAt).toBe('2026-12-14T01:05:00.000Z');
  });

  it('refuses a clock-moving action if the clock changed after it was read, and changes nothing', async () => {
    const db = harness.db;
    const baseFrom = db.client.from;
    let bumped = false;
    db.client.from = (name) => {
      const b = baseFrom(name);
      if (name === 'commander_tournaments') {
        const baseUpdate = b.update;
        b.update = (payload) => {
          if (!bumped) {
            bumped = true;
            const r = db.tables.commander_tournaments[0];
            r.updated_at = '2026-12-14T01:06:00.000Z';
            r.settings = { ...r.settings, clock_state: { ...LIVE_CLOCK, levelStartedAt: '2026-12-14T01:06:00.000Z' } };
          }
          return baseUpdate(payload);
        };
      }
      return b;
    };
    const res = await post({ action: 'broadcast_preset_announcement', preset_id: 'shuffle_up' });
    expect(res.statusCode, JSON.stringify(res.body)).toBe(409);
    expect(row().settings.clock_state.levelStartedAt).toBe('2026-12-14T01:06:00.000Z');
    expect(row().settings.current_message).toBeUndefined();
  });

  it('saves the announcement when nothing changed in between', async () => {
    const res = await post({ action: 'broadcast_preset_announcement', preset_id: 'shuffle_up' });
    expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
    expect(row().settings.current_message.id).toBe('shuffle_up');
    expect(row().settings.clock_state.current_message.id).toBe('shuffle_up');
  });
});
