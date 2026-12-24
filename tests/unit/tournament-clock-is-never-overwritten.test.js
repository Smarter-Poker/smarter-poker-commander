/**
 * Hand-for-hand, the bubble auto-pause and Undo Bust (2026-12-23), through the
 * real handlers. The database double refuses a status the live CHECK refuses.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', async (actual) => ({ ...await actual(), applyRateLimit: () => true }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => undefined) }));

const { default: clockRoute, RESUMABLE_STATUSES } = await import('../../pages/api/tournaments/[id]/clock');
const { default: handForHand } = await import('../../pages/api/tournaments/[id]/hand-for-hand');
const { default: eliminate } = await import('../../pages/api/tournaments/[id]/eliminate');
const { default: restore } = await import('../../pages/api/tournaments/[id]/entries/[entryId]/restore');

const V = 74;
const T = '33333333-3333-4333-8333-333333333374';
const TD = staffRow('c0000000-0000-4000-8000-000000000074', V, 'manager');
const E = (n) => `eeeeeeee-0000-4000-8000-0000000074${String(n).padStart(2, '0')}`;
const RUNNING = { isRunning: true, levelStartedAt: '2026-12-23T00:00:00.000Z', pausedDuration: 0 };
/** commander_tournaments_status_check, as recorded in the repository from the live database. */
const ALLOWED = ['scheduled', 'registration', 'running', 'paused', 'final_table', 'completed', 'cancelled'];
const event = () => harness.db.tables.commander_tournaments[0];
const entry = (n) => harness.db.tables.commander_tournament_entries.find((e) => e.id === E(n));
const post = async (handler, body, query = {}) => call(handler, { method: 'POST', query: { id: T, ...query }, headers: await staffHeader(TD), body });
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

function seed({ over = {}, players = 3 } = {}) {
  const db = harness.reset({
    commander_staff: [TD],
    commander_tournaments: [{
      id: T, venue_id: V, name: 'Nightly', status: 'running', buyin_amount: 100, buyin_fee: 20, starting_chips: 20000, current_level: 5, tournament_type: 'freezeout',
      late_registration_levels: 2, rebuy_end_level: 2, paying_places: 1, payout_structure: [{ place: 1, percentage: 100 }], updated_at: '2026-12-23T00:00:00.000Z',
      blind_structure: Array.from({ length: 12 }, (_, i) => ({ level: i + 1, small_blind: 100, big_blind: 200, duration: 20 })),
      settings: { clock_state: RUNNING }, ...over,
    }],
    commander_tables: [1, 2].map((t) => ({ id: `t${t}`, venue_id: V, tournament_id: T, table_number: t, max_seats: 9, mode: 'tournament', status: 'in_use' })),
    commander_tournament_entries: Array.from({ length: players }, (_, i) => ({
      id: E(i + 1), tournament_id: T, player_id: null, player_name: `Player ${i + 1}`, status: 'active', table_number: 1, seat_number: i + 1, current_chips: 1000, rebuy_count: 0, bounties_collected: null, metadata: {},
    })),
    commander_venue_settings: [{ venue_id: V, desk_customization: {}, updated_at: '2026-12-23T00:00:00.000Z' }],
    commander_audit_logs: [], commander_print_jobs: [], poker_venues: [{ id: V, name: 'Room' }],
  });
  const write = (a) => {
    if (a.p_updates?.status && !ALLOWED.includes(a.p_updates.status)) return { data: null, error: { code: '23514', message: 'commander_tournaments_status_check' } };
    const row = event();
    Object.assign(row, a.p_updates || {}, { settings: { ...row.settings, clock_state: a.p_clock_state }, updated_at: new Date(Date.parse(row.updated_at) + 1).toISOString() });
    return { data: { ...row }, error: null };
  };
  db.rpcHandlers.commander_clock_write = write;
  db.rpcHandlers.commander_record_clock_correction = (a) => (same(event().settings.clock_state, a.p_expected.clock_state) && event().status === a.p_expected.status
    ? write(a) : { data: null, error: { code: 'PT409', message: 'Clock changed since reading the tournament' } });
  db.rpcHandlers.commander_claim_finish_position = (a) => {
    const live = db.tables.commander_tournament_entries.filter((e) => ['registered', 'seated', 'active'].includes(e.status));
    const row = live.find((e) => e.id === a.p_entry_id);
    if (!row) return { data: [], error: null };
    Object.assign(row, { status: 'eliminated', eliminated_by: a.p_eliminated_by || null, finish_position: live.length, table_number: null, seat_number: null });
    return { data: [{ finish_position: live.length, remaining_after: live.length - 1, entry: { ...row } }], error: null };
  };
  return db;
}

