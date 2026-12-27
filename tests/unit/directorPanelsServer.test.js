/**
 * Director panels do what they say (2026-12-23): the server half, through the
 * real handlers. See docs/changelog/2026-12-23-director-panels-do-what-they-say.md.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { call, harness, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
const push = vi.hoisted(() => ({ send: null }));
vi.mock('../../src/lib/commander/pushNotifications', () => ({
  isOneSignalConfigured: () => false,
  sendPushNotification: (message) => push.send(message),
}));

const load = async (path) => (await import(path)).default;
const clock = await load('../../pages/api/tournaments/[id]/clock');
const seatDraw = await load('../../pages/api/tournaments/[id]/seat-draw');
const mysteryBounty = await load('../../pages/api/tournaments/[id]/mystery-bounty');
const reconciliation = await load('../../pages/api/tournaments/[id]/reconciliation');
const floorView = await load('../../pages/api/tournaments/[id]/floor-view');
const readiness = await load('../../pages/api/tournaments/[id]/readiness');
const payout = await load('../../pages/api/tournaments/[id]/payout');
const pauseAll = await load('../../pages/api/tournaments/pause-all');
const cron = await load('../../pages/api/cron/tournament-lifecycle');

const T = '33333333-3333-4333-8333-333333333333';
const MANAGER = staffRow('st-mgr', 7, 'manager');
const NOON = Date.parse('2026-12-23T18:00:00.000Z'); // noon in Chicago
const STAMP = '2026-12-23T17:00:00.000Z';
const LEVELS = Array.from({ length: 6 }, (_, i) => ({ level: i + 1, small_blind: 100 * (i + 1), big_blind: 200 * (i + 1), duration: 20 }));

const event = (extra = {}) => ({
  id: T, venue_id: 7, name: 'Main Event', status: 'running', current_level: 3, tournament_type: 'freezeout',
  buyin_amount: 100, buyin_fee: 20, starting_chips: 20000, guaranteed_pool: 0, players_remaining: 6, paying_places: 2,
  blind_structure: LEVELS, updated_at: STAMP, scheduled_start: '2026-12-24T12:00:00.000Z',
  poker_venues: { id: 7, name: 'Room', timezone: 'America/Chicago', source: 'live' },
  settings: {}, ...extra,
});
const entry = (id, extra = {}) => ({
  id, tournament_id: T, player_id: null, player_name: `Player ${id}`, status: 'active', table_number: null, seat_number: null, current_chips: 20000, metadata: {}, ...extra,
});
let db;
let headers;
async function seed({ tournament = {}, entries = [], ...tables } = {}) {
  db = harness.reset({
    commander_staff: [MANAGER],
    poker_venues: [{ id: 7, name: 'Room', timezone: 'America/Chicago' }],
    commander_venue_settings: [{ venue_id: 7, desk_customization: { tournament_tools: { player_reminders: true } }, updated_at: STAMP }],
    commander_tournaments: [event(tournament)],
    commander_tournament_entries: entries,
    ...tables,
  });
  headers = await staffHeader(MANAGER);
  return db;
}
const post = (handler, body) => call(handler, { method: 'POST', query: { id: T }, body, headers });
const row = () => db.tables.commander_tournaments.find((t) => t.id === T);
const entryRow = (id) => db.tables.commander_tournament_entries.find((e) => e.id === id);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOON });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  push.send = vi.fn(async () => ({ success: true, recipients: 1 }));
  process.env.CRON_SECRET = 'cron-test';
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('1. one redraw', () => {
  const field = () => [
    ...[1, 2, 3].map((s) => entry(`a${s}`, { table_number: 11, seat_number: s, status: s === 1 ? 'registered' : 'active' })),
    ...[4, 5].map((s) => entry(`b${s}`, { table_number: 12, seat_number: s })),
    entry('locked', { table_number: 12, seat_number: 9, metadata: { locked_seat: true } }),
    entry('alt', { status: 'alternate' }),
    entry('late', { status: 'registered' }),
    entry('out', { status: 'cancelled', table_number: 11, seat_number: 8 }),
  ];
  const tables = [11, 12].map((n) => ({ id: `t${n}`, venue_id: 7, tournament_id: T, table_number: n, max_seats: 9, status: 'in_use' }));

  it('reseats every seated player on the event tables, and nobody else', async () => {
    await seed({ entries: field(), commander_tables: tables });
    const res = await post(seatDraw, { redraw_all: true });
    expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.assignments.map((a) => a.entry_id).sort()).toEqual(['a1', 'a2', 'a3', 'b4', 'b5']);
    const seated = ['a1', 'a2', 'a3', 'b4', 'b5', 'locked'].map(entryRow);
    expect(new Set(seated.map((e) => `${e.table_number}:${e.seat_number}`)).size).toBe(6);
    expect(seated.every((e) => [11, 12].includes(e.table_number))).toBe(true);
    expect(entryRow('a1').metadata).toMatchObject({ move_reason: 'redraw', last_moved_from: { table: 11, seat: 1 } });
    expect(entryRow('a1').current_chips).toBe(20000);
    expect(entryRow('locked')).toMatchObject({ table_number: 12, seat_number: 9 });
    for (const id of ['alt', 'late']) expect(entryRow(id).table_number).toBeNull();
    expect(entryRow('out')).toMatchObject({ table_number: 11, seat_number: 8 });
  });

  it('refuses without assigned tables instead of inventing tables 1 to N', async () => {
    await seed({ entries: field() });
    const res = await post(seatDraw, { redraw_all: true });
    expect(res.statusCode).toBe(409);
    expect(res.body.error.code).toBe('NO_TABLES');
    expect(entryRow('a1')).toMatchObject({ table_number: 11, seat_number: 1 });
  });

  it('puts everyone back when a new seat cannot be written', async () => {
    await seed({ entries: field(), commander_tables: tables });
    const from = db.client.from;
    let failed = false;
    db.client.from = (name) => {
      const b = from(name);
      const update = b.update;
      b.update = (payload) => {
        const q = update(payload);
        if (name === 'commander_tournament_entries' && payload.metadata?.move_reason === 'redraw' && !failed) {
          failed = true;
          q.maybeSingle = () => ({ then: (ok, bad) => Promise.resolve({ data: null, error: { message: 'connection reset' } }).then(ok, bad) });
        }
        return q;
      };
      return b;
    };
    const res = await post(seatDraw, { redraw_all: true });
    expect(res.statusCode).toBe(500);
    expect(res.body.error.code).toBe('REDRAW_NOT_APPLIED');
    for (const before of field()) {
      expect(entryRow(before.id)).toMatchObject({ table_number: before.table_number, seat_number: before.seat_number });
    }
  });

  it('the clock route no longer moves seats', async () => {
    await seed({ entries: field(), commander_tables: tables });
    const res = await post(clock, { action: 'redraw_tables', players: [{ entry_id: 'alt' }], tables: [] });
    expect(res.statusCode).toBe(400);
    expect(entryRow('a1')).toMatchObject({ table_number: 11, seat_number: 1 });
  });
});

describe('2, 11. actions that broke the clock or did nothing are gone', () => {
  it('a screen coming back from an outage cannot move the level', async () => {
    const clock_state = { isRunning: true, levelStartedAt: '2026-12-23T17:55:00.000Z', pausedDuration: 0 };
    await seed({ tournament: { settings: { clock_state } } });
    const res = await post(clock, { action: 'reconcile_outage_clock', snapshot: { captured_at_ms: NOON - 60000, status: 'running', current_level: 1, time_remaining_seconds: 0 } });
    expect(res.statusCode).toBe(400);
    expect(row().current_level).toBe(3);
    expect(row().settings.clock_state).toEqual(clock_state);
  });
  it.each(['record_comp_accrual', 'emit_webhook'])('%s is refused, not recorded as done', async (action) => {
    await seed();
    const res = await post(clock, { action, player_name: 'Ann' });
    expect(res.statusCode).toBe(400);
    expect(row().settings).toEqual({});
  });
});

describe('3. mystery vault', () => {
  const bounty = (extra = {}) => ({
    tournament_type: 'mystery_bounty',
    settings: { mystery_bounty: { enabled: true, activation_mode: 'itm', tiers: [{ id: 'a', label: 'Top', amount: 500, total_count: 2 }] }, ...extra },
  });
  const vault = async () => (await call(clock, { query: { id: T }, headers })).body.data.wave3_telemetry.mystery_vault;

  it('locks what a director unlocked, on every screen, and takes the announcement down', async () => {
    await seed({ tournament: bounty() });
    expect((await post(mysteryBounty, { action: 'unlock_vault' })).statusCode).toBe(200);
    expect((await vault()).isActivated).toBe(true);
    expect(row().settings.current_message.id).toMatch(/^mb_unlock_/);
    const res = await post(mysteryBounty, { action: 'lock_vault' });
    expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.vault.isActivated).toBe(false);
    expect((await vault()).isActivated).toBe(false);
    expect(row().settings.current_message).toBeNull();
  });

  it('refuses to pretend a vault that opened by its own rule is locked', async () => {
    await seed({ tournament: { ...bounty({ mystery_bounty_unlocked: true }), players_remaining: 2 } });
    const res = await post(mysteryBounty, { action: 'lock_vault' });
    expect(res.statusCode).toBe(409);
    expect(res.body.error.code).toBe('VAULT_OPEN_BY_RULE');
    expect((await vault())).toMatchObject({ isActivated: true, openByRule: true });
  });
});

describe('4, 5. panel settings are saved under the names their readers use', () => {
  it('the cage handoff and crossover rake reach the reconciliation', async () => {
    await seed();
    const res = await post(clock, {
      action: 'wave5_settings_patch',
      patch: {
        wave5_cage_shift: { opening_cash: 500, physical_counted_cash: 480, outgoing_cashier: 'Ann', incoming_cashier: 'Bo' },
        wave5_owner_pnl: { dealer_down_cost: 40, estimated_cash_crossover_rake: 75 },
      },
    });
    expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
    const report = await call(reconciliation, { query: { id: T }, headers });
    expect(report.statusCode, JSON.stringify(report.body)).toBe(200);
    expect(report.body.data.wave5_cage_shift_handoff).toMatchObject({ expected_cash: 500, variance_dollars: -20 });
    expect(report.body.data.wave5_owner_pnl.cash_crossover_rake).toBe(75);
    expect(report.body.data.wave5_saved_inputs).toMatchObject({ cage_shift: { outgoing_cashier: 'Ann' }, owner_pnl: { dealer_down_cost: 40 } });
  });
  it('refuses a field no report reads instead of dropping it silently', async () => {
    await seed();
    const res = await post(clock, { action: 'wave5_settings_patch', patch: { wave5_owner_pnl: { cash_crossover_rake: 75 } } });
    expect(res.statusCode).toBe(400);
    expect(row().settings).toEqual({});
  });
  it('saves the overflow table number, and only a sensible one', async () => {
    await seed();
    expect((await post(clock, { action: 'wave5_settings_patch', patch: { wave5_overflow_cutoff: 1 } })).statusCode).toBe(400);
    expect((await post(clock, { action: 'wave5_settings_patch', patch: { wave5_overflow_cutoff: 14 } })).statusCode).toBe(200);
    expect(row().settings.wave5_overflow_cutoff).toBe(14);
  });
});

describe('6. room-wide pause', () => {
  it.each(['final_table', 'hand_for_hand', 'running'])('pauses a %s event and puts it back the same', async (status) => {
    await seed({ tournament: { status, settings: { clock_state: { isRunning: true, levelStartedAt: '2026-12-23T17:55:00.000Z', pausedDuration: 0 } } } });
    const paused = await call(pauseAll, { method: 'POST', body: { action: 'pause_all' }, headers });
    expect(paused.body.data.updatedCount).toBe(1);
    expect(row()).toMatchObject({ status: 'paused', settings: { clock_state: { isRunning: false, pre_break_status: status } } });
    vi.setSystemTime(NOON + 60000);
    await call(pauseAll, { method: 'POST', body: { action: 'resume_all' }, headers });
    expect(row()).toMatchObject({ status, settings: { clock_state: { isRunning: true, pausedDuration: 60000 } } });
  });
});

describe('7. lifecycle messages', () => {
  const upcoming = { status: 'registration' };
  const players = () => [
    entry('e1', { player_id: 'p1', status: 'registered' }),
    entry('e1b', { player_id: 'p1', status: 'registered' }),
    entry('e2', { player_id: 'p2', status: 'registered' }),
    entry('e3', { player_id: 'p3', status: 'registered' }),
    entry('e4', { player_phone: '5551234567', status: 'registered' }),
  ];
  const prefs = [
    { player_id: 'p2', venue_id: null, notification_preferences: { push: false } },
    { player_id: 'p3', venue_id: 7, notification_preferences: { push: false } },
  ];
  const runCron = () => call(cron, { method: 'POST', headers: { authorization: 'Bearer cron-test' } });
  const sentTo = () => push.send.mock.calls.map(([m]) => m.externalUserIds?.[0]);

  it('the scheduled job reaches linked players once each, honours their choices, and records it', async () => {
    await seed({ tournament: upcoming, entries: players(), commander_player_preferences: prefs });
    const res = await runCron();
    expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
    expect(sentTo()).toEqual(['p1']);
    expect(row().settings.wave7_lifecycle_cadence).toEqual([
      expect.objectContaining({ stage_id: 'pre_event_24h', delivered_count: 1, suppressed_count: 3, phone_only_count: 1 }),
    ]);
    expect((await runCron()).body.data.skipped_already_sent).toBe(1);
    expect(push.send).toHaveBeenCalledTimes(1);
  });

  it('records nothing when nobody was reached, tries again, and stops after three tries', async () => {
    push.send = vi.fn(async () => ({ success: true, recipients: 0 }));
    await seed({ tournament: upcoming, entries: players() });
    for (let i = 0; i < 5; i += 1) await runCron();
    expect(row().settings.wave7_lifecycle_cadence).toBeUndefined();
    expect(push.send).toHaveBeenCalledTimes(9); // three players, three tries
  });

  it('an old record that reached nobody does not block the real message', async () => {
    await seed({ tournament: { ...upcoming, settings: { wave7_lifecycle_cadence: [{ stage_id: 'pre_event_24h', delivered_count: 0 }] } }, entries: players() });
    await runCron();
    expect(sentTo()).toEqual(['p1', 'p2', 'p3']);
  });

  it('sends nothing when preferences cannot be read', async () => {
    await seed({ tournament: upcoming, entries: players() });
    db.failTables.commander_player_preferences = true;
    await runCron();
    expect(push.send).not.toHaveBeenCalled();
    expect(row().settings.wave7_lifecycle_cadence).toBeUndefined();
  });

  it('sends nothing by itself in a room that never turned reminders on', async () => {
    await seed({ tournament: upcoming, entries: players() });
    db.tables.commander_venue_settings[0].desk_customization = {};
    expect((await runCron()).statusCode).toBe(200);
    expect(push.send).not.toHaveBeenCalled();
  });

  it('never messages a practice room', async () => {
    await seed({ tournament: { ...upcoming, poker_venues: { id: 7, timezone: 'America/Chicago', source: 'tournament_practice_room' } }, entries: players() });
    await runCron();
    expect(push.send).not.toHaveBeenCalled();
  });

  it('the director button sends through the same routine and the job does not repeat it', async () => {
    await seed({ tournament: upcoming, entries: players() });
    const res = await post(clock, { action: 'dispatch_lifecycle_cadence', stage_id: 'pre_event_24h' });
    expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
    expect(res.body.data.cadence.delivered_count).toBe(3);
    await runCron();
    expect(push.send).toHaveBeenCalledTimes(3);
  });

  it('the director button answers with the reason when nothing went out, and leaves the job free to send', async () => {
    push.send = vi.fn(async () => ({ success: false }));
    await seed({ tournament: upcoming, entries: players() });
    expect((await post(clock, { action: 'dispatch_lifecycle_cadence', stage_id: 'pre_event_24h' })).body.error.code).toBe('NOBODY_REACHED');
    push.send = vi.fn(async () => ({ success: true }));
    await runCron();
    expect(push.send).toHaveBeenCalledTimes(3);
    await seed({ tournament: { status: 'running' }, entries: players() });
    expect((await post(clock, { action: 'dispatch_lifecycle_cadence', stage_id: 'post_event_48h' })).body.error.code).toBe('STAGE_NOT_DUE');
  });
});

describe('9. readiness judges the devices of this event', () => {
  it('matches a tablet by its table number and counts devices', async () => {
    const tablet = (id, table_number, last_heartbeat) => ({ venue_id: 7, device_id: id, device_name: id, device_type: 'tablet', is_online: true, last_heartbeat, config: { table_number } });
    await seed({
      commander_tables: [{ id: 't4', venue_id: 7, tournament_id: T, table_number: 4, status: 'in_use' }],
      commander_table_displays: [
        tablet('mine', 4, new Date(NOON - 30000).toISOString()),
        tablet('cash-game', 9, '2026-12-20T00:00:00.000Z'),
        { venue_id: 7, device_id: 'tv', device_name: 'TV', device_type: 'tv', is_online: true, last_heartbeat: new Date(NOON).toISOString(), config: {} },
      ],
    });
    const res = await call(readiness, { query: { id: T }, headers });
    expect(res.body.data.devices).toEqual({ tablets_paired: 1, tablets_online: 1, room_tvs: 1, room_tvs_online: 1 });
    expect(res.body.data.checks.find((c) => c.id === 'table_tablets').passed).toBe(true);
  });
});

describe('10. advance game', () => {
  it('moves the rotation the clock feed reports to the next game', async () => {
    const { buildMixedGameBanner } = await import('../../src/lib/commander/tdClockActions');
    const { getActiveMixedGame } = await import('../../src/lib/commander/tournamentAnalytics');
    await seed({ tournament: { settings: { game_variant: 'mixed_nlh_plo' } } });
    const base = getActiveMixedGame('mixed_nlh_plo', 0);
    const banner = async () => buildMixedGameBanner(base, row().settings.wave5_mixed_game,
      (await call(clock, { query: { id: T }, headers })).body.data.wave5_telemetry.mixed_game_rotation);
    expect((await banner()).nowCode).toBe('NLH');
    for (const code of ['PLO', 'NLH', 'PLO']) {
      expect((await post(clock, (await banner()).advance)).statusCode).toBe(200);
      expect((await banner()).nowCode).toBe(code);
    }
  });
});

describe('12. action swaps belong to the chosen player', () => {
  const swaps = [{ recipient_name: 'Backer', share_pct: 25 }];
  it('files the share under the entry and reads the player from it', async () => {
    await seed({ entries: [entry('e1', { player_id: 'p1' }), entry('e2', { player_id: 'p2', player_name: 'Bea' })] });
    expect((await post(payout, { action: 'action_swaps', player_id: 'e1', player_name: 'Ann', swaps })).statusCode).toBe(400);
    expect((await post(payout, { action: 'action_swaps', entry_id: 'nobody', swaps })).statusCode).toBe(404);
    const res = await post(payout, { action: 'action_swaps', entry_id: 'e2', player_name: 'Wrong', swaps, total_payout_dollars: 1000 });
    expect(res.statusCode, JSON.stringify(res.body)).toBe(200);
    expect(row().settings.wave5_action_swaps).toEqual([expect.objectContaining({ entry_id: 'e2', player_id: 'p2', player_name: 'Bea' })]);
  });
});

describe('Director operations snapshots', () => {
  it('counts only event tablets with a fresh heartbeat and stations accepting the right job', async () => {
    const current = new Date(NOON).toISOString();
    await seed({
      commander_tables: [1, 2, 3].map(n => ({ id: 't' + n, venue_id: 7, tournament_id: T, table_number: n })),
      commander_table_displays: [1, 2, 3, 4].map(n => ({
        venue_id: 7, device_id: 'room-table-' + n, device_type: 'tablet', is_online: true,
        last_heartbeat: n === 2 ? STAMP : current, reported_tournament_id: n === 3 ? 'other' : null,
      })),
      commander_print_stations: [
        { venue_id: 7, last_seen_at: current, auto_print: true, job_types: ['table_break'] },
        { venue_id: 7, last_seen_at: STAMP, auto_print: true, job_types: [] },
        { venue_id: 7, last_seen_at: current, auto_print: false, job_types: [] },
        { venue_id: 8, last_seen_at: current, auto_print: true, job_types: [] },
      ],
      commander_print_jobs: [{ id: 'x', venue_id: 7, tournament_id: T, status: 'queued' }],
    });
    const res = await call(readiness, { query: { id: T, operations: '1' }, headers });
    expect(res.body.data.operations).toMatchObject({
      assigned: [1,2,3], online_tablets: [1], payout_printer: false, floor_printer: true,
    });
  });

  it('carries a real collection flag, never payment timestamps or hidden cage data', async () => {
    const dealer = staffRow('dealer-1', 7, 'dealer');
    await seed({ commander_staff: [MANAGER, dealer], tournament: { status: 'completed' }, entries: [
      entry('champ', { status: 'winner', payout_amount: 300, finish_position: 1 }),
      entry('two', { status: 'eliminated', payout_amount: 100, finish_position: 2, paid_at: STAMP, payout_status: 'paid' }),
    ] });
    const query = { id: T, include: 'stats,entries' };
    const report = await call(floorView, { query, headers });
    expect(report.statusCode).toBe(200);
    expect(report.body.data.entries.find(e => e.entry_id === 'two')).toMatchObject({ payout_paid: true });
    expect(report.body.data.entries.find(e => e.entry_id === 'champ')).toMatchObject({ payout_paid: false });
    expect(report.body.data.entries[0]).not.toHaveProperty('paid_at');
    const limited = await call(floorView, { query, headers: await staffHeader(dealer) });
    expect(limited.body.data.stats.payment_status_visible).toBe(false);
    expect(limited.body.data.entries[0]).not.toHaveProperty('payout_paid');
  });
});
