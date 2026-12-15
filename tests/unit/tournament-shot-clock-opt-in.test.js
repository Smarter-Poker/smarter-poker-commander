import { beforeEach, describe, expect, it, vi } from 'vitest';
import { call, harness, staffHeader, staffRow } from './helpers/w2cHarness';
import { normalizeShotClockConfig } from '../../src/lib/commander/tournamentAnalytics';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));

const { default: create } = await import('../../pages/api/tournaments/index');
const { default: multiFlight } = await import('../../pages/api/tournaments/multi-flight');
const { default: update } = await import('../../pages/api/tournaments/[id]');
const { default: clock } = await import('../../pages/api/tournaments/[id]/clock');

const TD = staffRow('shot-clock-td', 7, 'floor');
const DEALER = staffRow('shot-clock-dealer', 7, 'dealer');
const OTHER_TD = staffRow('shot-clock-other', 8, 'floor');
const ID = '33333333-3333-4333-8333-333333333333';
const LIVE = { isRunning: true, levelStartedAt: '2026-12-14T01:00:00.000Z', pausedDuration: 0 };
const CONFIG = { enabled: true, seconds: 45, time_bank_chips: 4, time_bank_seconds: 20, device_target: 'table_tablet' };
const BODY = {
  venue_id: 7, name: 'Nightly Bounty', tournament_type: 'freezeout', buyin_amount: 360, buyin_fee: 40,
  starting_chips: 20000, scheduled_start: '2026-12-25T01:30:00.000Z',
  blind_structure: [{ level: 1, small_blind: 100, big_blind: 200, duration: 20 }],
};

function seed(settings = {}) {
  return harness.reset({
    commander_staff: [TD, DEALER, OTHER_TD],
    poker_venues: [{ id: 7, timezone: 'America/Chicago' }],
    commander_tournaments: [{
      id: ID, venue_id: 7, name: 'Main Event', status: 'running', current_level: 0,
      blind_structure: BODY.blind_structure, starting_chips: 20000,
      updated_at: '2026-12-14T01:00:00.000Z', settings: { clock_state: LIVE, ...settings },
    }],
  });
}
const row = () => harness.db.tables.commander_tournaments.find((r) => r.id === ID);
const postClock = async (body, staff = TD) => call(clock, { method: 'POST', query: { id: ID }, headers: await staffHeader(staff), body });

