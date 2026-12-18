/**
 * The cashier probe on a real PostgreSQL (scripts/ci/test-cashier-probe.sh).
 * The cage operations run the production handlers (cashier.js,
 * cashier/prepaid.js, cashier/membership.js) against the installed settlement
 * functions and the provisioned sandbox. The member scan and the tournament
 * routes are stand-ins that write the rows those routes write; their handlers
 * are covered by tests/unit/cashierProbeIntegration.test.js.
 */
import { readFileSync } from 'node:fs';
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { psqlClient, sql } from './psqlClient';

const gate = { dead: false };
vi.mock('../../src/lib/supabaseServerClient', async () => {
  const { psqlClient: make } = await import('./psqlClient');
  return { createClient: make };
});
vi.mock('@supabase/supabase-js', async (orig) => {
  const { psqlClient: make } = await import('./psqlClient');
  return { ...await orig(), createClient: make };
});
// One run makes 10 of the 30 cashier writes a minute allows; this file runs dozens.
vi.mock('../../src/lib/apiRateLimit', async (orig) => ({ ...await orig(), applyRateLimit: () => true }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: async () => {} }));
vi.mock('../../src/lib/commander/tableTabletAuth', async (orig) => ({ ...await orig(), broadcastTableSync: () => {} }));
process.env.COMMANDER_STAFF_SESSION_SECRET = 'postgres-proof-session-secret';

const { runCashierProbe, PROBE_VOID_REASON } = await import('../../src/lib/probe/cashierProbe.mjs');
const { buildInvokers } = await import('../../pages/api/internal/cashier-probe.js');
const { classifyCashTxType, summarizeCashierDay } = await import('../../pages/api/cashier');
const { memberTagFor } = await import('../../pages/api/cashier/title31');
const { signStaffSession } = await import('../../src/lib/commander/auth');

const file = (name) => readFileSync(new URL(`../../scripts/sandbox/${name}`, import.meta.url), 'utf8');
/** The provisioning file as it was run in production, before the extension block existed. */
const original = () => file('provision-cashier-sandbox.sql').replace(/DO \$extend\$[\s\S]*?END \$extend\$;/, '');
const json = async (query) => JSON.parse(await sql(query));
const OPERATIONS = ['cash_buy_in', 'cash_out', 'chip_fill', 'table_credit', 'add_time', 'membership'];
const CAGE = ['postCash', 'sellTime', 'voidTime', 'sellMembership', 'voidMembership', 'voidCash'];
const ids = {};

/** Everything the probe promises to leave as it was. */
const books = () => json(`SELECT json_build_object(
  'live', (SELECT coalesce(json_agg(t.id ORDER BY t.id), '[]') FROM commander_cash_transactions t WHERE voided_at IS NULL AND type <> 'void'),
  'members', (SELECT json_agg(json_build_array(m.id, m.time_balance_minutes, m.comp_balance, m.membership_tier, m.membership_status,
     m.membership_expires, m.membership_active, m.membership_expires_at) ORDER BY m.id) FROM commander_members m),
  'live_entries', (SELECT count(*) FROM commander_tournament_entries WHERE status <> 'cancelled'))`);

function tournamentStandIns() {
  const tag = memberTagFor(ids.member);
  return {
    scan: async (_s, body) => ({ status: 200, body: { success: true, data: { member: { id: body.qr_code, first_name: 'Cashier', last_name: 'Probe' } } } }),
    register: async (_s, body) => {
      const id = await sql(`WITH e AS (INSERT INTO commander_tournament_entries(tournament_id, status, metadata)
          VALUES ('${body.tournament_id}', 'registered', '{"member_id":"${body.member_id}"}') RETURNING id)
        INSERT INTO commander_cash_transactions(venue_id, tournament_id, player_name, type, amount, payment_method, processed_by, notes, idempotency_key)
        SELECT ${ids.venue}, '${body.tournament_id}', 'Cashier Probe', 'buy_in', 11, 'cash', '${ids.staff}', '${tag} Tournament Buy-In', 'tournament_register:' || e.id FROM e
        RETURNING split_part(idempotency_key, ':', 2)`);
      return { status: 201, body: { success: true, data: { entry: { id } } } };
    },
    cancel: async (_s, body) => {
      await sql(`UPDATE commander_tournament_entries SET status='cancelled' WHERE id='${body.entry_id}'`);
      return { status: 200, body: { success: true } };
    },
  };
}

