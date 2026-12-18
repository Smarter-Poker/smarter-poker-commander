/**
 * The cashier probe core (src/lib/probe/cashierProbe.mjs, 2026-12-18).
 *
 * The database is the in-memory stand-in; the four route invokers are fakes
 * that write what the real routes write (an entry, a [MEMBER:] tagged buy-in
 * row keyed tournament_register:<entry>, a void, a cancel). What is under test
 * is the probe's own contract: the order of calls, the sandbox refusal (no
 * write ever reaches a non-sandbox venue), a pass/fail with timing for every
 * step, and that an entry it made is always undone.
 */
import { describe, it, expect, vi } from 'vitest';
import { createMemoryDb } from './helpers/memoryDb';
import { runCashierProbe, evaluateCashierSandbox, parseProbeConfig } from '../../src/lib/probe/cashierProbe.mjs';
import { memberTagFor } from '../../pages/api/cashier/title31';

const VENUE = 9001;
const MEMBER = '11111111-1111-4111-8111-111111111111';
const TOURNEY = '22222222-2222-4222-8222-222222222222';
const STAFF = '33333333-3333-4333-8333-333333333333';
const ENTRY = '44444444-4444-4444-8444-444444444444';
const rawConfig = { venueId: String(VENUE), memberId: MEMBER, tournamentId: TOURNEY, staffId: STAFF };

/** The sandbox audit RPC as the database answers it (migration 20261211203500). */
function installAudit(db) {
  db.rpcHandlers.commander_floor_sandbox_audit = ({ p_venue }) => {
    const v = (db.tables.poker_venues || []).find((r) => String(r.id) === String(p_venue));
    if (db.failTables.poker_venues) return { data: null, error: { message: 'audit failed' } };
    return { data: v ? { venue_id: p_venue, venue_found: true, venue_is_sandbox: v.is_sandbox } : { venue_id: p_venue, venue_found: false, venue_is_sandbox: false }, error: null };
  };
  return db;
}

function seed(overrides = {}) {
  return installAudit(createMemoryDb({
    poker_venues: [{ id: VENUE, is_sandbox: true, ...overrides.venue }],
    commander_tournaments: [{ id: TOURNEY, venue_id: VENUE, name: 'Probe Event', status: 'registration', buyin_amount: 5, buyin_fee: 1, ...overrides.tournament }],
    commander_members: [{ id: MEMBER, venue_id: VENUE, user_id: null, first_name: 'Cage', last_name: 'Probe', membership_status: 'active', test_batch: null, ...overrides.member }],
    commander_staff: [{ id: STAFF, venue_id: VENUE, role: 'cashier', is_active: true, display_name: 'Probe', ...overrides.staff }],
    commander_tournament_entries: overrides.entries || [],
    commander_cash_transactions: overrides.cash || [],
  }));
}

/** Fakes that behave like the routes on the happy path. */
function invokers(db, fail = {}) {
  const calls = [];
  const t = db.tables;
  return {
    calls,
    scan: vi.fn(async (_s, body) => {
      calls.push('scan');
      if (fail.scan) return { status: 404, body: { success: false, error: 'Member Not Found' } };
      return { status: 200, body: { success: true, data: { member: { id: body.qr_code, first_name: 'Cage', last_name: 'Probe' } } } };
    }),
    register: vi.fn(async (_s, body) => {
      calls.push('register');
      if (fail.register) return { status: 400, body: { success: false, error: { code: 'ALREADY_REGISTERED', message: 'Already Registered' } } };
      t.commander_tournament_entries.push({ id: ENTRY, tournament_id: body.tournament_id, status: 'registered', metadata: { member_id: body.member_id } });
      if (!fail.noCashRow) {
        t.commander_cash_transactions.push({
          id: 'cash-1', venue_id: VENUE, tournament_id: body.tournament_id, type: 'buy_in', amount: fail.wrongAmount ? 5 : 6,
          notes: `${fail.noTag ? '' : `${memberTagFor(body.member_id)} `}Tournament: Probe Event (ID: ${ENTRY})`,
          voided_at: null, idempotency_key: `tournament_register:${ENTRY}`,
        });
      }
      return { status: 201, body: { success: true, data: { entry: { id: ENTRY } } } };
    }),
    voidCash: vi.fn(async (_s, body) => {
      calls.push('void');
      if (fail.void) return { status: 403, body: { success: false, code: 'MANAGER_APPROVAL_REQUIRED', error: 'Manager Approval Required' } };
      const row = t.commander_cash_transactions.find((r) => r.id === body.transaction_id);
      row.voided_at = '2026-12-18T00:00:00Z';
      return { status: 200, body: { success: true, data: row } };
    }),
    cancel: vi.fn(async (_s, body) => {
      calls.push('cancel');
      if (fail.cancel) return { status: 500, body: { success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } } };
      const row = t.commander_tournament_entries.find((r) => r.id === body.entry_id);
      row.status = 'cancelled';
      return { status: 200, body: { success: true, refund: { voided_count: 0 } } };
    }),
  };
}