describe('tournament shot-clock creation and settings', () => {
  beforeEach(() => seed());

  it('persists explicit enabled and disabled choices using the existing shared settings contract', async () => {
    for (const enabled of [false, true]) {
      seed();
      const settings = { shot_clock: { ...CONFIG, enabled }, receipts: { player: true } };
      const res = await call(create, { method: 'POST', headers: await staffHeader(TD), body: { ...BODY, settings } });
      expect(res.statusCode, JSON.stringify(res.body)).toBe(201);
      const saved = harness.db.tables.commander_tournaments.find((r) => r.id !== ID);
      expect(normalizeShotClockConfig(saved)).toEqual({ ...CONFIG, enabled });
      expect(saved.settings).toMatchObject({
        shot_clock_enabled: enabled, shot_clock_seconds: 45, shot_clock_time_banks: 4,
        shot_clock_time_bank_seconds: 20, receipts: { player: true },
      });
    }
  });

  it('keeps new events off when no shot-clock option was selected', async () => {
    const res = await call(create, { method: 'POST', headers: await staffHeader(TD), body: BODY });
    expect(res.statusCode, JSON.stringify(res.body)).toBe(201);
    const saved = harness.db.tables.commander_tournaments.find((r) => r.id !== ID);
    expect(normalizeShotClockConfig(saved).enabled).toBe(false);
    expect(saved.settings.shot_clock_enabled).toBeUndefined();
  });

  it('carries the selected clock into every flight and the day-two shell', async () => {
    const res = await call(multiFlight, {
      method: 'POST', headers: await staffHeader(TD),
      body: { ...BODY, flights: ['Day 1A', 'Day 1B'], settings: { shot_clock: CONFIG } },
    });
    expect(res.statusCode, JSON.stringify(res.body)).toBe(201);
    const saved = harness.db.tables.commander_tournaments.filter((r) => r.id !== ID);
    expect(saved).toHaveLength(3);
    for (const flight of saved) expect(normalizeShotClockConfig(flight)).toEqual(CONFIG);
  });

  it.each([
    { enabled: 'false' }, { seconds: 9 }, { seconds: 121 }, { seconds: 30.5 },
    { time_bank_chips: -1 }, { time_bank_chips: 21 }, { time_bank_chips: 2.5 },
    { time_bank_seconds: 0 }, { time_bank_seconds: '30' },
  ])('refuses malformed clock settings at every tournament write entry point: %j', async (bad) => {
    const settings = { shot_clock: { ...CONFIG, ...bad } };
    const headers = await staffHeader(TD);
    const requests = [
      [create, { method: 'POST', body: { ...BODY, settings } }],
      [multiFlight, { method: 'POST', body: { ...BODY, settings } }],
      [update, { method: 'PUT', query: { id: ID }, body: { settings } }],
      [update, { method: 'PUT', query: { id: ID }, body: { settings_patch: settings } }],
    ];
    for (const [handler, request] of requests) {
      const res = await call(handler, { ...request, headers });
      expect(res.statusCode, JSON.stringify(res.body)).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    }
    expect(harness.db.tables.commander_tournaments).toHaveLength(1);
    expect(row().settings).toEqual({ clock_state: LIVE });
  });

  it('synchronizes partial legacy and nested edits while preserving time-bank duration and live clock', async () => {
    seed({ shot_clock: CONFIG, fleet_shot_clock_active: true, keep_apart_groups: [['A', 'B']] });
    const headers = await staffHeader(TD);
    const duration = await call(update, {
      method: 'PUT', query: { id: ID }, headers, body: { settings_patch: { shot_clock_seconds: 60 } },
    });
    expect(duration.statusCode, JSON.stringify(duration.body)).toBe(200);
    expect(normalizeShotClockConfig(row())).toEqual({ ...CONFIG, seconds: 60 });
    expect(row().settings.shot_clock_seconds).toBe(60);
    const off = await call(update, {
      method: 'PUT', query: { id: ID }, headers, body: { settings_patch: { shot_clock: { enabled: false } } },
    });
    expect(off.statusCode, JSON.stringify(off.body)).toBe(200);
    expect(row().settings).toMatchObject({
      shot_clock: { ...CONFIG, seconds: 60, enabled: false }, shot_clock_enabled: false,
      shot_clock_time_bank_seconds: 20, fleet_shot_clock_active: false,
      clock_state: LIVE, keep_apart_groups: [['A', 'B']],
    });
  });

  it.each(['running', 'paused', 'break', 'hand_for_hand', 'final_table', 'completed'])('refuses an opted-out %s event being enabled through either settings route', async (status) => {
    row().status = status;
    const headers = await staffHeader(TD);
    for (const key of ['settings', 'settings_patch']) {
      const res = await call(update, {
        method: 'PUT', query: { id: ID }, headers, body: { [key]: { shot_clock: CONFIG } },
      });
      expect(res.statusCode, JSON.stringify(res.body)).toBe(409);
      expect(res.body.error.code).toBe('SHOT_CLOCK_LOCKED');
    }
    expect(row().settings).toEqual({ clock_state: LIVE });
  });

  it('uses actual_start even when the event status looks scheduled, and cannot be bypassed by changing status', async () => {
    row().status = 'scheduled';
    row().actual_start = '2026-12-14T01:00:00.000Z';
    const res = await call(update, {
      method: 'PUT', query: { id: ID }, headers: await staffHeader(TD),
      body: { status: 'draft', actual_start: null, settings: { shot_clock_enabled: true } },
    });
    expect(res.statusCode, JSON.stringify(res.body)).toBe(409);
    expect(res.body.error.code).toBe('SHOT_CLOCK_LOCKED');
    expect(row().status).toBe('scheduled');
    expect(row().actual_start).toBe('2026-12-14T01:00:00.000Z');
  });

  it.each(['draft', 'scheduled', 'registration'])('allows an explicit opt-in while %s and before actual start', async (status) => {
    row().status = status;
    const res = await call(update, {
      method: 'PUT', query: { id: ID }, headers: await staffHeader(TD),
      body: { settings_patch: { shot_clock: CONFIG } },
    });
    expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
    expect(normalizeShotClockConfig(row())).toEqual(CONFIG);
  });

  it.each(['settings', 'settings_patch'])('does not opt in after a concurrent start while saving %s', async (key) => {
    const db = seed();
    row().status = 'scheduled';
    const baseFrom = db.client.from;
    let raced = false;
    db.client.from = (name) => {
      const builder = baseFrom(name);
      const baseUpdate = builder.update;
      if (name === 'commander_tournaments') builder.update = (payload) => {
        if (!raced) {
          raced = true;
          row().updated_at = '2026-12-14T01:05:00.000Z';
          row().actual_start = '2026-12-14T01:05:00.000Z';
          row().status = 'running';
        }
        return baseUpdate(payload);
      };
      return builder;
    };
    const res = await call(update, {
      method: 'PUT', query: { id: ID }, headers: await staffHeader(TD), body: { [key]: { shot_clock: CONFIG } },
    });
    expect(res.statusCode, JSON.stringify(res.body)).toBe(409);
    expect(['SHOT_CLOCK_LOCKED', 'TOURNAMENT_CHANGED']).toContain(res.body.error.code);
    expect(row().status).toBe('running');
    expect(normalizeShotClockConfig(row()).enabled).toBe(false);
    expect(row().settings.clock_state).toEqual(LIVE);
  });
});

