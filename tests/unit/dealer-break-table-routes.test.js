/**
 * Dealer break tables through the real push handlers (owner rule 2026-12-22):
 * who is dealing, who is on break and until when, after each way of pushing.
 * commander_floor_push / commander_floor_dealer are emulated over the same
 * rows, with the checks and writes of the production functions that matter here.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => {}), logAudit: vi.fn(async () => {}), AuditActions: { TABLE_UPDATE: {} } }));
vi.mock('../../src/lib/commander/dealerPool', () => ({ dealersInPool: async (_sb, _v, rows) => rows, idsOutsideDealerPool: async () => new Set() }));

const { default: pushString } = await import('../../pages/api/dealers/push-string.js');
const { default: rotations } = await import('../../pages/api/dealers/rotations.js');
const { default: tournamentDealers } = await import('../../pages/api/tournaments/[id]/dealers.js');
const { default: mark } = await import('../../pages/api/tables/dealer-break-table.js');

const id = (kind, n) => `a0000000-0000-4000-8000-0000000${kind}0${n}`;
const T = (n) => id('100', n).slice(0, 36);
const D = (n) => id('200', n).slice(0, 36);
const R = (n) => id('300', n).slice(0, 36);
const KEY = 'b0000000-0000-4000-8000-000000000001';
const FLOOR = staffRow('floor-1', 12, 'floor');
const DEALER = staffRow('dealer-1', 12, 'dealer');
const ago = (min) => new Date(Date.now() - min * 60000).toISOString();

let headers;
let pushes;
const rows = (t) => harness.db.tables[t];
const dealer = (n) => rows('commander_dealers').find((d) => d.id === D(n));
const at = (n) => rows('commander_dealer_rotations').find((r) => !r.ended_at && r.table_number === n)?.dealer_id || null;

function seed({ breakTables = [], resting = [] } = {}) {
  harness.reset({
    commander_staff: [FLOOR, DEALER],
    poker_venues: [{ id: 12, name: 'Room', commander_enabled: true }],
    commander_tournaments: [{ id: 'tour-1', venue_id: 12, name: 'Main', status: 'running', settings: {} }],
    commander_tables: [1, 2, 3].map((n) => ({ id: T(n), venue_id: 12, table_number: n, status: 'in_use', tournament_id: 'tour-1', features: breakTables.includes(n) ? { dealer_break_table: true } : {} })),
    commander_dealers: [
      ...[1, 2, 3].map((n) => ({ id: D(n), venue_id: 12, name: `Dealer ${n}`, is_active: true, current_status: 'dealing', break_started_at: null })),
      ...resting.map((r) => ({ venue_id: 12, name: 'Rested', is_active: true, current_status: 'available', break_started_at: null, ...r })),
    ],
    commander_dealer_rotations: [1, 2, 3].map((n) => ({ id: R(n), venue_id: 12, dealer_id: D(n), dealer_name: `Dealer ${n}`, table_id: T(n), table_number: n, started_at: ago(30), ended_at: null, break_after: false })),
    commander_floor_operation_receipts: [],
  });
  pushes = [];
  let seq = 0;
  const receipts = () => rows('commander_floor_operation_receipts');
  const open = (dealerRow, table, tick) => {
    rows('commander_dealer_rotations').push({ id: `new-${seq += 1}`, venue_id: 12, dealer_id: dealerRow.id, dealer_name: dealerRow.name, table_id: table.id, table_number: table.table_number, started_at: tick, ended_at: null, break_after: false });
    Object.assign(dealerRow, { current_status: 'dealing', break_started_at: null });
  };
  const find = (dealerId) => rows('commander_dealers').find((d) => d.id === dealerId) || null;
  harness.db.rpcHandlers.commander_floor_push = ({ p_key, p_plan }) => {
    const done = receipts().find((r) => r.request_id === p_key);
    if (done) return { data: done.result, error: null };
    pushes.push(p_plan);
    const tick = new Date().toISOString();
    const conflict = (message) => ({ data: null, error: { code: 'P0409', message } });
    const incoming = p_plan.incoming_id ? find(p_plan.incoming_id) : null;
    if (incoming && at && rows('commander_dealer_rotations').some((r) => !r.ended_at && r.dealer_id === incoming.id)) return conflict('The incoming dealer changed.');
    for (const slot of p_plan.slots) {
      const rot = rows('commander_dealer_rotations').find((r) => !r.ended_at && r.table_id === slot.table_id);
      if ((rot?.id || null) !== slot.rotation_id) return conflict('A dealer assignment changed.');
      if (rot) rot.ended_at = tick;
    }
    let next = incoming;
    let count = 0;
    for (const slot of p_plan.slots) {
      if (next) { open(next, rows('commander_tables').find((t) => t.id === slot.table_id), tick); count += 1; }
      next = slot.dealer_id ? find(slot.dealer_id) : null;
    }
    if (next) Object.assign(next, { current_status: 'on_break', break_started_at: tick });
    const result = { rotated_count: count, pushed_at: tick, moves: [], moved_to_break: next ? { id: next.id, name: next.name } : null };
    receipts().push({ venue_id: 12, request_id: p_key, result });
    return { data: result, error: null };
  };
  harness.db.rpcHandlers.commander_floor_dealer = ({ p_change }) => {
    const tick = new Date().toISOString();
    const table = rows('commander_tables').find((t) => t.id === p_change.table_id);
    rows('commander_dealer_rotations').filter((r) => !r.ended_at && (r.table_id === table.id || r.dealer_id === p_change.dealer_id))
      .forEach((r) => { r.ended_at = tick; const d = find(r.dealer_id); d.current_status = 'available'; d.break_started_at = null; });
    open(find(p_change.dealer_id), table, tick);
    return { data: { message: 'ok' }, error: null };
  };
}

beforeEach(async () => { seed(); headers = await staffHeader(FLOOR); });
const advance = (extra = {}) => call(pushString, { method: 'POST', headers, body: { venue_id: 12, action: 'advance', request_id: KEY, ...extra } });

describe('advancing the string', () => {
  it('no break table: one push, and the last dealer goes on an ordinary break', async () => {
    seed({ resting: [{ id: D(4) }] });
    const res = await advance();
    expect(res.statusCode).toBe(200);
    expect(pushes).toHaveLength(1);
    expect([at(1), at(2), at(3)]).toEqual([D(4), D(1), D(2)]);
    expect(dealer(3).current_status).toBe('on_break');
    expect(res.body.data.moved_to_break.break_ends_at).toBeUndefined();
  });

  it('a break table in the middle rests its dealer and a rested dealer opens the next table', async () => {
    seed({ breakTables: [2], resting: [{ id: D(4) }, { id: D(5) }] });
    const res = await advance({ incoming_dealer_id: D(4) });
    expect(res.statusCode).toBe(200);
    expect([at(1), at(2), at(3)]).toEqual([D(4), D(1), D(5)]);
    expect(dealer(2).current_status).toBe('on_break');
    const sent = res.body.data.to_break_all.find((d) => d.id === D(2));
    expect(Date.parse(sent.break_ends_at) - Date.parse(dealer(2).break_started_at)).toBe(30 * 60000);
  });

  it('a retry of the same request moves nobody twice', async () => {
    seed({ breakTables: [2], resting: [{ id: D(4) }, { id: D(5) }] });
    const slots = [1, 2, 3].map((n) => ({ table_id: T(n), rotation_id: R(n), dealer_id: D(n) }));
    await advance({ slots, incoming_dealer_id: D(4) });
    const again = await advance({ slots, incoming_dealer_id: D(4) });
    expect(again.statusCode).toBe(200);
    expect(pushes).toHaveLength(2);
    expect([at(1), at(2), at(3)]).toEqual([D(4), D(1), D(5)]);
  });

  it('with nobody rested the next table is left open instead of cutting a timed break short', async () => {
    seed({ breakTables: [2], resting: [{ id: D(4) }, { id: D(5), current_status: 'on_break', break_started_at: ago(5) }] });
    rows('commander_dealer_rotations').push({ id: 'timed', venue_id: 12, dealer_id: D(5), table_number: 9, started_at: ago(35), ended_at: dealer(5).break_started_at, break_after: true });
    await advance({ incoming_dealer_id: D(4) });
    expect(at(3)).toBeNull();
    expect(dealer(5).current_status).toBe('on_break');
  });

  it('is refused before anything moves when a table opened since the preview', async () => {
    seed({ breakTables: [1], resting: [{ id: D(4) }] });
    const slots = [1, 2].map((n) => ({ table_id: T(n), rotation_id: R(n), dealer_id: D(n) }));
    const res = await advance({ slots, incoming_dealer_id: D(4) });
    expect(res.statusCode).toBe(409);
    expect(pushes).toHaveLength(0);
    expect(at(1)).toBe(D(1));
  });
});

describe('one dealer pushed in behind another', () => {
  it.each([[[2], 'on_break'], [[], 'available']])('floor assignment, break tables %j: the relieved dealer is %s', async (breakTables, status) => {
    seed({ breakTables, resting: [{ id: D(4) }] });
    const res = await call(rotations, { method: 'POST', headers, body: { venue_id: 12, dealer_id: D(4), table_id: T(2), action: 'assign' } });
    expect(res.statusCode).toBe(201);
    expect(at(2)).toBe(D(4));
    expect(dealer(2).current_status).toBe(status);
  });

  it('tournament push of one table', async () => {
    seed({ breakTables: [2], resting: [{ id: D(4) }] });
    const res = await call(tournamentDealers, { method: 'POST', headers, query: { id: 'tour-1' }, body: { action: 'push_table', table_number: 2, dealer_id: D(4) } });
    expect(res.statusCode).toBe(200);
    expect(at(2)).toBe(D(4));
    expect(dealer(2).current_status).toBe('on_break');
    expect(res.body.data.sent_to_break[0].break_minutes).toBe(30);
  });

  it('tournament push of every table', async () => {
    seed({ breakTables: [2], resting: [{ id: D(4) }] });
    const res = await call(tournamentDealers, { method: 'POST', headers, query: { id: 'tour-1' }, body: { action: 'push_all' } });
    expect(res.statusCode).toBe(200);
    expect([at(1), at(2), at(3)]).toEqual([D(3), D(1), D(4)]);
    expect(dealer(2).current_status).toBe('on_break');
  });
});

describe('marking a table', () => {
  const send = (h, n = 3) => call(mark, { method: 'POST', headers: h, body: { venue_id: 12, table_id: T(n), break_table: true } });
  it('floor can, a dealer cannot', async () => {
    expect((await send(await staffHeader(DEALER))).statusCode).toBe(403);
    expect(rows('commander_tables')[2].features).toEqual({});
    expect((await send(headers)).statusCode).toBe(200);
    expect(rows('commander_tables')[2].features).toEqual({ dealer_break_table: true });
  });
});
