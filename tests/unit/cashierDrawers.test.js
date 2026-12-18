/**
 * A separate drawer for each cashier (2026-12-18): the arithmetic, the route and
 * the nightly record check. Which row belongs to which drawer is the database's
 * job and is proven on PostgreSQL by scripts/ci/test-cashier-drawers.sh.
 */
import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memoryDb';
import { drawerNetCash, drawerExpectedCash, mainBankCash } from '../../src/lib/commander/cashierDrawers';
import { drawerRecordFindings } from '../../src/lib/commander/cashierDrawersRead';
import { rawLedgerDrawer, runCageReconciliation } from '../../src/lib/commander/cageReconciliationCheck';
import { classifyCashTxType } from '../../src/lib/commander/cageReport';

const boundary = vi.hoisted(() => ({ client: null, staff: null, override: null, secondFactor: true }));
vi.mock('../../src/lib/supabaseServerClient', () => ({ createClient: () => ({ from: (...a) => boundary.client.from(...a), rpc: (...a) => boundary.client.rpc(...a) }) }));
vi.mock('../../src/lib/commander/serviceRoleKey', () => ({ requireServiceRoleKey: () => 'k' }));
vi.mock('../../src/lib/commander/auth', () => ({
  guardStaff: async () => boundary.staff,
  guardCageSecondFactor: async (_req, res) => { if (!boundary.secondFactor) res.status(403).json({ success: false, error: { code: 'SECOND_FACTOR' } }); return boundary.secondFactor; },
  verifyStaffSession: async () => ({ staff: boundary.override }),
}));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: vi.fn(async () => {}) }));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({ fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }) }));
const { default: handler } = await import('../../pages/api/cashier/drawers');

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const tx = (type, amount, extra = {}) => ({ id: randomUUID(), venue_id: 7, type, amount, payment_method: 'cash', notes: '', voided_at: null, drawer_id: null, void_drawer_id: null, created_at: new Date().toISOString(), ...extra });

describe('drawer arithmetic', () => {
  it('takes the drawer\'s own cash only, and gives a void back through the drawer it left', () => {
    const rows = [
      tx('buy_in', 100, { drawer_id: A }), tx('buy_in', 70, { drawer_id: A, payment_method: 'card' }),
      tx('cash_out', 40, { drawer_id: A }), tx('buy_in', 500, { drawer_id: B }),
      tx('buy_in', 30, { drawer_id: A, voided_at: 'x', void_drawer_id: A }), // taken and given back by A
      tx('buy_in', 20, { drawer_id: A, voided_at: 'x', void_drawer_id: B }), // A closed; B refunded it
    ];
    expect(drawerNetCash(rows, A)).toBe(80); // 100 - 40 + 20
    expect(drawerNetCash(rows, B)).toBe(480); // 500 - 20
    expect(drawerExpectedCash({ id: A, opening_cash: 200 }, rows, [{ amount: 50 }, { amount: -120 }])).toBe(210);
  });
  it('every dollar of the room is in exactly one drawer or the main bank, for any rows', () => {
    const homes = [A, B, null]; const types = ['buy_in', 'cash_out', 'time_purchase', 'membership', 'add_on'];
    let seed = 7; const pick = (list) => { seed = (seed * 1103515245 + 12345) % 2147483648; return list[seed % list.length]; };
    for (let round = 0; round < 40; round += 1) {
      const rows = Array.from({ length: 25 }, () => {
        const voided = pick([true, false, false]);
        return tx(pick(types), pick([5, 12.35, 100, 999.99]), { payment_method: pick(['cash', 'card']), drawer_id: pick(homes), voided_at: voided ? 'x' : null, void_drawer_id: voided ? pick(homes) : null });
      });
      const parts = homes.reduce((sum, home) => sum + Math.round(drawerNetCash(rows, home) * 100), 0);
      expect(parts).toBe(Math.round(rawLedgerDrawer(rows, 0, classifyCashTxType) * 100));
    }
  });
  it('says nothing about the main bank while an earlier day\'s drawer is open', () => {
    const d = (status, extra) => ({ status, business_date: '2026-12-18', ...extra });
    expect(mainBankCash({ roomExpected: 1000, businessDate: '2026-12-18', drawers: [d('open', { expected_cash_now: 300 }), d('closed', { variance: -5 })] })).toBe(695);
    expect(mainBankCash({ roomExpected: 1000, businessDate: '2026-12-18', drawers: [d('open', { expected_cash_now: 300, business_date: '2026-12-17' })] })).toBeNull();
  });
});