describe('event opt-in is required for fleet shot-clock actions', () => {
  beforeEach(() => seed());

  it.each([{}, { shot_clock: { ...CONFIG, enabled: false }, fleet_shot_clock_active: true }])('refuses activation and time banks when the event is off: %j', async (settings) => {
    seed(settings);
    for (const action of ['fleet_shot_clock_activate', 'fleet_time_bank_grant']) {
      const res = await postClock({ action });
      expect(res.statusCode, JSON.stringify(res.body)).toBe(409);
      expect(res.body.error.code).toBe('SHOT_CLOCK_DISABLED');
    }
    expect(row().settings).toEqual({ clock_state: LIVE, ...settings });
  });

  it('activates an opted-in event with its configured durations and grants banks without changing the level clock', async () => {
    seed({ shot_clock: CONFIG });
    const active = await postClock({ action: 'fleet_shot_clock_activate' });
    expect(active.statusCode, JSON.stringify(active.body)).toBe(200);
    expect(active.body.data.fleet_shot_clock).toEqual({ active: true, shot_clock: CONFIG });
    expect(row().settings.shot_clock_time_bank_seconds).toBe(20);
    const grant = await postClock({ action: 'fleet_time_bank_grant', count: 2 });
    expect(grant.statusCode, JSON.stringify(grant.body)).toBe(200);
    expect(row().settings.global_time_bank_grants[0].count).toBe(2);
    expect(row().settings.clock_state).toEqual(LIVE);
  });

  it('does not re-enable an event disabled between the read and compare-and-set write', async () => {
    const db = seed({ shot_clock: CONFIG });
    const baseFrom = db.client.from;
    let raced = false;
    db.client.from = (name) => {
      const builder = baseFrom(name);
      const baseUpdate = builder.update;
      if (name === 'commander_tournaments') builder.update = (payload) => {
        if (!raced) {
          raced = true;
          row().updated_at = '2026-12-14T01:05:00.000Z';
          row().settings = { ...row().settings, shot_clock: { ...CONFIG, enabled: false }, fleet_shot_clock_active: false };
        }
        return baseUpdate(payload);
      };
      return builder;
    };
    const res = await postClock({ action: 'fleet_shot_clock_activate', seconds: 60 });
    expect(res.statusCode, JSON.stringify(res.body)).toBe(409);
    expect(res.body.error.code).toBe('SHOT_CLOCK_DISABLED');
    expect(normalizeShotClockConfig(row())).toEqual({ ...CONFIG, enabled: false });
    expect(row().settings.fleet_shot_clock_active).toBe(false);
    expect(row().settings.clock_state).toEqual(LIVE);
  });

  it('keeps director and venue authorization and rejects invalid action parameters', async () => {
    seed({ shot_clock: CONFIG });
    for (const staff of [DEALER, OTHER_TD]) {
      expect((await postClock({ action: 'fleet_shot_clock_activate' }, staff)).statusCode).toBe(403);
    }
    expect((await postClock({ action: 'fleet_shot_clock_activate', seconds: 3 })).statusCode).toBe(400);
    expect((await postClock({ action: 'fleet_time_bank_grant', count: 1.5 })).statusCode).toBe(400);
    expect(row().settings).toEqual({ clock_state: LIVE, shot_clock: CONFIG });
  });
});
