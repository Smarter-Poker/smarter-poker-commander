/**
 * Owner ruling 2026-12-23: the Tournament Director seats alternates from the
 * ordered list; the player then appears on the table tablet and the dealer
 * verifies them when they sit down. Real handlers, real auth, in-memory rows.
 */
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

const sent = vi.hoisted(() => ({ sync: [], audit: [] }));
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async (...a) => { sent.audit.push(a); }), logAudit: vi.fn(async () => null), AuditActions: {} }));
vi.mock('../../src/lib/commander/alternateNotifications', () => ({ notifyNextAlternates: vi.fn(async () => null) }));
vi.mock('../../src/lib/commander/pushNotifications', () => ({ sendPushNotification: vi.fn(), isOneSignalConfigured: () => false }));
vi.mock('../../src/lib/commander/tableTabletAuth', async (original) => ({
  ...(await original()), broadcastTableSync: vi.fn(async (m) => { sent.sync.push(m); }),
}));

const { default: promote } = await import('../../pages/api/tournaments/[id]/entries/[entryId]/promote.js');
const { default: eliminate } = await import('../../pages/api/tournaments/[id]/eliminate.js');
const { default: verify } = await import('../../pages/api/tournaments/[id]/entries/[entryId]/verify.js');
const { default: movePlayer } = await import('../../pages/api/tournaments/[id]/move-player.js');
const { default: changeSeat } = await import('../../pages/api/tournaments/[id]/entries/[entryId]/seat.js');
const { default: register } = await import('../../pages/api/tournaments/[id]/register.js');
const { default: floorView } = await import('../../pages/api/tournaments/[id]/floor-view.js');

const EVENT = '11111111-1111-4111-8111-0000000000e1';
const id = (n) => `22222222-2222-4222-8222-0000000000${String(n).padStart(2, '0')}`;
const FLOOR = staffRow('floor-a', 12, 'floor', { display_name: 'Frankie Floor' });
const DEALER = staffRow('dealer-a', 12, 'dealer');
const T5 = '33333333-3333-4333-8333-000000000005';
const paid = { payment_method: 'cash', metadata: { cage_registered_at: 'x' } };

function seed({ seats = 3, seated = 2, event = {}, extra = [] } = {}) {
  sent.sync.length = 0;
  sent.audit.length = 0;
  const players = Array.from({ length: seated }, (_, i) => ({
    id: id(i + 1), tournament_id: EVENT, player_id: null, player_name: `Seated ${i + 1}`, status: 'active',
    table_number: 5, seat_number: i + 1, current_chips: 10000, ...paid, registered_at: '2026-12-23T01:00:00Z',
  }));
  const alt = (n, at, more = {}) => ({
    id: id(n), tournament_id: EVENT, player_id: null, player_name: `Alt ${n}`, status: 'alternate',
    table_number: null, seat_number: null, current_chips: null, ...paid, registered_at: at, created_at: at, ...more,
  });
  const db = harness.reset({
    poker_venues: [{ id: 12, name: 'Fixture Club', is_active: true, timezone: 'America/Chicago' }],
    commander_staff: [FLOOR, DEALER],
    commander_subscriptions: [{ id: 's', venue_id: 12, status: 'active' }],
    commander_venue_settings: [{ venue_id: 12, desk_customization: {} }],
    commander_tables: seats ? [{ id: T5, venue_id: 12, tournament_id: EVENT, table_number: 5, max_seats: seats, status: 'in_use', mode: 'tournament' }] : [],
    commander_tournaments: [{
      id: EVENT, venue_id: 12, name: 'Noon Turbo', status: 'running', tournament_type: 'freezeout', buyin_amount: 100, buyin_fee: 20,
      bounty_amount: 0, starting_chips: 20000, max_entries: null, current_level: 0, late_registration_levels: 6, late_reg_open: true,
      blind_structure: [{ level: 1, small_blind: 25, big_blind: 50, duration_minutes: 20 }, { level: 2, duration_minutes: 20 }], settings: {}, ...event,
    }],
    commander_tournament_entries: [...players, alt(12, '2026-12-23T02:20:00Z'), alt(11, '2026-12-23T02:10:00Z'), ...extra],
    commander_cash_transactions: [], commander_print_jobs: [], commander_audit_logs: [], commander_waitlist: [], commander_games: [],
  });
  db.rpcHandlers.commander_claim_open_seat = (a) => {
    const e = db.tables.commander_tournament_entries.find((x) => x.id === a.p_entry_id && (!a.p_expected_status || x.status === a.p_expected_status));
    const taken = new Set(db.tables.commander_tournament_entries.filter((x) => ['registered', 'seated', 'active'].includes(x.status) && x.table_number === 5).map((x) => x.seat_number));
    const open = Array.from({ length: seats }, (_, i) => i + 1).find((n) => !taken.has(n));
    if (!e || !open) return { data: [], error: null };
    Object.assign(e, { table_number: 5, seat_number: open, status: e.status === 'active' ? 'active' : 'seated', current_chips: e.current_chips || 20000 });
    return { data: [{ table_number: 5, seat_number: open }], error: null };
  };
  db.rpcHandlers.commander_claim_finish_position = (a) => {
    const live = db.tables.commander_tournament_entries.filter((e) => ['active', 'seated', 'registered'].includes(e.status));
    const e = live.find((x) => x.id === a.p_entry_id);
    Object.assign(e, { status: 'eliminated', finish_position: live.length, eliminated_at: new Date().toISOString(), table_number: null, seat_number: null });
    return { data: [{ finish_position: live.length, remaining_after: live.length - 1, entry: { ...e } }], error: null };
  };
  db.rpcHandlers.fn_commander_record_tournament_payouts = () => ({ data: { ok: true, rows: [] }, error: null });
  return db;
}
const row = (n) => harness.db.tables.commander_tournament_entries.find((e) => e.id === id(n));
const seatAlt = async (n, body = {}, who = FLOOR) => call(promote, {
  method: 'POST', query: { id: EVENT, entryId: id(n) }, headers: await staffHeader(who), body,
});
const bust = async (n, who = FLOOR) => call(eliminate, { method: 'POST', query: { id: EVENT }, headers: await staffHeader(who), body: { entry_id: id(n) } });