const run = (db, invoke, extra = {}) => runCashierProbe({ db: db.client, rawConfig, invoke, memberTagFor, runId: 'run-1', ...extra });

describe('cashier probe: happy path', () => {
  it('scans, registers, confirms, voids, cancels and proves the undo, with timing per step', async () => {
    const db = seed();
    const invoke = invokers(db);
    const report = await run(db, invoke);
    expect(report.ok).toBe(true);
    expect(invoke.calls).toEqual(['scan', 'register', 'void', 'cancel']);
    expect(report.steps.map((s) => s.name)).toEqual([
      'sandbox_guard', 'no_leftover_entry', 'scan_member', 'register', 'confirm_entry', 'confirm_buy_in_row',
      'undo_read_cash_row', 'undo_void_cash_row', 'undo_cancel_entry', 'confirm_undo',
    ]);
    for (const s of report.steps) expect(typeof s.ms).toBe('number');
    expect(invoke.register.mock.calls[0][1]).toMatchObject({ member_id: MEMBER, payment_method: 'cash', idempotency_key: 'cashier-probe:run-1', player_name: 'Cage Probe' });
    expect(invoke.scan.mock.calls[0][1]).toMatchObject({ qr_code: MEMBER, venue_id: VENUE, record_visit: false });
    expect(report.runbook).toBe('docs/runbooks/cashier.md');
  });

  it('hands every route the staff context prepareStaff built', async () => {
    const db = seed();
    const invoke = invokers(db);
    await run(db, invoke, { prepareStaff: async (row) => ({ signed: row.id }) });
    for (const fn of [invoke.scan, invoke.register, invoke.voidCash, invoke.cancel]) expect(fn.mock.calls[0][0]).toEqual({ signed: STAFF });
  });
});

describe('cashier probe: sandbox refusal (never touches a non-sandbox venue)', () => {
  const refusals = [
    ['venue not flagged sandbox', { venue: { is_sandbox: false } }, /not flagged sandbox/],
    ['tournament in another venue', { tournament: { venue_id: 1 } }, /tournament belongs to another venue/],
    ['member in another venue', { member: { venue_id: 1 } }, /member belongs to another venue/],
    ['staff in another venue', { staff: { venue_id: 1 } }, /staff row belongs to another venue/],
    ['staff without a cage role', { staff: { role: 'dealer' } }, /cannot take cage money/],
    ['member linked to an account', { member: { user_id: 'u-1' } }, /linked to a player account/],
    ['tournament already running', { tournament: { status: 'running' } }, /not open for registration/],
    ['free tournament', { tournament: { buyin_amount: 0, buyin_fee: 0 } }, /no buy-in/],
    ['the floor sandbox venue', { member: { test_batch: 'floor-sandbox' } }, /floor sandbox/],
  ];
  for (const [label, overrides, reason] of refusals) {
    it(`refuses (${label}) without invoking any route`, async () => {
      const db = seed(overrides);
      const invoke = invokers(db);
      const report = await run(db, invoke);
      expect(report.ok).toBe(false);
      expect(report.refused).toBe(true);
      expect(report.failures[0]).toMatchObject({ name: 'sandbox_guard', code: 'SANDBOX_REFUSED' });
      expect(report.failures[0].detail).toMatch(reason);
      expect(invoke.calls).toEqual([]);
      expect(db.writes).toEqual([]);
    });
  }

  it('refuses a venue that does not exist', async () => {
    const db = seed();
    db.tables.poker_venues = [];
    const invoke = invokers(db);
    const report = await run(db, invoke);
    expect(report.refused).toBe(true);
    expect(invoke.calls).toEqual([]);
  });

  it('refuses when the env is not set, naming only variable names', async () => {
    const db = seed();
    const invoke = invokers(db);
    const report = await runCashierProbe({ db: db.client, rawConfig: { venueId: '', memberId: 'x' }, invoke, memberTagFor });
    expect(report.refused).toBe(true);
    expect(report.failures[0].code).toBe('PROBE_NOT_CONFIGURED');
    expect(report.failures[0].detail).toMatch(/CASHIER_PROBE_VENUE_ID/);
    expect(invoke.calls).toEqual([]);
  });

  it('refuses when the guard cannot read the database', async () => {
    const db = seed();
    db.failTables.poker_venues = true;
    const invoke = invokers(db);
    const report = await run(db, invoke);
    expect(report.failures[0]).toMatchObject({ name: 'sandbox_guard', code: 'PROBE_EXCEPTION' });
    expect(invoke.calls).toEqual([]);
  });

  it('pure guard: every rule holds for a clean sandbox', () => {
    const cfg = parseProbeConfig(rawConfig).config;
    expect(evaluateCashierSandbox(cfg, {
      venue: { is_sandbox: true }, floorSandboxMembers: 0,
      tournament: { venue_id: VENUE, status: 'scheduled', buyin_amount: 1 },
      member: { venue_id: VENUE }, staff: { venue_id: VENUE, is_active: true, role: 'manager' },
    })).toEqual({ ok: true, reasons: [] });
    expect(evaluateCashierSandbox(cfg, {}).ok).toBe(false);
  });
});