/** Another device acts between this request's read and its first write. */
function meanwhile(act) {
  const db = harness.db;
  let done = false;
  const once = () => { if (!done) { done = true; act(); } };
  const from = db.client.from;
  db.client.from = (name) => {
    const b = from(name);
    const update = b.update;
    b.update = (payload) => { if (name === 'commander_tournaments') once(); return update(payload); };
    return b;
  };
  for (const fn of ['commander_record_clock_correction', 'commander_clock_write']) {
    const real = db.rpcHandlers[fn];
    db.rpcHandlers[fn] = (a) => { once(); return real(a); };
  }
}
const pauseElsewhere = () => Object.assign(event(), { status: 'paused', settings: { ...event().settings, clock_state: { ...event().settings.clock_state, isRunning: false, pausedAt: '2026-12-23T00:05:00.000Z' } }, updated_at: '2026-12-23T00:05:00.000Z' });

beforeEach(() => { seed(); });

describe('resume after the bubble', () => {
  it('Resume may only write a status the database accepts', () => {
    const recorded = JSON.stringify(JSON.parse(readFileSync('scripts/ci/commander-check-constraints.json', 'utf8')));
    for (const status of RESUMABLE_STATUSES) {
      expect(ALLOWED).toContain(status);
      expect(recorded).toContain(status);
    }
  });

  it('the bubble auto-pause can be resumed, and hand-for-hand is still on', async () => {
    seed({ over: { settings: { clock_state: RUNNING, auto_pause_rules: { on_bubble: true } } } });
    const bust = await post(eliminate, { entry_id: E(3) });
    expect(bust.body.data).toMatchObject({ auto_paused: true, hand_for_hand_activated: true });
    expect(event()).toMatchObject({ status: 'paused' });
    expect(event().settings.clock_state).toMatchObject({ pre_break_status: 'running', hand_for_hand: true });
    expect((await post(clockRoute, { action: 'resume' })).statusCode).toBe(200);
    expect(event()).toMatchObject({ status: 'running' });
    expect(event().settings.clock_state).toMatchObject({ isRunning: true, hand_for_hand: true });
  });

  it.each(['resume', 'end_break', 'break'])('an event already stuck with the old value recovers through %s', async (action) => {
    seed({ over: { status: 'paused', settings: { clock_state: { isRunning: false, levelStartedAt: '2026-12-23T00:00:00.000Z', pausedAt: '2026-12-23T00:05:00.000Z', on_break: true, pre_break_status: 'hand_for_hand', hand_for_hand: true } } } });
    expect((await post(clockRoute, { action })).statusCode).toBe(200);
    expect(event().status).toBe('running');
  });
});

