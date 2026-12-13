/**
 * Title 31 Currency Reports (lane title31, 2026-12-11).
 *
 * 1. The federal boundaries in complianceGuard: a CTR is cash in OR cash out of
 *    MORE THAN $10,000 for one player in one business day (31 CFR 1021.311,
 *    1021.313); in and out are never added together.
 * 2. GET /api/reports/title31: manager only, own venue, private, a failed
 *    ledger read is a 500 (never zeros), CTR records created idempotently.
 * 3. GET/POST /api/reports/ctr-filings: open/overdue list, one filing per
 *    record, refusals.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  evaluateTitle31DailyCash,
  classifyTitle31Flags,
  ctrDueDate,
} from '../../src/lib/commander/complianceGuard.js';
import { classifyTitle31Tier } from '../../src/components/commander/cashier/CageComplianceDrawer.jsx';
import {
  readTitle31Day,
  readCtrFilings,
  currencyReportsDetail,
} from '../../src/components/commander/reports/CurrencyReportsPanel.jsx';

const ROOT = join(__dirname, '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');

const state = {
  staff: { id: 'mgr-1', venue_id: 77, role: 'manager', display_name: 'Dana Floor' },
  ledger: [],
  ledgerError: null,
  rpc: null,
  rpcCalls: [],
  filings: [],
  filingsError: null,
  queries: [],
};

function chain(table) {
  const calls = [];
  state.queries.push({ table, calls });
  const c = {
    select: (...a) => { calls.push(['select', ...a]); return c; },
    eq: (...a) => { calls.push(['eq', ...a]); return c; },
    is: (...a) => { calls.push(['is', ...a]); return c; },
    not: (...a) => { calls.push(['not', ...a]); return c; },
    gte: (...a) => { calls.push(['gte', ...a]); return c; },
    lt: (...a) => { calls.push(['lt', ...a]); return c; },
    order: (...a) => { calls.push(['order', ...a]); return c; },
    limit: (...a) => { calls.push(['limit', ...a]); return c; },
    range: (from, to) => {
      calls.push(['range', from, to]);
      if (table === 'commander_ctr_filings') {
        return Promise.resolve(state.filingsError
          ? { data: null, error: state.filingsError }
          : { data: state.filings.slice(from, to + 1), error: null });
      }
      return Promise.resolve(state.ledgerError
        ? { data: null, error: state.ledgerError }
        : { data: state.ledger.slice(from, to + 1), error: null });
    },
    then(ok, bad) {
      return Promise.resolve(state.filingsError
        ? { data: null, error: state.filingsError }
        : { data: state.filings, error: null }).then(ok, bad);
    },
  };
  return c;
}

vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => ({
    from: (table) => chain(table),
    rpc: async (name, args) => {
      state.rpcCalls.push([name, args]);
      return state.rpc ? state.rpc(name, args) : { data: [], error: null };
    },
  }),
}));

vi.mock('../../src/lib/commander/auth', () => {
  const mockGuard = vi.fn(async (_req, res) => {
    if (!state.staff) {
      res.status(403).json({ success: false, error: { code: 'MANAGER_REQUIRED', message: 'Manager Access Required' } });
      return null;
    }
    return state.staff;
  });
  return { guardManager: mockGuard, guardStaff: mockGuard };
});

vi.mock('../../src/lib/commander/staffAudit', () => ({ recordStaffAction: vi.fn(async () => {}) }));
vi.mock('../../src/lib/apiRateLimit', () => ({ applyRateLimit: vi.fn(() => true), LIMITS: { read: {}, write: {} } }));
vi.mock('../../src/lib/apiErrorHandler', () => ({ reportApiError: vi.fn() }));
vi.mock('../../src/lib/commander/serviceRoleKey', () => ({ requireServiceRoleKey: () => 'service-key' }));
vi.mock('../../src/lib/commander/venueTimeZone', () => ({
  fetchVenueBusinessContext: async () => ({ timeZone: 'America/Chicago', rolloverHour: 6 }),
}));

function call(handler, { method = 'GET', query = {}, body = {} } = {}) {
  const res = {
    statusCode: 200, headers: {}, body: null, headersSent: false,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; this.headersSent = true; return this; },
  };
  return handler({ method, query, body, headers: {} }, res).then(() => res);
}

const tx = (id, player_name, type, amount, extra = {}) => ({
  id, player_name, type, amount, payment_method: 'cash', voided_at: null, notes: null,
  created_at: `2026-12-10T2${id.length % 10}:00:00Z`, ...extra,
});

beforeEach(() => {
  state.staff = { id: 'mgr-1', venue_id: 77, role: 'manager', display_name: 'Dana Floor' };
  state.ledger = [];
  state.ledgerError = null;
  state.rpc = null;
  state.rpcCalls = [];
  state.filings = [];
  state.filingsError = null;
  state.queries = [];
});

describe('Title 31 thresholds (31 CFR 1021.311 / 1021.313)', () => {
  it('a CTR is MORE than $10,000 on one side; exactly $10,000 is not', () => {
    expect(classifyTitle31Flags({ cashIn: 10000 }).ctr).toBe(false);
    expect(classifyTitle31Flags({ cashIn: 10000.01 }).ctr).toBe(true);
    expect(classifyTitle31Flags({ cashOut: 10000.01 })).toMatchObject({ ctr: true, ctr_cash_out: true, ctr_cash_in: false });
  });

  it('cash in and cash out are never added together', () => {
    expect(classifyTitle31Flags({ cashIn: 6000, cashOut: 5000 })).toMatchObject({ ctr: false, mtl: true, tier: 'mtl' });
    expect(classifyTitle31Tier(6000, 5000)).toBe('mtl');
    expect(classifyTitle31Tier(1500, 1500)).toBe('none');
    expect(classifyTitle31Tier(10000, 0)).toBe('mtl');
    expect(classifyTitle31Tier(10000.01, 0)).toBe('ctr');
  });

  it('MTL at $3,000 on a side; structuring review from $8,000 to $10,000 in 2+ transactions', () => {
    expect(classifyTitle31Flags({ cashIn: 2999.99 }).mtl).toBe(false);
    expect(classifyTitle31Flags({ cashIn: 3000 }).mtl).toBe(true);
    expect(classifyTitle31Flags({ cashIn: 8700, cashInCount: 2 }).structuring_review).toBe(true);
    expect(classifyTitle31Flags({ cashIn: 10000, cashInCount: 3 }).structuring_review).toBe(true);
    expect(classifyTitle31Flags({ cashIn: 8700, cashInCount: 1 }).structuring_review).toBe(false);
    expect(classifyTitle31Flags({ cashIn: 7999, cashInCount: 4 }).structuring_review).toBe(false);
    expect(classifyTitle31Flags({ cashIn: 12000, cashInCount: 4 }).structuring_review).toBe(false);
  });

  it('aggregates per player across the day, skipping card, voids, chip fills and table credits', () => {
    const day = evaluateTitle31DailyCash([
      tx('1', 'Ava Stone', 'buy_in', 6000),
      tx('2', 'ava stone', 'add_on', 4000.01),
      tx('3', 'Ava Stone', 'cash_out', 2500),
      tx('4', 'Ben Ruiz', 'buy_in', 9000, { payment_method: 'card' }),
      tx('5', 'Ben Ruiz', 'buy_in', 9000, { voided_at: '2026-12-10T23:00:00Z' }),
      tx('6', 'Cage', 'buy_in', 20000, { notes: '[CHIP FILL] T4' }),
      tx('7', 'Cara Lee', 'buy_in', 4500),
      tx('8', 'Cara Lee', 'buy_in', 4200),
      tx('9', 'Cara Lee', 'void', 4200),
    ]);
    expect(day.players_evaluated).toBe(2);
    expect(day.ctr_count).toBe(1);
    expect(day.ctr_entries[0]).toMatchObject({ player_key: 'name:ava stone', cash_in_usd: 10000.01, cash_out_usd: 2500, cash_in_count: 2 });
    expect(day.mtl_count).toBe(1);
    expect(day.structuring_alert_count).toBe(1);
    expect(day.structuring_alerts[0].player_name).toBe('Cara Lee');
  });

  it('a CTR is due 15 days after the business day (31 CFR 1010.306(a)(1))', () => {
    expect(ctrDueDate('2026-12-10')).toBe('2026-12-25');
    expect(ctrDueDate('2026-12-20')).toBe('2027-01-04');
    expect(ctrDueDate('nope')).toBe(null);
  });

  it('the regulatory packet and the cage route use the per-side rule', () => {
    expect(read('pages/api/exports/regulatory-packet.js')).toContain('evaluateTitle31DailyCash(activeCash)');
    // r3 sweep: the cage aggregates with the same function (behaviour pinned in r3SweepCageTitle31.test.js).
    expect(read('pages/api/cashier/title31.js')).toContain('evaluateTitle31DailyCash(txRows)');
  });
});

describe('GET /api/reports/title31', () => {
  it('refuses other methods, non-managers and other venues, privately', async () => {
    const { default: handler } = await import('../../pages/api/reports/title31.js');
    expect((await call(handler, { method: 'POST' })).statusCode).toBe(405);
    const cross = await call(handler, { query: { venue_id: '999', date: '2026-12-10' } });
    expect(cross.statusCode).toBe(403);
    expect(cross.headers['cache-control']).toBe('private, no-store');
    state.staff = null;
    const refused = await call(handler, { query: { venue_id: '77', date: '2026-12-10' } });
    expect(refused.statusCode).toBe(403);
    expect(state.queries).toHaveLength(0);
    expect(state.rpcCalls).toHaveLength(0);
  });

  it('rejects a bad date', async () => {
    const { default: handler } = await import('../../pages/api/reports/title31.js');
    expect((await call(handler, { query: { venue_id: '77', date: '12/10/2026' } })).statusCode).toBe(400);
  });

  it('a failed ledger read is a 500, never a day of zeros, and records nothing', async () => {
    const { default: handler } = await import('../../pages/api/reports/title31.js');
    state.ledgerError = { message: 'statement timeout' };
    const res = await call(handler, { query: { venue_id: '77', date: '2026-12-10' } });
    expect(res.statusCode).toBe(500);
    expect(res.body).toEqual({ success: false, error: 'Currency Reports Unavailable' });
    expect(state.rpcCalls).toHaveLength(0);
  });

  it('returns per-player flags and records each CTR player idempotently', async () => {
    const { default: handler } = await import('../../pages/api/reports/title31.js');
    state.ledger = [
      tx('1', 'Ava Stone', 'buy_in', 10500),
      tx('2', 'Ben Ruiz', 'buy_in', 6000),
      tx('3', 'Ben Ruiz', 'cash_out', 5000),
      tx('4', 'Cara Lee', 'buy_in', 4500),
      tx('5', 'Cara Lee', 'buy_in', 4200),
      tx('6', 'Dan Small', 'buy_in', 200),
    ];
    const stored = new Map();
    state.rpc = (name, args) => {
      expect(name).toBe('commander_record_ctr_candidates');
      for (const c of args.p_candidates) {
        if (!stored.has(c.player_key)) {
          stored.set(c.player_key, { id: `00000000-0000-4000-8000-00000000000${stored.size + 1}`, business_date: args.p_business_date,
            due_date: '2026-12-25', filed_at: null, ...c });
        }
      }
      return { data: [...stored.values()], error: null };
    };
    const first = await call(handler, { query: { venue_id: '77', date: '2026-12-10' } });
    const second = await call(handler, { query: { venue_id: '77', date: '2026-12-10' } });
    expect(first.statusCode).toBe(200);
    expect(first.headers['cache-control']).toBe('private, no-store');
    const d = first.body.data;
    expect(d).toMatchObject({ business_date: '2026-12-10', ctr_count: 1, mtl_count: 3, structuring_count: 1, players_evaluated: 4 });
    expect(d.thresholds).toMatchObject({ ctr_more_than: 10000, mtl_at_least: 3000, structuring_review_at_least: 8000, ctr_due_days: 15 });
    expect(d.players.map((p) => p.player_name)).toEqual(['Ava Stone', 'Cara Lee', 'Ben Ruiz']);
    expect(d.players.find((p) => p.player_name === 'Ben Ruiz')).toMatchObject({ ctr: false, mtl: true });
    expect(d.players[0]).toMatchObject({ ctr: true, ctr_due_date: '2026-12-25', ctr_filing: { player_key: 'name:ava stone', due_date: '2026-12-25' } });
    expect(d.ctr_tracking.ok).toBe(true);
    // Both runs sent the same single candidate; the store holds one record.
    expect(state.rpcCalls).toHaveLength(2);
    expect(state.rpcCalls[0][1]).toEqual({
      p_venue_id: 77, p_business_date: '2026-12-10',
      p_candidates: [{ player_key: 'name:ava stone', player_name: 'Ava Stone', total_cash_in: 10500, total_cash_out: 0 }],
    });
    expect(state.rpcCalls[1][1]).toEqual(state.rpcCalls[0][1]);
    expect(stored.size).toBe(1);
    expect(second.body.data.ctr_tracking.filings).toHaveLength(1);
    // The ledger read is scoped to the venue, excludes voids and pages through.
    const ledgerQuery = state.queries.find((q) => q.table === 'commander_cash_transactions');
    expect(ledgerQuery.calls).toContainEqual(['eq', 'venue_id', '77']);
    expect(ledgerQuery.calls).toContainEqual(['is', 'voided_at', null]);
  });

  it('a failed CTR record keeps the flags and says tracking is unavailable', async () => {
    const { default: handler } = await import('../../pages/api/reports/title31.js');
    state.ledger = [tx('1', 'Ava Stone', 'cash_out', 12000)];
    state.rpc = () => ({ data: null, error: { message: 'permission denied' } });
    const res = await call(handler, { query: { venue_id: '77', date: '2026-12-10' } });
    expect(res.statusCode).toBe(200);
    expect(res.body.data.ctr_count).toBe(1);
    expect(res.body.data.ctr_tracking).toEqual({ ok: false, filings: [], error: 'CTR Tracking Unavailable' });
  });
});

describe('/api/reports/ctr-filings', () => {
  const ID = '00000000-0000-4000-8000-000000000001';

  it('lists open CTRs with overdue ones marked', async () => {
    const { default: handler } = await import('../../pages/api/reports/ctr-filings.js');
    state.filings = [
      { id: ID, business_date: '2020-01-01', due_date: '2020-01-16', player_key: 'name:a', player_name: 'Ava', total_cash_in: 12000, total_cash_out: 0, filed_at: null },
      { id: '00000000-0000-4000-8000-000000000002', business_date: '2999-01-01', due_date: '2999-01-16', player_key: 'name:b', player_name: 'Ben', total_cash_in: 0, total_cash_out: 11000, filed_at: null },
    ];
    const res = await call(handler, { query: { venue_id: '77' } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.body.data).toMatchObject({ status: 'open', open_count: 2, overdue_count: 1 });
    expect(res.body.data.filings.map((f) => f.status)).toEqual(['overdue', 'open']);
    const q = state.queries.find((x) => x.table === 'commander_ctr_filings');
    expect(q.calls).toContainEqual(['eq', 'venue_id', '77']);
    expect(q.calls).toContainEqual(['is', 'filed_at', null]);
  });

  it('refuses a bad status, another venue, a non-manager and a failed read', async () => {
    const { default: handler } = await import('../../pages/api/reports/ctr-filings.js');
    expect((await call(handler, { query: { venue_id: '77', status: 'everything' } })).statusCode).toBe(400);
    expect((await call(handler, { query: { venue_id: '78' } })).statusCode).toBe(403);
    expect((await call(handler, { method: 'POST', body: { venue_id: 78, id: ID, bsa_id: '31000123456789' } })).statusCode).toBe(403);
    expect((await call(handler, { method: 'DELETE' })).statusCode).toBe(405);
    state.filingsError = { message: 'boom' };
    const failed = await call(handler, { query: { venue_id: '77' } });
    expect(failed.statusCode).toBe(500);
    expect(failed.body.error).toBe('CTR Filings Unavailable');
    state.staff = null;
    expect((await call(handler, { query: { venue_id: '77' } })).statusCode).toBe(403);
    expect(state.rpcCalls).toHaveLength(0);
  });

  it('records a filing once, with a BSA ID, and audits it', async () => {
    const { default: handler } = await import('../../pages/api/reports/ctr-filings.js');
    const { recordStaffAction } = await import('../../src/lib/commander/staffAudit');
    expect((await call(handler, { method: 'POST', body: { venue_id: 77, id: ID, bsa_id: '' } })).statusCode).toBe(400);
    expect((await call(handler, { method: 'POST', body: { venue_id: 77, id: 'not-a-uuid', bsa_id: '1' } })).statusCode).toBe(400);
    expect((await call(handler, { method: 'POST', body: { venue_id: 77, id: ID, bsa_id: '1; drop' } })).statusCode).toBe(400);
    expect(state.rpcCalls).toHaveLength(0);

    let filed = false;
    state.rpc = (name, args) => {
      expect(name).toBe('commander_record_ctr_filing');
      if (filed) return { data: [], error: null };
      filed = true;
      return { data: [{ id: args.p_filing_id, business_date: '2026-12-10', due_date: '2026-12-25', player_key: 'name:a', player_name: 'Ava',
        total_cash_in: 12000, total_cash_out: 0, filed_at: '2026-12-11T15:00:00Z', bsa_id: args.p_bsa_id, filed_by_name: args.p_filed_by_name }], error: null };
    };
    const ok = await call(handler, { method: 'POST', body: { venue_id: 77, id: ID, bsa_id: ' 31000123456789 ', notes: 'E-Filed' } });
    expect(ok.statusCode).toBe(200);
    expect(ok.body.data.filing).toMatchObject({ status: 'filed', bsa_id: '31000123456789', filed_by_name: 'Dana Floor' });
    expect(state.rpcCalls[0][1]).toEqual({ p_venue_id: 77, p_filing_id: ID, p_bsa_id: '31000123456789', p_notes: 'E-Filed', p_filed_by: 'mgr-1', p_filed_by_name: 'Dana Floor' });
    expect(recordStaffAction).toHaveBeenCalledWith(expect.objectContaining({ action: 'ctr_filed', targetId: ID }));

    const again = await call(handler, { method: 'POST', body: { venue_id: 77, id: ID, bsa_id: '999' } });
    expect(again.statusCode).toBe(409);
  });
});

describe('Currency Reports panel reading', () => {
  it('a malformed or empty payload is Unavailable, never zero', () => {
    expect(readTitle31Day({ success: true, data: {} })).toBe(null);
    expect(readCtrFilings({ success: true, data: {} })).toBe(null);
    expect(currencyReportsDetail(null, null)).toBe('Unavailable');
  });

  it('names the counts and the overdue CTRs', () => {
    const day = readTitle31Day({ success: true, data: { ctr_count: 1, mtl_count: 2, structuring_count: 0, players: [] } });
    const open = readCtrFilings({ success: true, data: { overdue_count: 1, filings: [
      { id: 'b', status: 'open', due_date: '2026-12-25' }, { id: 'a', status: 'overdue', due_date: '2026-11-01' }] } });
    expect(open.filings.map((f) => f.id)).toEqual(['a', 'b']);
    expect(currencyReportsDetail(day, open)).toBe('1 CTR, 2 MTL, 0 Structuring Reviews, 1 Overdue CTR');
    expect(currencyReportsDetail(day, null)).toBe('1 CTR, 2 MTL, 0 Structuring Reviews, CTR Filings Unavailable');
  });

  it('Close Day lists Currency Reports without blocking the close, Daily Summary shows the section', () => {
    const close = [
      'pages/commander/close-day.js',
      'src/components/commander/close-day/CloseDayStep1Tables.jsx',
    ].map(read).join('\n');
    expect(close).toContain('<CurrencyReportsPanel venueId={venueId} variant="checklist"');
    expect(close).not.toMatch(/allClear[^\n]*currency/i);
    expect(read('pages/commander/reports/daily-summary.js')).toContain('variant="section"');
  });
});