describe('the drawers route', () => {
  let db;
  const cashier = { id: randomUUID(), venue_id: 7, role: 'cashier', display_name: 'Sam' };
  const other = { id: randomUUID(), venue_id: 7, role: 'cashier', display_name: 'Kim' };
  const manager = { id: randomUUID(), venue_id: 7, role: 'manager', display_name: 'Lee' };
  const call = async (method, body = {}, { as = cashier, key = `key-${randomUUID()}`, pin } = {}) => {
    boundary.staff = as; boundary.override = pin || null;
    const res = { code: 200, body: null, headersSent: false, setHeader() {}, status(c) { this.code = c; return this; }, json(b) { this.body = b; this.headersSent = true; return this; } };
    await handler({ method, query: { venue_id: 7 }, body: { venue_id: 7, ...body }, headers: { 'x-idempotency-key': key, ...(pin ? { 'x-staff-override': '{}' } : {}) }, socket: { remoteAddress: randomUUID() } }, res);
    return { code: res.code, body: res.body };
  };
  const drawers = () => db.tables.commander_cashier_drawers;
  beforeEach(() => {
    db = createMemoryDb({ commander_cashier_drawers: [], commander_cashier_drawer_moves: [], commander_cash_transactions: [], commander_venue_settings: [{ venue_id: 7 }] });
    boundary.secondFactor = true;
    // The table's own defaults and unique indexes.
    const from = db.client.from;
    boundary.client = { ...db.client, from: (name) => {
      const q = from(name); const insert = q.insert.bind(q);
      q.insert = (row) => {
        const rows = db.tables[name];
        if (/drawer/.test(name) && (rows.some((r) => r.idempotency_key === row.idempotency_key) || (row.opening_cash !== undefined && rows.some((r) => r.staff_id === row.staff_id && r.status !== 'closed')))) {
          const refusal = { data: null, error: { code: '23505' } };
          return { select: () => ({ maybeSingle: async () => refusal }), then: (ok) => Promise.resolve(refusal).then(ok) };
        }
        return insert(row.opening_cash !== undefined ? { id: randomUUID(), status: 'open', opened_at: new Date().toISOString(), ...row } : row);
      };
      return q;
    } };
  });

  it('opens in the name of the PIN, once, however often it is pressed', async () => {
    const first = await call('POST', { action: 'open', opening_cash: 300 }, { as: manager, pin: cashier, key: 'same-key-1' });
    expect(first.code).toBe(201);
    expect(drawers()[0]).toMatchObject({ staff_id: cashier.id, opening_cash: 300, status: 'open' });
    const again = await call('POST', { action: 'open', opening_cash: 300 }, { as: manager, pin: cashier, key: 'same-key-1' });
    expect(again).toMatchObject({ code: 200, body: { replayed: true } });
    expect(await call('POST', { action: 'open', opening_cash: 50 })).toMatchObject({ code: 409, body: { error: { code: 'DRAWER_ALREADY_OPEN' } } });
    expect(drawers()).toHaveLength(1);
  });

  it('keeps the count blind, asks for a reason, then closes and records the difference', async () => {
    const { body } = await call('POST', { action: 'open', opening_cash: 300 });
    const id = body.data.drawer_id;
    db.tables.commander_cash_transactions.push(tx('buy_in', 200, { drawer_id: id }), tx('cash_out', 50, { drawer_id: id }));
    await call('POST', { action: 'move', direction: 'drop', amount: 100, drawer_id: id });
    const mine = (await call('GET')).body.data;
    expect(mine.drawers[0]).toMatchObject({ mine: true, opening_cash: 300, expected_cash: null });
    expect(mine.room).toBeNull();
    expect((await call('GET', {}, { as: manager })).body.data.drawers[0].expected_cash).toBe(350);

    const off = await call('POST', { action: 'close', counted_cash: 250, drawer_id: id });
    expect(off).toMatchObject({ code: 409, body: { error: { code: 'VARIANCE_NOTE_REQUIRED' } } });
    expect(JSON.stringify(off.body)).not.toMatch(/350|100/);
    expect(drawers()[0].status).toBe('counting');
    const closed = await call('POST', { action: 'close', counted_cash: 250, note: 'Recounted twice', drawer_id: id });
    expect(closed.body.data).toMatchObject({ expected_cash: 350, counted_cash: 250, variance: -100 });
    expect(await call('POST', { action: 'close', counted_cash: 250, drawer_id: id })).toMatchObject({ code: 200, body: { replayed: true } });
    expect(await call('POST', { action: 'close', counted_cash: 251, drawer_id: id })).toMatchObject({ code: 409, body: { error: { code: 'DRAWER_CLOSED' } } });
  });

  it('a counted drawer can go back to open; a closed one cannot', async () => {
    const id = (await call('POST', { action: 'open', opening_cash: 10 })).body.data.drawer_id;
    drawers()[0].status = 'counting';
    expect((await call('POST', { action: 'reopen', drawer_id: id })).code).toBe(200);
    expect(drawers()[0].status).toBe('open');
    drawers()[0].status = 'closed';
    expect((await call('POST', { action: 'reopen', drawer_id: id })).code).toBe(409);
    expect(drawers()[0].status).toBe('closed');
  });

  it('another cashier neither works it nor sees its money; a manager does', async () => {
    const id = (await call('POST', { action: 'open', opening_cash: 300 })).body.data.drawer_id;
    expect((await call('POST', { action: 'close', counted_cash: 300, drawer_id: id }, { as: other })).code).toBe(403);
    expect((await call('GET', {}, { as: other })).body.data.drawers[0]).not.toHaveProperty('opening_cash');
    expect((await call('POST', { action: 'close', counted_cash: 300, drawer_id: id }, { as: manager })).code).toBe(200);
  });

  it('a retried bank move is one move; the same key for another amount is refused', async () => {
    const id = (await call('POST', { action: 'open', opening_cash: 300 })).body.data.drawer_id;
    const move = { action: 'move', direction: 'add', amount: 40, drawer_id: id };
    expect((await call('POST', move, { key: 'move-key-1' })).code).toBe(201);
    expect(await call('POST', move, { key: 'move-key-1' })).toMatchObject({ code: 200, body: { replayed: true } });
    expect((await call('POST', { ...move, amount: 41 }, { key: 'move-key-1' })).code).toBe(409);
    expect(db.tables.commander_cashier_drawer_moves).toHaveLength(1);
  });

  it.each([[{ action: 'open', opening_cash: '' }, 400], [{ action: 'open', opening_cash: -1 }, 400], [{ action: 'constructor', drawer_id: A }, 400], [{ action: 'move', drawer_id: 'x' }, 400], [{ action: 'close', drawer_id: A, counted_cash: 1 }, 404]])(
    'refuses %j', async (body, code) => { expect((await call('POST', body)).code).toBe(code); });
  it('needs the cage second factor and a cage role', async () => {
    expect((await call('POST', { action: 'open', opening_cash: 1 }, { as: { ...cashier, role: 'floor' } })).code).toBe(403);
    boundary.secondFactor = false;
    expect((await call('POST', { action: 'open', opening_cash: 1 })).code).toBe(403);
    expect(drawers()).toHaveLength(0);
  });
});

