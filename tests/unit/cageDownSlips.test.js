/**
 * Cage Down slips (2026-12-22): paper rows written while the cage was offline,
 * entered afterwards by a manager through POST /api/commander/cashier/cage-down,
 * which runs the cashier POST's own write path (handlePost, 'cage_down').
 *
 * Real route, real cashier handler and real auth.js over the in-memory
 * database, with the idempotency unique index emulated (db.uniqueKeys).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { harness, call, staffHeader, staffRow } from './helpers/w2cHarness';
import { memberTagOf } from '../../src/lib/commander/cashMemberTag';
import { businessDateKey } from '../../src/lib/commander/businessDate';
import {
  cageDownClientKey, cageDownMarker, newCageDownSerial, parseCageDownMarker, readCageDownEntry,
  stripCageDownMarkers, summarizeCageDownSlip,
} from '../../src/lib/commander/cashier/cageDownSlip';

vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => harness.client() }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => harness.client() }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: () => true, LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => null) }));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueTimeZone: async () => 'America/Chicago',
  fetchVenueRolloverHour: async () => 0,
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }),
}));

const { default: cageDown } = await import('../../pages/api/cashier/cage-down.js');
const { default: cashier } = await import('../../pages/api/cashier.js');

const MANAGER = staffRow('mgr-1', 12, 'manager');
const CASHIER = staffRow('cash-1', 12, 'cashier');
const MEMBER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER_ROOM_MEMBER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SERIAL = 'CD-261222-ABCD';
const HOUR = 3600000;

beforeEach(() => {
  const db = harness.reset({
    commander_staff: [MANAGER, CASHIER],
    commander_venue_settings: [{ venue_id: 12, room_open: true }],
    commander_cash_transactions: [],
    commander_day_closes: [],
    commander_cashier_drawers: [],
    commander_self_exclusions: [],
    commander_spending_limits: [],
    commander_members: [
      { id: MEMBER_ID, venue_id: 12, first_name: 'Jane', last_name: 'Doe', membership_status: 'active', notes: null },
      { id: OTHER_ROOM_MEMBER, venue_id: 34, first_name: 'Other', last_name: 'Room', membership_status: 'active', notes: null },
    ],
  });
  db.uniqueKeys = { commander_cash_transactions: ['idempotency_key'] };
});

const ledger = () => harness.db.tables.commander_cash_transactions;
const occurred = (hoursAgo = 2) => new Date(Date.now() - hoursAgo * HOUR).toISOString();
const slipRow = (extra = {}, slip = {}) => ({
  venue_id: 12, player_name: 'Jane Doe', type: 'buy_in', amount: 200, payment_method: 'cash',
  member_id: MEMBER_ID, notes: 'Seat 4',
  cage_down: { serial: SERIAL, row: 3, occurred_at: occurred(), initials: 'jd', ...slip },
  ...extra,
});
const post = async (body, who = MANAGER) => call(cageDown, { method: 'POST', body, headers: await staffHeader(who) });

describe('cage down slip rows go through the cashier write path', () => {
  it('records the row with the member tag, the marker, the real time and the slip key', async () => {
    const when = occurred(3);
    const res = await post(slipRow({}, { occurred_at: when }));
    expect(res.statusCode).toBe(201);
    expect(ledger()).toHaveLength(1);
    const row = ledger()[0];
    expect(memberTagOf(row.notes)).toBe(MEMBER_ID);
    expect(parseCageDownMarker(row.notes)).toEqual({ serial: SERIAL, row: 3 });
    expect(row.notes.startsWith(`[MEMBER:${MEMBER_ID}] [CAGE DOWN ${SERIAL}#3] Slip Initials JD.`)).toBe(true);
    expect(row.notes.endsWith('Seat 4')).toBe(true);
    expect(row.created_at).toBe(new Date(when).toISOString());
    expect(row.idempotency_key).toBe(`cashier:12:cage-down:${SERIAL}:3`);
    expect(row.processed_by).toBe(MANAGER.id);
  });

  it('the same slip row entered twice is ONE ledger row (the second is a replay)', async () => {
    const body = slipRow();
    const first = await post(body);
    const second = await post(body);
    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(200);
    expect(second.body.replayed).toBe(true);
    expect(second.body.data.id).toBe(first.body.data.id);
    expect(ledger()).toHaveLength(1);
  });

  it('the same row without a member, entered twice, is still one row (database key)', async () => {
    const body = slipRow({ member_id: undefined, player_name: 'Walk In' });
    expect((await post(body)).statusCode).toBe(201);
    expect((await post(body)).statusCode).toBe(200);
    expect(ledger()).toHaveLength(1);
  });

  it('a client idempotency key cannot override the slip key', async () => {
    await post(slipRow({ idempotency_key: 'cashier_tx_try-to-dodge-1' }));
    await post(slipRow({ idempotency_key: 'cashier_tx_try-to-dodge-2' }));
    expect(ledger()).toHaveLength(1);
  });

  it('the same row number with different details is refused, nothing added', async () => {
    await post(slipRow());
    const other = await post(slipRow({ amount: 900 }));
    expect(other.statusCode).toBe(409);
    expect(other.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(ledger()).toHaveLength(1);
  });

  it('a different row of the same slip, and the same row of another slip, are new rows', async () => {
    await post(slipRow());
    expect((await post(slipRow({}, { row: 4 }))).statusCode).toBe(201);
    expect((await post(slipRow({}, { serial: 'CD-261222-WXYZ' }))).statusCode).toBe(201);
    expect(ledger()).toHaveLength(3);
  });
});

describe('cage down refusals', () => {
  it('a self-excluded member: the row is recorded with the member and flagged, never refused or untagged', async () => {
    harness.db.tables.commander_self_exclusions.push({
      id: 'ex-1', venue_id: 12, player_id: null, member_id: MEMBER_ID, scope: 'venue', exclusion_type: 'temporary',
      exclusion_status: 'active', expires_at: new Date(Date.now() + 30 * 24 * HOUR).toISOString(), lifted_at: null,
    });
    // At the window the same buy-in is refused: the window still prevents.
    const atWindow = await call(cashier, {
      method: 'POST', headers: { ...(await staffHeader(MANAGER)), 'idempotency-key': 'window-1' },
      body: { venue_id: 12, player_name: 'Jane Doe', type: 'buy_in', amount: 200, payment_method: 'cash', member_id: MEMBER_ID },
    });
    expect(atWindow.statusCode).toBe(403);
    expect(ledger()).toHaveLength(0);
    // The slip records money that already moved: written, tagged, flagged.
    const res = await post(slipRow());
    expect(res.statusCode).toBe(201);
    expect(res.body.rg_flag).toBe('SELF_EXCLUDED');
    expect(ledger()).toHaveLength(1);
    expect(memberTagOf(ledger()[0].notes)).toBe(MEMBER_ID);
  });

  it('a member whose ID expired: the window refuses, the slip row is recorded with the member and flagged', async () => {
    harness.db.tables.commander_members.find((m) => m.id === MEMBER_ID).id_expiry = '2020-01-31';
    const atWindow = await call(cashier, {
      method: 'POST', headers: { ...(await staffHeader(MANAGER)), 'idempotency-key': 'window-expired-1' },
      body: { venue_id: 12, player_name: 'Jane Doe', type: 'buy_in', amount: 200, payment_method: 'cash', member_id: MEMBER_ID },
    });
    expect(atWindow.statusCode).toBe(409);
    expect(atWindow.body.code).toBe('ID_EXPIRED_UPDATE_REQUIRED');
    expect(ledger()).toHaveLength(0);
    const res = await post(slipRow());
    expect(res.statusCode).toBe(201);
    expect(res.body.id_flag).toBe('ID_EXPIRED_UPDATE_REQUIRED');
    expect(ledger()).toHaveLength(1);
    expect(memberTagOf(ledger()[0].notes)).toBe(MEMBER_ID);
    // The same row again is the replay, still one row.
    const again = await post(slipRow());
    expect(again.statusCode).toBe(200);
    expect(ledger()).toHaveLength(1);
  });

  it('an inflow check that cannot run still refuses a slip row (it is retried, never written blind)', async () => {
    const { checkCashierMemberInflowEligibility } = await import('../../src/lib/commander/cashier/cashierInflowGuards');
    expect(typeof checkCashierMemberInflowEligibility).toBe('function');
    const { guardCashierMemberInflow } = await import('../../src/lib/commander/cashier/cashierInflowGuards');
    const sent = {};
    const res = { status(c) { sent.status = c; return this; }, json(b) { sent.body = b; return this; } };
    const down = { from() { throw new Error('db down'); } };
    const out = await guardCashierMemberInflow(down, res, { venueId: 12, memberId: MEMBER_ID, amount: 200, excludeIdempotencyKeys: ['k'] }, { afterTheFact: true });
    expect(out.answered).toBe(true);
    expect(sent.status).toBeGreaterThanOrEqual(500);
  });

  it('a cashier (not a manager) is refused and nothing is written', async () => {
    const res = await post(slipRow(), CASHIER);
    expect(res.statusCode).toBe(403);
    expect(ledger()).toHaveLength(0);
  });

  it('a slip row dated in a closed business day is refused', async () => {
    const when = occurred(48);
    const dayKey = businessDateKey(new Date(when), 'America/Chicago', 0);
    harness.db.tables.commander_day_closes.push({ id: 'close-1', venue_id: 12, close_date: dayKey });
    const res = await post(slipRow({}, { occurred_at: when }));
    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe('DAY_CLOSED');
    expect(res.body.business_date).toBe(dayKey);
    expect(ledger()).toHaveLength(0);
  });

  it('an earlier day with no filed close is open for slip rows', async () => {
    expect((await post(slipRow({}, { occurred_at: occurred(30) }))).statusCode).toBe(201);
  });

  it('a close lookup that fails refuses (never a silent write into an unknown day)', async () => {
    harness.db.failTables.commander_day_closes = true;
    const res = await post(slipRow());
    expect(res.statusCode).toBe(503);
    expect(ledger()).toHaveLength(0);
  });

  it('a manager holding an open drawer is refused, so the row cannot land in that drawer', async () => {
    harness.db.tables.commander_cashier_drawers.push({ id: 'd1', venue_id: 12, staff_id: MANAGER.id, status: 'open' });
    const res = await post(slipRow());
    expect(res.statusCode).toBe(409);
    expect(res.body.code).toBe('CAGE_DOWN_DRAWER_OPEN');
    expect(ledger()).toHaveLength(0);
  });

  it('bad amounts are refused by the cashier rules', async () => {
    for (const amount of [-5, 'abc', 0, 2000000]) {
      const res = await post(slipRow({ amount }, { row: 7 }));
      expect(res.statusCode, String(amount)).toBe(400);
    }
    expect(ledger()).toHaveLength(0);
  });

  it('a member of another room is refused', async () => {
    const res = await post(slipRow({ member_id: OTHER_ROOM_MEMBER }));
    expect(res.statusCode).toBe(404);
    expect(ledger()).toHaveLength(0);
  });

  it('future times, stale slips, bad serials, other types and comp are refused', async () => {
    const cases = [
      slipRow({}, { occurred_at: new Date(Date.now() + HOUR).toISOString() }),
      slipRow({}, { occurred_at: occurred(24 * 9) }),
      slipRow({}, { serial: 'x' }),
      slipRow({}, { row: 0 }),
      slipRow({ type: 'chip_fill', table_number: 2 }),
      slipRow({ type: 'membership' }),
      slipRow({ payment_method: 'comp' }),
      slipRow({ split_tender: [{ method: 'cash', amount: 100 }] }),
      slipRow({ cage_down: undefined }),
    ];
    for (const body of cases) expect((await post(body)).statusCode).toBe(400);
    expect(ledger()).toHaveLength(0);
  });

  it('the plain cashier POST strips a [CAGE DOWN] marker typed into notes', async () => {
    const res = await call(cashier, {
      method: 'POST',
      body: { venue_id: 12, player_name: 'Jane Doe', type: 'buy_in', amount: 50, payment_method: 'cash', notes: `${cageDownMarker(SERIAL, 1)} hi` },
      headers: { ...(await staffHeader(CASHIER)), 'x-idempotency-key': 'cashier_tx_forge-marker' },
    });
    expect(res.statusCode).toBe(201);
    expect(parseCageDownMarker(ledger()[0].notes)).toBeNull();
  });
});

describe('per-slip summary', () => {
  it('lists the slip rows with totals by type and tender', async () => {
    await post(slipRow());
    await post(slipRow({ type: 'cash_out', amount: 75, payment_method: 'other', member_id: undefined, player_name: 'Walk In' }, { row: 5 }));
    await post(slipRow({}, { serial: 'CD-261222-WXYZ', row: 1 }));
    const res = await call(cageDown, { method: 'GET', query: { venue_id: '12', serial: SERIAL.toLowerCase() }, headers: await staffHeader(MANAGER) });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.serial).toBe(SERIAL);
    expect(res.body.data.rows.map((r) => r.row)).toEqual([3, 5]);
    expect(res.body.data.by_type).toEqual({ buy_in: 200, cash_out: 75 });
    expect(res.body.data.by_method).toEqual({ cash: 200, other: 75 });
    expect(res.body.data.net_in).toBe(125);
  });

  it('is manager only', async () => {
    const res = await call(cageDown, { method: 'GET', query: { venue_id: '12', serial: SERIAL }, headers: await staffHeader(CASHIER) });
    expect(res.statusCode).toBe(403);
  });
});

describe('slip helpers', () => {
  it('marker round trip, stripping and the key', () => {
    expect(cageDownMarker('cd-1-abcd', '12')).toBe('[CAGE DOWN CD-1-ABCD#12]');
    expect(parseCageDownMarker('[MEMBER:x] [CAGE DOWN CD-1-ABCD#12] note')).toEqual({ serial: 'CD-1-ABCD', row: 12 });
    expect(parseCageDownMarker('no marker')).toBeNull();
    expect(stripCageDownMarkers('[CAGE DOWN FAKE#1] hello')).toBe('hello');
    expect(cageDownClientKey('CD-1-ABCD', 2)).toBe('cage-down:CD-1-ABCD:2');
    expect(readCageDownEntry({ type: 'buy_in', cage_down: { serial: 'CD-1-ABCD', row: 1, occurred_at: 'nope' } }).code).toBe('CAGE_DOWN_BAD_TIME');
  });

  it('serials are distinct and well formed', () => {
    const a = newCageDownSerial(new Date(2026, 11, 22), new Uint8Array([0, 1, 2, 3]));
    expect(a).toBe('CD-261222-ABCD');
    const many = new Set(Array.from({ length: 50 }, () => newCageDownSerial()));
    expect(many.size).toBe(50);
  });

  it('voided rows are listed but not totalled', () => {
    const s = summarizeCageDownSlip([
      { id: '1', type: 'buy_in', amount: 100, notes: '[CAGE DOWN CD-1-ABCD#1]' },
      { id: '2', type: 'buy_in', amount: 50, notes: '[CAGE DOWN CD-1-ABCD#2]', voided_at: '2026-12-22T00:00:00Z' },
    ]);
    expect(s.row_count).toBe(2);
    expect(s.live_count).toBe(1);
    expect(s.by_type).toEqual({ buy_in: 100 });
  });
});

describe('law: the slip path has no ledger writer of its own', () => {
  const read = (f) => readFileSync(join(process.cwd(), f), 'utf8');
  it('the route delegates to the cashier POST and never inserts', () => {
    const src = read('pages/api/cashier/cage-down.js');
    expect(src).toMatch(/handlePost\(req, res, staff, 'cage_down'\)/);
    expect(src).not.toMatch(/\.insert\(/);
    expect(src).not.toMatch(/\.upsert\(/);
    expect(src).not.toMatch(/\.rpc\(/);
  });

  it('no cage-down file writes commander_cash_transactions', () => {
    for (const f of [
      'src/lib/commander/cashier/cageDownSlip.js',
      'src/lib/commander/cashier/cageDownGuards.server.js',
      'pages/commander/cashier/cage-down.js',
      'pages/commander/cashier/cage-down-slip.js',
      'src/components/commander/cashier/CageDownSlipEntry.jsx',
      'src/components/commander/cashier/CageDownSlipSheet.jsx',
    ]) {
      const src = read(f);
      expect(src, f).not.toMatch(/\.(insert|upsert|update)\(/);
    }
  });

  it('the cashier POST is the writer: marker, key and time come from the slip module there', () => {
    const src = read('pages/api/cashier.js');
    expect(src).toMatch(/const cageDown = operation === 'cage_down';/);
    expect(src).toMatch(/cageDown \? cageDownEntry\.clientKey : readCashierIdempotencyKey\(req\)/);
    expect(src).toMatch(/cageDown \? \{ created_at: cageDownEntry\.occurredAt \} : \{\}/);
    // The slip row is opened (manager role, parsed row, day and drawer) before anything else.
    expect(src).toMatch(/openCageDownRow\(getSupabase\(\), res, \{ req, venueId: venue_id, actorStaff, denyUnlessRole, MANAGER_ROLES \}\)/);
    expect(src).toMatch(/if \(cageDown && !cageDownEntry\) return;/);
    expect(read('src/lib/commander/cashier/cageDownGuards.server.js')).toMatch(/denyUnlessRole\(res, actorStaff, MANAGER_ROLES, 'Cage Down Slip Entry'\)/);
  });
});