/** The probe's database client and route callers; nothing answers once gate.dead is set. */
function deps(extra = {}) {
  const client = psqlClient();
  const alive = () => { if (gate.dead) throw new Error('the function was killed'); };
  const raw = { ...buildInvokers('postgres-proof'), ...tournamentStandIns() };
  const invoke = {};
  for (const [name, fn] of Object.entries(raw)) {
    invoke[name] = async (...args) => { alive(); return extra.onCall ? extra.onCall(name, () => fn(...args)) : fn(...args); };
  }
  return {
    db: { from: (t) => { alive(); return client.from(t); }, rpc: (f, a) => { alive(); return client.rpc(f, a); } },
    rawConfig: { venueId: String(ids.venue), memberId: ids.member, tournamentId: ids.tournament, staffId: ids.staff },
    invoke, memberTagFor, classify: classifyCashTxType, summarize: summarizeCashierDay,
    prepareStaff: async (row) => signStaffSession({ id: row.id, role: row.role, venue_id: row.venue_id, user_id: null, display_name: 'Cashier Probe', auth_type: 'pin' }),
    ...(extra.now ? { now: extra.now } : {}),
  };
}
const probe = (extra) => runCashierProbe(deps(extra));
const later = () => Date.now() + 120_000;

beforeAll(async () => {
  await sql(original());
  const row = await json(`SELECT json_build_object('venue', v.id,
    'member', (SELECT id FROM commander_members WHERE venue_id = v.id), 'tournament', (SELECT id FROM commander_tournaments WHERE venue_id = v.id),
    'staff', (SELECT id FROM commander_staff WHERE venue_id = v.id)) FROM poker_venues v WHERE source = 'cashier_sandbox_probe'`);
  Object.assign(ids, row);
}, 60_000);
beforeEach(() => { gate.dead = false; });

describe('before the extension is run', () => {
  it('passes, checks the four plain operations it can, and names what it skipped', async () => {
    const start = await books();
    const report = await probe();
    expect(report.failures).toEqual([]);
    expect(report.skipped.map((s) => `${s.name} ${s.code}`)).toEqual([
      'table_credit PREREQUISITE_MISSING', 'add_time PREREQUISITE_MISSING', 'membership PREREQUISITE_MISSING',
    ]);
    expect(report.steps.map((s) => s.name)).toEqual(expect.arrayContaining(['cash_buy_in_retry', 'cash_out_undo_confirm', 'chip_fill_undo_confirm']));
    expect(await books()).toEqual(start);
  });
});

describe('the extended sandbox', () => {
  it('extending twice, then provisioning again, adds each record once', async () => {
    const counts = () => json(`SELECT json_build_object('settings', (SELECT count(*) FROM commander_venue_settings WHERE venue_id=${ids.venue}),
      'plans', (SELECT count(*) FROM commander_membership_plans WHERE venue_id=${ids.venue}), 'tables', (SELECT count(*) FROM commander_tables),
      'dealers', (SELECT count(*) FROM commander_dealers), 'rotations', (SELECT count(*) FROM commander_dealer_rotations),
      'venues', (SELECT count(*) FROM poker_venues), 'members', (SELECT count(*) FROM commander_members WHERE venue_id=${ids.venue}))`);
    await sql(file('extend-cashier-sandbox.sql'));
    const once = await counts();
    expect(once).toEqual({ settings: 1, plans: 1, tables: 1, dealers: 1, rotations: 1, venues: 3, members: 1 });
    await sql(file('extend-cashier-sandbox.sql'));
    await sql(file('provision-cashier-sandbox.sql'));
    expect(await counts()).toEqual(once);
    const audit = await json(`SELECT commander_floor_sandbox_audit(${ids.venue})`);
    expect(audit).toMatchObject({ venue_is_sandbox: true, tables_not_sandbox: 0, dealers_not_sandbox: 0, open_rotations: 0 });
  });

  it('runs and undoes all six operations: nothing skipped, the books exactly as before', async () => {
    const start = await books();
    const report = await probe();
    expect(report.failures).toEqual([]);
    expect(report.skipped).toEqual([]);
    for (const name of OPERATIONS) {
      expect(report.steps.map((s) => s.name)).toEqual(expect.arrayContaining([name, `${name}_confirm`, `${name}_undo`, `${name}_undo_confirm`]));
    }
    expect(await books()).toEqual(start);
    // The prepaid and membership functions wrote their own void audit rows.
    expect(await json(`SELECT json_agg(kind ORDER BY kind) FROM (SELECT DISTINCT split_part(notes, ' ', 5) kind FROM commander_cash_transactions WHERE type='void') x`)).toEqual(['Membership:', 'Time']);
  });

  it('a membership with time left, card time and comps all come back to the minute', async () => {
    await sql(`UPDATE commander_members SET membership_tier='weekly', membership_expires=now()+interval '3 days 1 minute',
      membership_expires_at=now()+interval '3 days 1 minute', time_balance_minutes=45, comp_balance=12.5 WHERE id='${ids.member}'`);
    const start = await books();
    const report = await probe();
    expect(report.failures).toEqual([]);
    expect(await books()).toEqual(start);
    await sql(`UPDATE commander_members SET membership_tier='standard', membership_expires=NULL, membership_expires_at=NULL,
      time_balance_minutes=0, comp_balance=0 WHERE id='${ids.member}'`);
  });

  it('with the marker set a missing prerequisite is a failure, not a skip', async () => {
    await sql(`UPDATE commander_membership_plans SET is_active=false WHERE venue_id=${ids.venue}`);
    const report = await probe();
    await sql(`UPDATE commander_membership_plans SET is_active=true WHERE venue_id=${ids.venue}`);
    expect(report.failures).toEqual([expect.objectContaining({ name: 'membership', code: 'PREREQUISITE_MISSING' })]);
  });
});