describe('the nightly record check', () => {
  const DAY = '2026-12-17';
  const seed = (amount) => createMemoryDb({
    commander_cashier_drawers: [{ id: A, venue_id: 7, business_date: DAY, status: 'closed', staff_name: 'Sam', opening_cash: 300, expected_cash: 400, counted_cash: 400, variance: 0 }],
    commander_cashier_drawer_moves: [],
    commander_cash_transactions: [tx('buy_in', amount, { drawer_id: A, created_at: `${DAY}T20:00:00Z` })],
    commander_venue_settings: [{ venue_id: 7 }], commander_tournaments: [], commander_member_comp_log: [], commander_day_closes: [],
  });
  it('passes a drawer its rows still explain and names one they do not', async () => {
    expect(await drawerRecordFindings(seed(100).client, 7, DAY)).toEqual([]);
    expect(await drawerRecordFindings(seed(90).client, 7, DAY)).toEqual([{ drawer_id: A, staff_name: 'Sam', recorded: 400, recomputed: 390 }]);
  });
  it('a disagreeing drawer fails the whole nightly run', async () => {
    const report = await runCageReconciliation(seed(90).client, { classify: classifyCashTxType, now: () => Date.parse('2026-12-18T11:10:00Z'), fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 0 }), drawerRecords: drawerRecordFindings });
    expect(report.ok).toBe(false);
    expect(report.findings.some((f) => f.disagreeing.includes('Sam drawer'))).toBe(true);
  });
});