describe('cashier probe: each failing step', () => {
  it('scan refused: stops before any write', async () => {
    const db = seed();
    const invoke = invokers(db, { scan: true });
    const report = await run(db, invoke);
    expect(report.failures.map((f) => f.name)).toEqual(['scan_member']);
    expect(invoke.calls).toEqual(['scan']);
  });

  it('registration refused: reports the route code, nothing to undo', async () => {
    const db = seed();
    const invoke = invokers(db, { register: true });
    const report = await run(db, invoke);
    expect(report.failures).toEqual([expect.objectContaining({ name: 'register', code: 'ALREADY_REGISTERED' })]);
    expect(invoke.calls).toEqual(['scan', 'register']);
  });

  it('missing buy-in row fails the confirm and still cancels the entry', async () => {
    const db = seed();
    const invoke = invokers(db, { noCashRow: true });
    const report = await run(db, invoke);
    expect(report.failures.map((f) => f.code)).toEqual(['BUY_IN_ROW_MISSING']);
    expect(invoke.calls).toEqual(['scan', 'register', 'cancel']);
    expect(db.tables.commander_tournament_entries[0].status).toBe('cancelled');
  });

  it('buy-in row without the member tag or with the wrong amount fails the confirm', async () => {
    const db = seed();
    const report = await run(db, invokers(db, { noTag: true, wrongAmount: true }));
    const f = report.failures.find((x) => x.name === 'confirm_buy_in_row');
    expect(f.code).toBe('BUY_IN_ROW_WRONG');
    expect(f.detail).toMatch(/member tag missing/);
    expect(f.detail).toMatch(/amount 5, expected 6/);
  });

  it('void refused: the entry is still cancelled and the undo is reported incomplete', async () => {
    const db = seed();
    const invoke = invokers(db, { void: true });
    const report = await run(db, invoke);
    expect(report.failures.map((f) => f.name)).toEqual(['undo_void_cash_row', 'confirm_undo']);
    expect(report.failures[0].code).toBe('MANAGER_APPROVAL_REQUIRED');
    expect(report.failures[1].detail).toMatch(/still live/);
    expect(invoke.calls).toEqual(['scan', 'register', 'void', 'cancel']);
  });

  it('cancel fails: reported, and confirm_undo names the live entry', async () => {
    const db = seed();
    const report = await run(db, invokers(db, { cancel: true }));
    expect(report.failures.map((f) => f.name)).toEqual(['undo_cancel_entry', 'confirm_undo']);
    expect(report.failures[1].detail).toMatch(/entry is registered/);
  });

  it('a live entry left by an earlier run fails the run and is undone first', async () => {
    const leftover = '55555555-5555-4555-8555-555555555555';
    const db = seed({
      entries: [{ id: leftover, tournament_id: TOURNEY, status: 'registered', metadata: { member_id: MEMBER } }],
      cash: [{ id: 'old-cash', venue_id: VENUE, tournament_id: TOURNEY, type: 'buy_in', amount: 6, voided_at: null, idempotency_key: `tournament_register:${leftover}` }],
    });
    const invoke = invokers(db);
    const report = await run(db, invoke);
    expect(report.ok).toBe(false);
    expect(report.failures.map((f) => f.code)).toEqual(['LEFTOVER_ENTRY']);
    expect(invoke.calls).toEqual(['void', 'cancel', 'scan', 'register', 'void', 'cancel']);
    expect(db.tables.commander_tournament_entries.find((e) => e.id === leftover).status).toBe('cancelled');
    expect(db.tables.commander_cash_transactions.find((c) => c.id === 'old-cash').voided_at).toBeTruthy();
  });

  it('a route that throws is a failed step, not a crashed probe', async () => {
    const db = seed();
    const invoke = invokers(db);
    invoke.scan = vi.fn(async () => { throw new Error('boom'); });
    const report = await run(db, invoke);
    expect(report.failures[0]).toMatchObject({ name: 'scan_member', code: 'PROBE_EXCEPTION', detail: 'boom' });
  });
});