beforeEach(() => { seed(); });

describe('nobody is seated until the Director clicks', () => {
  it('a bust opens the chair, seats no one, and says who is next', async () => {
    seed({ seated: 3 });
    const res = await bust(3);
    expect(res.statusCode).toBe(200);
    expect(row(11)).toMatchObject({ status: 'alternate', table_number: null });
    expect(row(12)).toMatchObject({ status: 'alternate', table_number: null });
    expect(res.body.data.alternates_waiting).toEqual({ count: 2, next_player_name: 'Alt 11' });
    expect(row(3).metadata.seat_at_bust).toEqual({ table: 5, seat: 3 });
  });

  it('no other route can seat one: move, seat change', async () => {
    const headers = await staffHeader(FLOOR);
    const moved = await call(movePlayer, { method: 'POST', query: { id: EVENT }, headers, body: { entry_id: id(11), to_table: 5, to_seat: 3 } });
    const seated = await call(changeSeat, { method: 'PUT', query: { id: EVENT, entryId: id(11) }, headers, body: { table_number: 5, seat_number: 3 } });
    expect([moved.body.error.code, seated.body.error.code]).toEqual(['USE_ALTERNATES_LIST', 'USE_ALTERNATES_LIST']);
    expect(row(11).status).toBe('alternate');
  });

  it('no server file seats an alternate by itself', () => {
    for (const file of ['pages/api/tournaments/[id]/eliminate.js', 'pages/api/tournaments/[id]/entries.js']) {
      expect(readFileSync(file, 'utf8'), file).not.toMatch(/promoteNextAlternate|claimOpenSeat\([^)]*'alternate'|eq\('status', 'alternate'\)/);
    }
    expect(readFileSync('src/lib/commander/tournamentSeating.js', 'utf8')).not.toMatch(/export async function promoteNextAlternate/);
  });
});

