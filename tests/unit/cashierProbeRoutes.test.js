/**
 * /api/internal/cashier-probe and /api/internal/cage-reconciliation: the
 * contract the Open Claw dispatcher relies on (2026-12-18). Cores are mocked;
 * under test are auth (hub ticket or CRON_SECRET, loud 503 when neither is
 * configured), the cron_execution_log record, 200/500 by outcome with the
 * runbook named, and how the probe calls the real route handlers.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mintProbeTicket } from '../../src/lib/probe/ticket.js';
import { promiseLike } from './helpers/memoryDb';

const probe = { report: null, deps: null, throws: null };
const recon = { report: null, deps: null, throws: null };
vi.mock('../../src/lib/probe/cashierProbe.mjs', async (orig) => ({
  ...await orig(),
  runCashierProbe: vi.fn(async (deps) => {
    probe.deps = deps;
    if (probe.throws) throw probe.throws;
    return probe.report;
  }),
}));
vi.mock('../../src/lib/commander/cageReconciliationCheck', async (orig) => ({
  ...await orig(),
  runCageReconciliation: vi.fn(async (_db, deps) => {
    recon.deps = deps;
    if (recon.throws) throw recon.throws;
    return recon.report;
  }),
}));
const watch = { result: null, calls: 0 };
vi.mock('../../src/lib/commander/cageExceptionWatchRead', async (orig) => ({
  ...await orig(),
  cageExceptionFlagsForLog: vi.fn(async () => { watch.calls += 1; return watch.result; }),
}));
const ctr = { result: null, calls: 0 };
vi.mock('../../src/lib/commander/ctrTracking', async (orig) => ({
  ...await orig(),
  runNightlyCtrTracking: vi.fn(async () => { ctr.calls += 1; return ctr.result; }),
}));
const rollup = { result: null, calls: 0, deps: null };
vi.mock('../../src/lib/commander/dailyAnalyticsRollup', async (orig) => ({
  ...await orig(),
  runNightlyAnalyticsRollup: vi.fn(async (_db, deps) => { rollup.calls += 1; rollup.deps = deps; return rollup.result; }),
}));
const db = { inserts: [] };
vi.mock('../../src/lib/supabaseServerClient', () => ({
  createClient: () => ({
    from: (table) => ({ insert: (row) => { db.inserts.push({ table, row }); return promiseLike({ error: null }); } }),
  }),
}));

function mockRes() {
  const res = { statusCode: 200, headers: {}, body: null };
  res.setHeader = (k, v) => { res.headers[k] = v; };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  return res;
}
const ticketReq = () => ({ method: 'GET', headers: { 'x-probe-ticket': mintProbeTicket('jwt-secret') } });

beforeEach(() => {
  vi.resetModules();
  db.inserts = [];
  recon.throws = null;
  probe.throws = null;
  process.env.SUPABASE_JWT_SECRET = 'jwt-secret';
  process.env.CRON_SECRET = 'cron-secret';
  process.env.COMMANDER_STAFF_SESSION_SECRET = 'unit-staff-session-secret';
  probe.report = { ok: true, refused: false, steps: [{ name: 'register', ok: true, ms: 3, detail: '' }], failures: [], elapsed_ms: 3 };
  recon.report = { ok: true, venues_seen: 2, checked: 2, findings: [], errors: [], legs_unavailable: {} };
  ctr.calls = 0;
  ctr.result = { ok: true, venues: 2, days_checked: 6, ctrs_recorded: 1, alerts_logged: 0, open_overdue: 0, errors: [] };
  rollup.calls = 0;
  rollup.result = { ok: true, venues: 1, days_stored: 1, days_left: 0, errors: [] };
  watch.calls = 0;
  watch.result = { ok: true, flags: [], errors: [], venues_checked: 2, skipped_for_time: 0 };
});

for (const [route, jobName] of [
  ['cashier-probe', '/commander/internal/cashier-probe'],
  ['cage-reconciliation', '/commander/internal/cage-reconciliation'],
]) {
  describe(`/api/internal/${route}: auth and run record`, { timeout: 25_000 }, () => {
    const load = async () => (await import(`../../pages/api/internal/${route}.js`)).default;

    it('rejects non-GET', async () => {
      const res = mockRes();
      await (await load())({ method: 'POST', headers: {} }, res);
      expect(res.statusCode).toBe(405);
    });

    it('503 (never a silent pass) when neither secret is configured', async () => {
      delete process.env.SUPABASE_JWT_SECRET;
      delete process.env.CRON_SECRET;
      const res = mockRes();
      await (await load())(ticketReq(), res);
      expect(res.statusCode).toBe(503);
    });

    it('401 without a ticket or bearer, and runs nothing', async () => {
      const res = mockRes();
      await (await load())({ method: 'GET', headers: { authorization: 'Bearer wrong' } }, res);
      expect(res.statusCode).toBe(401);
      expect(db.inserts).toEqual([]);
    });

    it('accepts the hub ticket and the CRON_SECRET bearer; 200 records success', async () => {
      const res = mockRes();
      await (await load())(ticketReq(), res);
      expect(res.statusCode).toBe(200);
      expect(res.body.auth).toBe('hub-ticket');
      expect(db.inserts).toEqual([expect.objectContaining({ table: 'cron_execution_log', row: expect.objectContaining({ job_name: jobName, status: 'success' }) })]);
      const res2 = mockRes();
      await (await load())({ method: 'GET', headers: { authorization: 'Bearer cron-secret' } }, res2);
      expect(res2.body.auth).toBe('cron-secret');
    });
  });
}

describe('/api/internal/cashier-probe: outcome and wiring', () => {
  const load = async () => import('../../pages/api/internal/cashier-probe.js');

  it('a failing step answers 500 with the code, the step and the runbook, and records the error', async () => {
    probe.report = {
      ok: false, refused: true, elapsed_ms: 1,
      steps: [{ name: 'sandbox_guard', ok: false, ms: 1, detail: 'venue 5 is not flagged sandbox', code: 'SANDBOX_REFUSED' }],
      failures: [{ name: 'sandbox_guard', ok: false, ms: 1, detail: 'venue 5 is not flagged sandbox', code: 'SANDBOX_REFUSED' }],
    };
    const res = mockRes();
    await (await load()).default(ticketReq(), res);
    expect(res.statusCode).toBe(500);
    expect(res.body).toMatchObject({ ok: false, failure_code: 'SANDBOX_REFUSED', failed_steps: ['sandbox_guard SANDBOX_REFUSED'], runbook: 'docs/runbooks/cashier.md' });
    expect(res.body.message).toMatch(/docs\/runbooks\/cashier\.md/);
    expect(db.inserts[0].row).toMatchObject({ status: 'error' });
    expect(db.inserts[0].row.error).toMatch(/runbook docs\/runbooks\/cashier\.md/);
  });

  it('reads config only from the four env var names and signs a staff session for the probe staff row', async () => {
    process.env.CASHIER_PROBE_VENUE_ID = '77';
    const res = mockRes();
    await (await load()).default(ticketReq(), res);
    expect(Object.keys(probe.deps.rawConfig)).toEqual(['venueId', 'memberId', 'tournamentId', 'staffId']);
    expect(probe.deps.rawConfig.venueId).toBe('77');
    const session = await probe.deps.prepareStaff({ id: 's-1', role: 'cashier', venue_id: 77, display_name: 'Probe' });
    expect(session).toMatchObject({ id: 's-1', role: 'cashier', venue_id: 77, user_id: null });
    expect(typeof session.sig).toBe('string');
    // The session never appears in the response.
    expect(JSON.stringify(res.body)).not.toContain(session.sig);
  });

  it('a skipped step is a pass that is named, never counted as passed', async () => {
    probe.report = {
      ok: true, refused: false, elapsed_ms: 1, failures: [],
      steps: [{ name: 'cash_out', ok: true, ms: 1, detail: '' }, { name: 'add_time', ok: true, skipped: true, ms: 0, detail: 'no rate', code: 'PREREQUISITE_MISSING' }],
    };
    const res = mockRes();
    await (await load()).default(ticketReq(), res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toMatchObject({ passed: 1, failed: 0, skipped: ['add_time: no rate'] });
    expect(typeof probe.deps.classify).toBe('function');
    expect(typeof probe.deps.summarize).toBe('function');
    expect(Object.keys(probe.deps.invoke).sort()).toEqual([
      'addon', 'cancel', 'drawer', 'fillTicket', 'listDrawers', 'listTickets', 'lookupAttempt', 'payPayout', 'postCash', 'rebuy', 'recordPayout',
      'register', 'scan', 'sellMembership', 'sellTime', 'signReceipt', 'title31', 'verifyReceipt', 'voidCash', 'voidMembership', 'voidPayout', 'voidTime',
    ]);
  });

  it('a probe that cannot run at all is a 500, never a pass', async () => {
    probe.throws = new Error('no signing secret');
    const res = mockRes();
    await (await load()).default(ticketReq(), res);
    expect(res.statusCode).toBe(500);
    expect(res.body.failure_code).toBe('PROBE_UNAVAILABLE');
    expect(db.inserts[0].row.status).toBe('error');
  });

  it('callRoute hands the handler the session header, method, url and query, and returns its answer', async () => {
    const { callRoute } = await load();
    let seen = null;
    const out = await callRoute(async (req, res) => { seen = req; res.status(201).json({ success: true }); }, {
      method: 'POST', url: '/api/commander/tournaments/t-1/register', query: { id: 't-1' }, body: { a: 1 }, session: { id: 's' }, requestId: 'r',
    });
    expect(out).toEqual({ status: 201, body: { success: true } });
    expect(JSON.parse(seen.headers['x-staff-session'])).toEqual({ id: 's' });
    expect(seen.query).toEqual({ id: 't-1' });
  });
});

describe('/api/internal/cage-reconciliation: outcome', { timeout: 25_000 }, () => {
  const load = async () => (await import('../../pages/api/internal/cage-reconciliation.js')).default;

  it('records CTRs every night, even when the reconciliation cannot run, and keeps the result on the run record', async () => {
    const clean = mockRes();
    await (await load())(ticketReq(), clean);
    expect(clean.statusCode).toBe(200);
    expect(clean.body.ctr_tracking).toMatchObject({ ctrs_recorded: 1 });
    recon.throws = new Error('no database');
    const broken = mockRes();
    await (await load())(ticketReq(), broken);
    expect(broken.statusCode).toBe(500);
    expect(ctr.calls).toBe(2);
    expect(db.inserts.at(-1).row.result.ctr_tracking).toMatchObject({ ctrs_recorded: 1 });
  });

  it('a venue whose cash could not be read for CTRs fails the run', async () => {
    ctr.result = { ...ctr.result, ok: false, errors: [{ venue_id: 7, error: 'CTR recording: timeout' }] };
    const res = mockRes();
    await (await load())(ticketReq(), res);
    expect(res.statusCode).toBe(500);
    expect(res.body.failure_code).toBe('VENUE_UNREADABLE');
    expect(db.inserts.at(-1).row.error).toContain('CTR recording: timeout');
  });

  it('stores daily analytics every night with the Refresh calculation, and a day it could not store fails the run', async () => {
    const clean = mockRes();
    await (await load())(ticketReq(), clean);
    expect(clean.body.analytics_rollup).toMatchObject({ days_stored: 1 });
    expect(rollup.deps.rollUpDay).toBe((await import('../../pages/api/analytics/daily')).rollUpVenueDay);
    recon.throws = new Error('no database');
    await (await load())(ticketReq(), mockRes());
    expect(rollup.calls).toBe(2);
    expect(db.inserts.at(-1).row.result.analytics_rollup).toMatchObject({ days_stored: 1 });
    recon.throws = null;
    rollup.result = { ...rollup.result, ok: false, errors: [{ venue_id: 1996, error: 'Daily Analytics: 2026-12-25: timeout' }] };
    const broken = mockRes();
    await (await load())(ticketReq(), broken);
    expect(broken.statusCode).toBe(500);
    expect(db.inserts.at(-1).row.error).toContain('Daily Analytics: 2026-12-25: timeout');
  });

  it('passes the ledger classifier to the check', async () => {
    await (await load())(ticketReq(), mockRes());
    expect(typeof recon.deps.classify).toBe('function');
  });

  it('hands in the cashier\'s own Title 31 member code, not a copy', async () => {
    await (await load())(ticketReq(), mockRes());
    const title31 = await import('../../pages/api/cashier/title31');
    expect(recon.deps.title31).toEqual({
      columns: title31.TITLE31_ROW_COLUMNS,
      resolveLinkedMembers: title31.resolveLinkedMembers,
      ownerOf: title31.title31OwnerOf,
      aggregate: title31.aggregateAsOnePlayer,
      historyLimit: title31.MEMBER_HISTORY_LIMIT,
    });
  });

  it('a Title 31 member finding answers 500 naming the member, both totals and the runbook', async () => {
    const member = 'aaaaaaaa-0000-4000-8000-000000000001';
    recon.report = {
      ok: false, venues_seen: 1, checked: 1, errors: [], legs_unavailable: {},
      findings: [{
        venue_id: 7, business_date: '2026-12-17', member_id: member, check: 'title31_by_member', reference: 'raw_ledger',
        figures: { title31_cash_in: 60, raw_cash_in: 0, title31_cash_out: 0, raw_cash_out: 0 },
        disagreeing: ['title31_cash_in'], direction: { cash_in: 'title31_higher' }, spread: 60,
      }],
    };
    const res = mockRes();
    await (await load())(ticketReq(), res);
    expect(res.statusCode).toBe(500);
    expect(res.body.failure_code).toBe('TITLE31_BY_MEMBER_DISAGREE');
    expect(db.inserts[0].row.error).toMatch(new RegExp(`venue 7 2026-12-17 member ${member}: title31_cash_in disagree \\(title31_cash_in 60, raw_cash_in 0`));
  });

  it('findings answer 500 with each venue-day, the four numbers and the runbook', async () => {
    recon.report = {
      ok: false, venues_seen: 1, checked: 1, errors: [], legs_unavailable: {},
      findings: [{ venue_id: 7, business_date: '2026-12-17', figures: { close_day: 600, z_report: 600, raw_ledger: 595 }, disagreeing: ['raw_ledger'], reference: 'close_day', spread: 5 }],
    };
    const res = mockRes();
    await (await load())(ticketReq(), res);
    expect(res.statusCode).toBe(500);
    expect(res.body.failure_code).toBe('DRAWER_FIGURES_DISAGREE');
    expect(res.body.findings).toHaveLength(1);
    expect(db.inserts[0].row.error).toMatch(/venue 7 2026-12-17: raw_ledger disagree \(close_day 600, z_report 600, raw_ledger 595\)/);
    expect(db.inserts[0].row.error).toMatch(/docs\/runbooks\/cashier\.md/);
  });

  it('keeps yesterday\'s cage exception flags on the run record, and they never fail a clean run', async () => {
    watch.result = {
      ok: true, errors: [], venues_checked: 1, skipped_for_time: 0,
      flags: [{ venue_id: 7, business_date: '2026-12-21', staff_id: 's-1', metric: 'quick_voids', metric_name: 'Quick Voids', today: 3, basis: 1, reason: 'Above 2x the 28-day basis', row_ids: ['r1'] }],
    };
    const res = mockRes();
    await (await load())(ticketReq(), res);
    expect(watch.calls).toBe(1);
    expect(res.statusCode).toBe(200);
    expect(res.body.cage_exceptions.flags).toHaveLength(1);
    expect(db.inserts[0].row.status).toBe('success');
    expect(JSON.stringify(db.inserts[0].row)).toMatch(/quick_voids/);
  });

  it('an unreadable exception watch is reported on the record and still never fails the run', async () => {
    watch.result = { ok: false, flags: [], errors: [{ error: 'Cage Exception Watch Could Not List Venues: down' }], venues_checked: 0, skipped_for_time: 0 };
    const res = mockRes();
    await (await load())(ticketReq(), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.cage_exceptions.ok).toBe(false);
  });

  it('the flags ride along on a failing run too', async () => {
    recon.report = {
      ok: false, venues_seen: 1, checked: 1, errors: [], legs_unavailable: {},
      findings: [{ venue_id: 7, business_date: '2026-12-17', figures: { close_day: 600, z_report: 600, raw_ledger: 595 }, disagreeing: ['raw_ledger'], reference: 'close_day', spread: 5 }],
    };
    const res = mockRes();
    await (await load())(ticketReq(), res);
    expect(res.statusCode).toBe(500);
    expect(res.body.cage_exceptions).toBeDefined();
  });

  it('a check that cannot run is a 500, never a pass', async () => {
    recon.throws = new Error('db down');
    const res = mockRes();
    await (await load())(ticketReq(), res);
    expect(res.statusCode).toBe(500);
    expect(res.body.failure_code).toBe('RECONCILIATION_UNAVAILABLE');
    expect(db.inserts[0].row.status).toBe('error');
  });
});