describe('hand-for-hand changes its own fields only', () => {
  it('a pause pressed on another device is not undone by a table finishing its hand', async () => {
    await post(handForHand, { action: 'start' });
    meanwhile(pauseElsewhere);
    expect((await post(handForHand, { action: 'table_complete', table_number: 1 })).statusCode).toBe(200);
    expect(event().settings.clock_state).toMatchObject({ isRunning: false, pausedAt: '2026-12-23T00:05:00.000Z', hand_for_hand: true });
    expect(event().settings.hand_for_hand_state.completed_tables).toEqual([1]);
  });

  it('nor by starting or stopping it', async () => {
    for (const [action, on] of [['start', true], ['stop', false]]) {
      seed();
      meanwhile(pauseElsewhere);
      expect((await post(handForHand, { action })).statusCode).toBe(200);
      expect(event().status).toBe('paused');
      expect(event().settings.clock_state).toMatchObject({ isRunning: false, hand_for_hand: on });
      expect(event().settings.hand_for_hand_state.active).toBe(on);
    }
  });

  it('two tables finishing at the same moment both count', async () => {
    seed({ players: 4 });
    entry(4).table_number = 2;
    await post(handForHand, { action: 'start' });
    await Promise.all([1, 2].map((t) => post(handForHand, { action: 'table_complete', table_number: t })));
    expect(event().settings.hand_for_hand_state.completed_tables).toEqual([1, 2]);
  });

  it('two directors pressing Next Hand together call one hand', async () => {
    await post(handForHand, { action: 'start' });
    await Promise.all([post(handForHand, { action: 'next_hand' }), post(handForHand, { action: 'next_hand' })]);
    expect(event().settings.hand_for_hand_state.round_number).toBe(2);
  });
});

describe('an undone bust takes its knockout back', () => {
  const undo = () => post(restore, {}, { entryId: E(3) });
  it('in an event that pays no bounties', async () => {
    entry(1).bounties_collected = 2;
    expect((await post(eliminate, { entry_id: E(3), eliminated_by_entry_id: E(1) })).body.data.bountiesAwarded).toBe(1);
    expect(entry(1).bounties_collected).toBe(3);
    expect((await undo()).statusCode).toBe(200);
    expect(entry(1).bounties_collected).toBe(2);
  });

  it('without losing a knockout counted at the same moment, and never below zero', async () => {
    Object.assign(entry(3), { status: 'eliminated', eliminated_by: E(1), table_number: null, seat_number: null });
    entry(1).bounties_collected = 1;
    const from = harness.db.client.from;
    let raced = false;
    harness.db.client.from = (name) => {
      const b = from(name);
      const update = b.update;
      b.update = (payload) => {
        if (!raced && payload.bounties_collected !== undefined) { raced = true; entry(1).bounties_collected = 2; }
        return update(payload);
      };
      return b;
    };
    await undo();
    expect(entry(1).bounties_collected).toBe(1);
    Object.assign(entry(3), { status: 'eliminated', eliminated_by: E(1) });
    entry(1).bounties_collected = 0;
    await undo();
    expect(entry(1).bounties_collected).toBe(0);
  });

  it('but not in a mystery bounty event, where the pick counts it', async () => {
    seed({ over: { tournament_type: 'mystery_bounty' } });
    Object.assign(entry(3), { status: 'eliminated', eliminated_by: E(1), table_number: null, seat_number: null });
    entry(1).bounties_collected = 4;
    await undo();
    expect(entry(1).bounties_collected).toBe(4);
  });
});

it('two saves in the same millisecond never share a version stamp', async () => {
  const { applyTournamentSettingsPatch } = await import('../../src/lib/commander/tournamentSettingsPatch');
  const at = '2026-12-23T12:00:00.000Z';
  const stamps = [];
  const chain = (row) => new Proxy({}, { get: (_t, key) => {
    if (key === 'maybeSingle') return async () => ({ data: row, error: null });
    if (key === 'update') return (payload) => { stamps.push(payload.updated_at); return chain({ id: 't', settings: payload.settings, updated_at: payload.updated_at }); };
    return () => chain(row);
  } });
  vi.useFakeTimers({ now: new Date(at) });
  try {
    await applyTournamentSettingsPatch({ from: () => chain({ id: 't', settings: {}, updated_at: at }) }, { tournamentId: 't', venueId: 1, patch: { a: 1 } });
  } finally { vi.useRealTimers(); }
  expect(Date.parse(stamps[0])).toBeGreaterThan(Date.parse(at));
});