describe('the Director sees the list in order and picks the chair', () => {
  it('floor view lists alternates first come first, and flags who has not paid', async () => {
    seed({ extra: [{ id: id(13), tournament_id: EVENT, player_name: 'Online Ollie', status: 'alternate', registered_at: '2026-12-23T02:00:00Z', metadata: { self_registered_at: 'x' } }] });
    const res = await call(floorView, { query: { id: EVENT, include: 'tournament,tables,alternates' }, headers: await staffHeader(FLOOR) });
    expect(res.body.data.alternates.map((a) => [a.queue_position, a.player_name, a.seat_paid])).toEqual([
      [1, 'Online Ollie', false], [2, 'Alt 11', true], [3, 'Alt 12', true],
    ]);
  });

  it('seats the chosen player in the chosen chair, unverified, and tells that tablet', async () => {
    const res = await seatAlt(11, { table_number: 5, seat_number: 3, expected_table_id: T5 });
    expect(res.statusCode).toBe(200);
    expect(row(11)).toMatchObject({ status: 'seated', table_number: 5, seat_number: 3, current_chips: 20000 });
    expect(row(11).metadata.verified_at).toBeUndefined();
    expect(sent.sync).toContainEqual(expect.objectContaining({ venueId: 12, tableNumber: 5 }));
    const view = await call(floorView, { query: { id: EVENT, include: 'tournament,tables' }, headers: await staffHeader(FLOOR) });
    expect(view.body.data.tables[0].players.find((p) => p.entry_id === id(11))).toMatchObject({ pending_verification: true, verified: false, seat_paid: true });
  });

  it('the dealer then verifies them at that chair', async () => {
    await seatAlt(11, { table_number: 5, seat_number: 3 });
    const res = await call(verify, { method: 'POST', query: { id: EVENT, entryId: id(11) }, headers: await staffHeader(DEALER), body: { table_number: 5, seat_number: 3 } });
    expect(res.statusCode).toBe(200);
    expect(row(11).status).toBe('active');
    expect(row(11).metadata.verified_at).toBeTruthy();
  });

  it('a verify for a chair the player no longer holds is refused', async () => {
    await seatAlt(11, { table_number: 5, seat_number: 3 });
    const res = await call(verify, { method: 'POST', query: { id: EVENT, entryId: id(11) }, headers: await staffHeader(DEALER), body: { table_number: 7, seat_number: 3 } });
    expect([res.statusCode, res.body.error.code]).toEqual([409, 'SEAT_CHANGED']);
    expect(row(11).status).toBe('seated');
  });

  it('refuses a dealer, an unpaid player, a chair off the table and a full floor', async () => {
    expect((await seatAlt(11, {}, DEALER)).statusCode).toBe(403);
    row(11).payment_method = null;
    row(11).metadata = { self_registered_at: 'x' };
    expect((await seatAlt(11)).body.error.code).toBe('ENTRY_UNPAID');
    expect((await seatAlt(12, { table_number: 5, seat_number: 9 })).body.error.code).toBe('TABLE_CHANGED');
    seed({ seated: 3 });
    expect((await seatAlt(11)).body.error.code).toBe('NO_OPEN_SEATS');
  });

  it('a chair owed to a registered player without a seat is not given away', async () => {
    seed({ extra: [{ id: id(20), tournament_id: EVENT, player_name: 'Owed', status: 'registered', table_number: null, seat_number: null, ...paid }] });
    expect((await seatAlt(11)).body.error.code).toBe('SEATS_HELD');
  });

  it('before the start with no tables the player joins the field, and a full field is still full', async () => {
    seed({ seats: 0, seated: 2, event: { status: 'registration', max_entries: 3 } });
    expect((await seatAlt(11)).statusCode).toBe(200);
    expect(row(11)).toMatchObject({ status: 'registered', table_number: null });
    expect((await seatAlt(12)).body.error.code).toBe('FIELD_FULL');
  });
});

describe('the line is kept', () => {
  const buyIn = async (name) => call(register, {
    method: 'POST', query: { id: EVENT }, headers: await staffHeader(FLOOR), body: { player_name: name, payment_method: 'cash' },
  });
  const named = (name) => harness.db.tables.commander_tournament_entries.find((e) => e.player_name === name);

  it('a new buy-in joins the end even when a chair is open', async () => {
    const res = await buyIn('Late Larry');
    expect(res.statusCode).toBe(201);
    expect(res.body.data.is_alternate).toBe(true);
    expect(named('Late Larry')).toMatchObject({ status: 'alternate' });
    expect(row(11).status).toBe('alternate');
  });

  it('with no entry cap, a paid player the full floor has no chair for is an alternate, not lost without a seat', async () => {
    const db = seed({ seated: 3 });
    db.tables.commander_tournament_entries = db.tables.commander_tournament_entries.filter((e) => e.status !== 'alternate');
    const res = await buyIn('Nineteenth Nina');
    expect(res.statusCode).toBe(201);
    expect(res.body.data.is_alternate).toBe(true);
    expect(named('Nineteenth Nina')).toMatchObject({ status: 'alternate' });
  });
});

it('Day 2 players brought over by a flight merge or an online flight have paid', async () => {
  const { isTableSeatPaid } = await import('../../src/lib/commander/tournamentEntryPaid');
  const event = { buyin_amount: 100, buyin_fee: 20, bounty_amount: 0 };
  expect(isTableSeatPaid({ metadata: { merged_from_flights: ['flight-1a'], merge_mode: 'best_stack' } }, event)).toBe(true);
  expect(isTableSeatPaid({ metadata: { source: 'club_arena_online_flight' } }, event)).toBe(true);
  expect(isTableSeatPaid({ metadata: { merged_from_flights: [] } }, event)).toBe(false);
});

it('work started just before the answer is handed to the platform to finish', async () => {
  const { afterResponse } = await import('../../src/lib/commander/afterResponse');
  const key = Symbol.for('@vercel/request-context');
  const before = globalThis[key];
  const waitUntil = vi.fn();
  globalThis[key] = { get: () => ({ waitUntil }) };
  try {
    await afterResponse(Promise.resolve('done'));
    expect(waitUntil).toHaveBeenCalledTimes(1);
  } finally { globalThis[key] = before; }
});