describe('a run that breaks part way', () => {
  it('an operation that committed but never answered is undone in the same run', async () => {
    for (const lost of ['sellTime', 'sellMembership', 'postCash']) {
      const start = await books();
      const report = await probe({ onCall: async (name, go) => {
        const res = await go();
        if (name === lost) throw new Error('the answer was lost');
        return res;
      } });
      expect(report.ok).toBe(false);
      expect(await books()).toEqual(start);
    }
  }, 60_000);

  it('a run killed after any cage or tournament call is cleaned by the next one', async () => {
    let total = 0;
    await probe({ onCall: (_n, go) => { total += 1; return go(); } });
    expect(total).toBe(17);
    const start = await books();
    for (let stop = 1; stop <= total; stop += 1) {
      let n = 0;
      gate.dead = false;
      const killed = await probe({ onCall: async (_name, go) => {
        const res = await go();
        n += 1;
        if (n === stop) gate.dead = true;
        return res;
      } });
      gate.dead = false;
      const dirty = JSON.stringify(await books()) !== JSON.stringify(start);
      expect(killed.ok).toBe(false);
      const next = await probe({ now: later });
      // The next run says so when it had to clean up, and finishes its own checks.
      expect(next.failures.map((f) => f.code).every((c) => ['LEFTOVER_ENTRY', 'LEFTOVER_LEDGER_ROW'].includes(c))).toBe(true);
      expect(next.ok).toBe(!dirty);
      expect(next.skipped).toEqual([]);
      expect(await books()).toEqual(start);
    }
  }, 300_000);

  it('a void the cage refuses stops further operations; the next run finishes the undo', async () => {
    const start = await books();
    const called = [];
    const report = await probe({ onCall: async (name, go) => {
      if (CAGE.includes(name)) called.push(name);
      return name === 'voidTime' ? { status: 500, body: { success: false, error: 'Prepaid Card Operation Unconfirmed' } } : go();
    } });
    expect(report.failures.map((f) => f.name)).toEqual(['add_time_undo', 'add_time_undo_confirm']);
    expect(report.skipped).toEqual([expect.objectContaining({ name: 'membership', code: 'STOPPED' })]);
    expect(called).not.toContain('sellMembership');
    await probe({ now: later });
    expect(await books()).toEqual(start);
  });
});

describe('rows that are not the probe\'s', () => {
  it('are never voided, in the sandbox or in a real room, and a run still in progress is left alone', async () => {
    const tag = memberTagFor(ids.member);
    const other = '99999999-9999-4999-8999-999999999999';
    const add = (venue, staff, key, notes = '', type = 'buy_in') => sql(`INSERT INTO commander_cash_transactions(venue_id, player_name, type, amount, payment_method, processed_by, notes, idempotency_key, created_at)
      VALUES (${venue}, 'Someone', '${type}', 5, 'cash', '${staff}', '${notes}', '${key}', now() - interval '1 hour') RETURNING id`);
    await add(ids.venue, other, `cashier:${ids.venue}:cashier-probe:someone-else`, tag);
    await add(ids.venue, ids.staff, `cashier:${ids.venue}:typed-by-hand`, tag);
    await add(ids.venue, ids.staff, `cashier:${ids.venue}:prepaid_${other}`, 'Time Purchase: 60 minutes', 'time_purchase');
    await add(1, ids.staff, `cashier:1:cashier-probe:real-room`, tag);
    const start = await books();
    expect((await probe()).failures).toEqual([]);
    expect(await books()).toEqual(start);

    await sql(`INSERT INTO commander_cash_transactions(venue_id, player_name, type, amount, payment_method, processed_by, notes, idempotency_key)
      VALUES (${ids.venue}, 'Cashier Probe', 'cash_out', 10, 'cash', '${ids.staff}', '${tag}', 'cashier:${ids.venue}:cashier-probe:running:cash_out')`);
    const during = await books();
    const second = await probe();
    expect(second).toMatchObject({ ok: false, refused: true });
    expect(second.failures).toEqual([expect.objectContaining({ name: 'no_run_in_progress', code: 'RUN_IN_PROGRESS' })]);
    expect(await books()).toEqual(during);
  });

  it('every row the probe voided carries its reason', async () => {
    expect(await sql(`SELECT count(*) FROM commander_cash_transactions WHERE voided_at IS NOT NULL AND void_reason IS DISTINCT FROM '${PROBE_VOID_REASON}'`)).toBe('0');
  });
});
