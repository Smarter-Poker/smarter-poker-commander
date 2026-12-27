/**
 * The cashier probe on a real PostgreSQL (scripts/ci/test-cashier-probe.sh).
 * The cage operations run the production handlers (cashier.js,
 * cashier/prepaid.js, cashier/membership.js, cashier/drawers.js,
 * cashier/fills.js, tournaments/[id]/payout.js and entries/[entryId]/pay.js)
 * against the installed settlement functions, the installed drawer migrations
 * and the provisioned sandbox. The member scan, registration and unregister are
 * stand-ins that write the rows those routes write; their handlers are covered
 * by tests/unit/cashierProbeIntegration.test.js. The paid rebuy and add-on run
 * the real rebuy.js and addon.js against the installed
 * commander_txn_tournament_rebuy / _addon, and the seeding adoption check calls
 * the installed commander_adopt_live_entry (2026-12-22).
 */
import { readFileSync } from 'node:fs';
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { closePsql, psqlClient, sql } from './psqlClient';

const gate = { dead: false };
vi.mock('../../src/lib/supabaseServerClient', async () => {
  const { psqlClient: make } = await import('./psqlClient');
  return { createClient: make };
});
vi.mock('@supabase/supabase-js', async (orig) => {
  const { psqlClient: make } = await import('./psqlClient');
  return { ...await orig(), createClient: make };
});
// One run makes 14 of the 30 cashier writes a minute allows (cashierProbeIntegration.test.js runs the real limiter); this file runs dozens.
vi.mock('../../src/lib/apiRateLimit', async (orig) => ({ ...await orig(), applyRateLimit: () => true }));
vi.mock('../../src/lib/commander/audit', () => ({ logAction: async () => {} }));
vi.mock('../../src/lib/commander/tableTabletAuth', async (orig) => ({ ...await orig(), broadcastTableSync: () => {} }));
process.env.COMMANDER_STAFF_SESSION_SECRET = 'postgres-proof-session-secret';

const { runCashierProbe, PROBE_VOID_REASON } = await import('../../src/lib/probe/cashierProbe.mjs');
const { buildInvokers, callRoute } = await import('../../pages/api/internal/cashier-probe.js');
const { default: cashierHandler, classifyCashTxType, summarizeCashierDay } = await import('../../pages/api/cashier');
const { default: chipPreorderHandler } = await import('../../pages/api/cashier/chip-preorder');
const { default: playerBoxesHandler } = await import('../../pages/api/cashier/player-boxes');
const { memberTagFor } = await import('../../pages/api/cashier/title31');
const { signStaffSession } = await import('../../src/lib/commander/auth');
const { runCageReconciliation } = await import('../../src/lib/commander/cageReconciliationCheck');
const { drawerRecordFindings } = await import('../../src/lib/commander/cashierDrawersRead');
const { TITLE31_READER } = await import('../../pages/api/internal/cage-reconciliation.js');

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
  'live_entries', (SELECT count(*) FROM commander_tournament_entries WHERE status <> 'cancelled'),
  'owed', (SELECT count(*) FROM commander_tournament_entries WHERE status <> 'cancelled' AND (payout_amount > 0 OR paid_at IS NOT NULL)),
  'deals', (SELECT count(*) FROM commander_tournaments WHERE jsonb_array_length(coalesce(final_payouts, '[]')) > 0),
  'open_drawers', (SELECT count(*) FROM commander_cashier_drawers WHERE status <> 'closed'),
  'tickets', (SELECT json_agg(desk_customization->'tc_config'->'chip_fills' ORDER BY venue_id) FROM commander_venue_settings),
  'opening_banks', (SELECT json_agg(desk_customization->'tc_config'->'last_open_day' ORDER BY venue_id) FROM commander_venue_settings),
  'player_boxes', (SELECT json_agg(desk_customization->'tc_config'->'player_boxes' ORDER BY venue_id) FROM commander_venue_settings),
  'dedicated_boxes', (SELECT count(*) FROM commander_player_boxes),
  'preorders', (SELECT count(*) FROM commander_floor_calls WHERE reason='chip_fill'))`);
const drawers = () => json(`SELECT coalesce(json_agg(d ORDER BY opened_at), '[]') FROM commander_cashier_drawers d WHERE venue_id=${ids.venue}`);
/** Closed drawers become yesterday's, so the next run has its own to check. */
const aNewDay = () => sql(`UPDATE commander_cashier_drawers SET business_date = business_date - 1 WHERE status='closed'`);
const DONE = expect.objectContaining({ name: 'cashier_drawer', code: 'DONE_TODAY' });

function tournamentStandIns() {
  const tag = memberTagFor(ids.member);
  return {
    scan: async (_s, body) => ({ status: 200, body: { success: true, data: { member: { id: body.qr_code, first_name: 'Cashier', last_name: 'Probe' } } } }),
    register: async (_s, body) => {
      const id = await sql(`WITH e AS (INSERT INTO commander_tournament_entries(tournament_id, status, metadata, player_name, total_invested)
          VALUES ('${body.tournament_id}', 'registered', '{"member_id":"${body.member_id}"}', 'Cashier Probe', 11) RETURNING id)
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
  const extendedInvokers = {
    setOpeningBank: (s, body) => callRoute(cashierHandler, { method: 'PATCH', url: '/api/commander/cashier', body, session: s, requestId: 'postgres-proof' }),
    readCashierSummary: (s, query) => callRoute(cashierHandler, { method: 'GET', url: '/api/commander/cashier', query, session: s, requestId: 'postgres-proof' }),
    createChipPreorder: (s, body) => callRoute(chipPreorderHandler, { method: 'POST', url: '/api/commander/cashier/chip-preorder', body, session: s, requestId: 'postgres-proof' }),
    listChipPreorders: (s, query) => callRoute(chipPreorderHandler, { method: 'GET', url: '/api/commander/cashier/chip-preorder', query, session: s, requestId: 'postgres-proof' }),
    cancelChipPreorder: (s, body) => callRoute(chipPreorderHandler, { method: 'PATCH', url: '/api/commander/cashier/chip-preorder', body, session: s, requestId: 'postgres-proof' }),
    playerBox: (s, body) => callRoute(playerBoxesHandler, { method: 'POST', url: '/api/commander/cashier/player-boxes', body, session: s, requestId: 'postgres-proof' }),
    listPlayerBoxes: (s, query) => callRoute(playerBoxesHandler, { method: 'GET', url: '/api/commander/cashier/player-boxes', query, session: s, requestId: 'postgres-proof' }),
  };
  const raw = { ...buildInvokers('postgres-proof'), ...extendedInvokers, ...tournamentStandIns() };
  const invoke = {};
  for (const [name, fn] of Object.entries(raw)) {
    invoke[name] = async (...args) => { alive(); return extra.onCall ? extra.onCall(name, (patch) => fn(args[0], { ...args[1], ...patch }), args[1]) : fn(...args); };
  }
  const withDelete = (t, base) => {
    base.delete = () => {
      const filters = [];
      const esc = (v) => `'${String(v).replaceAll("'", "''")}'`;
      const col = (c) => `"${String(c).replace(/[^a-z0-9_]/gi, '')}"`;
      const del = {
        eq(c, v) { filters.push(`${col(c)} = ${esc(v)}`); return del; },
        like(c, v) { filters.push(`${col(c)} LIKE ${esc(v)}`); return del; },
        then(ok, bad) {
          alive();
          const where = filters.length ? ` WHERE ${filters.join(' AND ')}` : '';
          return sql(`DELETE FROM public."${String(t).replace(/[^a-z0-9_]/gi, '')}"${where}`, { role: 'service_role' })
            .then(() => ({ data: [], error: null }), (e) => ({ data: null, error: { message: e.message } }))
            .then(ok, bad);
        },
      };
      return del;
    };
    return base;
  };
  return {
    db: { from: (t) => { alive(); return withDelete(t, client.from(t)); }, rpc: (f, a) => { alive(); return client.rpc(f, a); } },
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
  // The rebuy and add-on settings the production sandbox tournament needs
  // (cashierProbeCharges.mjs CHARGE_SETTINGS_REQUIRED); the provisioning SQL does not set them.
  await sql(`UPDATE commander_tournaments SET allows_rebuys=true, rebuy_amount=4, rebuy_chips=1000, max_rebuys=1,
    allows_addon=true, addon_amount=3, addon_chips=1000 WHERE id='${ids.tournament}'`);
}, 60_000);
afterAll(closePsql);
beforeEach(async () => { gate.dead = false; await aNewDay(); });

describe('before the extension is run', () => {
  it('passes, checks the four plain operations it can, and names what it skipped', async () => {
    const start = await books();
    const report = await probe();
    expect(report.failures).toEqual([]);
    expect(report.skipped.map((s) => `${s.name} ${s.code}`).sort()).toEqual([
      'add_time PREREQUISITE_MISSING', 'chip_preorder_check PREREQUISITE_MISSING', 'fill_ticket PREREQUISITE_MISSING',
      'membership PREREQUISITE_MISSING', 'opening_bank_check PREREQUISITE_MISSING', 'player_box_check PREREQUISITE_MISSING',
      'table_credit PREREQUISITE_MISSING',
    ]);
    expect(report.steps.map((s) => s.name)).toEqual(expect.arrayContaining([
      'cash_buy_in_retry', 'cash_buy_in_receipt', 'title31_check', 'cash_buy_in_receipt_voided', 'cash_out_undo_confirm', 'chip_fill_undo_confirm',
    ]));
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
    expect(once).toEqual({ settings: 1, plans: 1, tables: 3, dealers: 1, rotations: 1, venues: 3, members: 1 });
    await sql(file('extend-cashier-sandbox.sql'));
    await sql(file('provision-cashier-sandbox.sql'));
    expect(await counts()).toEqual(once);
    const audit = await json(`SELECT commander_floor_sandbox_audit(${ids.venue})`);
    expect(audit).toMatchObject({ venue_is_sandbox: true, tables_not_sandbox: 0, dealers_not_sandbox: 0, open_rotations: 0 });
  });

  it('runs and undoes all six operations: nothing skipped, the books exactly as before', async () => {
    const since = await sql('SELECT clock_timestamp()');
    const start = await books();
    const report = await probe();
    expect(report.failures).toEqual([]);
    expect(report.skipped).toEqual([]);
    expect(report.steps.find((s) => s.name === 'rebuy_seat').detail).toMatch(/^seated at table [23], seat \d$/);
    for (const name of OPERATIONS) {
      expect(report.steps.map((s) => s.name)).toEqual(expect.arrayContaining([name, `${name}_confirm`, `${name}_undo`, `${name}_undo_confirm`]));
    }
    expect(report.steps.map((s) => s.name)).toEqual(expect.arrayContaining([
      'opening_bank_check', 'chip_preorder_check', 'player_box_check',
      'adoption_check', 'adoption_undo', 'rebuy_retry', 'rebuy_undo_confirm', 'addon_retry', 'addon_undo_confirm',
    ]));
    expect(await books()).toEqual(start);
    // One row per charge however often it was sent, tagged, voided by the probe; the entry carries no adoption key.
    expect(await json(`SELECT json_agg(json_build_array(amount, rebuy_fee, notes LIKE '[MEMBER:${ids.member}] Tournament %', void_reason) ORDER BY amount DESC)
      FROM commander_cash_transactions WHERE created_at >= '${since}' AND idempotency_key ~ '^cashier-probe:[0-9a-f-]{36}:(rebuy|addon)$'`))
      .toEqual([[11, 1, true, PROBE_VOID_REASON], [5, 0, true, PROBE_VOID_REASON]]);
    expect(await sql(`SELECT count(*) FROM commander_tournament_entries WHERE metadata ?| array['probe_adoption_check','adopted_by_seeding_at','adopted_from_status']`)).toBe('0');
    // The prepaid and membership functions wrote their own void audit rows.
    expect(await json(`SELECT json_agg(kind ORDER BY kind) FROM (SELECT DISTINCT split_part(notes, ' ', 5) kind FROM commander_cash_transactions WHERE type='void') x`)).toEqual(['Membership:', 'Time']);
  });

  it('works its own drawer from open to count, one closed drawer per business day', async () => {
    const before = (await drawers()).length;
    const first = await probe();
    expect(first.failures).toEqual([]);
    const stored = await drawers();
    expect(stored).toHaveLength(before + 1);
    expect(stored.at(-1)).toMatchObject({
      staff_id: ids.staff, status: 'closed', opening_cash: 100, expected_cash: 130, counted_cash: 130, variance: 0, variance_note: 'Cashier Probe Passed',
    });
    const { id } = stored.at(-1);
    expect(await json(`SELECT json_agg(json_build_array(type, amount, voided_at IS NOT NULL, void_drawer_id)) FROM commander_cash_transactions WHERE drawer_id='${id}'`))
      .toEqual([['buy_in', 10, true, id]]);
    expect(await json(`SELECT json_agg(amount ORDER BY amount) FROM commander_cashier_drawer_moves WHERE drawer_id='${id}'`)).toEqual([-20, 50]);
    // The rest of the day: named as already checked, no second drawer, everything else still runs.
    const second = await probe({ now: later });
    expect(second.ok).toBe(true);
    expect(second.skipped).toEqual([DONE]);
    expect(second.steps.map((s) => s.name)).toEqual(expect.arrayContaining(['payout_undo_confirm', 'membership_undo_confirm', 'fill_ticket_undo_confirm']));
    expect(await drawers()).toHaveLength(before + 1);
  });

  it('the nightly reconciliation agrees on the sandbox day, and still sees a changed drawer row', async () => {
    expect((await probe()).failures).toEqual([]);
    const nightly = () => runCageReconciliation(psqlClient(), {
      classify: classifyCashTxType, cashierSummary: summarizeCashierDay, drawerRecords: drawerRecordFindings, title31: TITLE31_READER, now: () => Date.now() + 24 * 3600_000,
    });
    expect(await nightly()).toMatchObject({ ok: true, findings: [], errors: [], checked: 1 });
    const { id } = (await drawers()).at(-1);
    await sql(`UPDATE commander_cashier_drawer_moves SET amount=51 WHERE drawer_id='${id}' AND amount=50`);
    expect(await nightly()).toMatchObject({ ok: false, findings: [{ drawer_id: id, figures: { recorded: 130, recomputed: 131 } }] });
    await sql(`UPDATE commander_cashier_drawer_moves SET amount=50 WHERE drawer_id='${id}' AND amount=51`);
  });

  it('the nightly Title 31 by-member comparison agrees on tagged cash and names member cash no tag carries', async () => {
    const nightly = () => runCageReconciliation(psqlClient(), {
      classify: classifyCashTxType, cashierSummary: summarizeCashierDay, title31: TITLE31_READER, now: () => Date.now() + 24 * 3600_000,
    });
    const session = '88888888-8888-4888-8888-888888888888';
    const add = (notes, extra = '') => sql(`INSERT INTO commander_cash_transactions(venue_id, player_name, type, amount, payment_method, processed_by, notes, idempotency_key${extra ? ', session_id' : ''})
      VALUES (${ids.venue}, 'Cashier Probe', 'buy_in', 25, 'cash', '${ids.staff}', '${notes}', 'title31-proof:${Math.random()}'${extra ? `, '${extra}'` : ''}) RETURNING id`);
    const tagged = await add(`${memberTagFor(ids.member)} Cash Game Buy-In`);
    try {
      expect(await nightly()).toMatchObject({ ok: true, findings: [], title31_members_compared: 1 });
      await sql(`INSERT INTO commander_table_sessions(id, venue_id, member_id) VALUES ('${session}', ${ids.venue}, '${ids.member}')`);
      const untagged = await add('Cash Game Buy-In', session);
      const r = await nightly();
      await sql(`UPDATE commander_cash_transactions SET voided_at=now(), void_reason='${PROBE_VOID_REASON}' WHERE id='${untagged}'`);
      expect(r.ok).toBe(false);
      expect(r.findings).toEqual([expect.objectContaining({
        venue_id: ids.venue, check: 'title31_by_member', member_id: ids.member,
        figures: { title31_cash_in: 50, raw_cash_in: 25, title31_cash_out: 0, raw_cash_out: 0 }, direction: { cash_in: 'title31_higher' },
      })]);
    } finally {
      await sql(`UPDATE commander_cash_transactions SET voided_at=now(), void_reason='${PROBE_VOID_REASON}' WHERE id='${tagged}'`);
      await sql(`DELETE FROM commander_table_sessions WHERE id='${session}'`);
    }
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
    // 62 since 2026-12-22: the paid rebuy and add-on, each sent twice and voided.
    expect(total).toBe(62);
    await aNewDay();
    const start = await books();
    for (let stop = 1; stop <= total; stop += 1) {
      let n = 0;
      gate.dead = false;
      await aNewDay();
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
      expect(next.failures.map((f) => f.code).every((c) => [
        'LEFTOVER_ENTRY', 'LEFTOVER_LEDGER_ROW', 'LEFTOVER_DRAWER', 'LEFTOVER_TICKET',
        'LEFTOVER_OPENING_BANK', 'LEFTOVER_PREORDER', 'LEFTOVER_PLAYER_BOX',
      ].includes(c)), `killed after call ${stop}`).toBe(true);
      expect(next.ok).toBe(!dirty);
      // The drawer was checked to the end by one of the two runs, never by neither and never twice.
      expect(next.skipped.filter((s) => s.code !== 'DONE_TODAY')).toEqual([]);
      expect(await sql(`SELECT count(*) FROM commander_cashier_drawers WHERE business_date = (SELECT max(business_date) FROM commander_cashier_drawers) AND variance_note='Cashier Probe Passed'`)).toBe('1');
      expect(await books()).toEqual(start);
    }
  }, 600_000);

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

/**
 * Every step this file's newer checks added, with the cage broken the way that
 * step exists to notice. The real handlers answer; the break is in the database
 * or in what one route does. After each, a healthy run must restore the books.
 */
describe('each broken part of the cage is caught by name', () => {
  const answer = (status, code) => ({ status, body: { success: false, error: { code, message: code } } });
  const onRoute = (route, when, change) => ({ onCall: async (name, go, body) => (name === route && when(body) ? change(go, body) : go()) });
  const any = () => true;
  const move = (direction) => (b) => b.action === 'move' && b.direction === direction;
  const action = (name) => (b) => b.action === name;
  const key = (end) => (b) => String(b.idempotency_key || '').endsWith(end);
  const without = (ddl, undo) => ({ ddl, undo });
  const trigger = (name) => without(`ALTER TABLE commander_cash_transactions DISABLE TRIGGER ${name}`, `ALTER TABLE commander_cash_transactions ENABLE TRIGGER ${name}`);
  const INDEX = 'uq_commander_cashier_drawers_active';
  // The 2026-12-17 shape: a charge sent again with its key is refused instead of replayed.
  const refuseRepeat = (code) => (() => { const sent = new Set(); return async (go, b) => { const again = sent.has(b.idempotency_key); sent.add(b.idempotency_key); return again ? answer(400, code) : go(); }; })();
  const ADOPT = 'public.commander_adopt_live_entry(uuid, uuid, text, jsonb, integer, integer, integer)';

  const cases = [
    ['payout_record', onRoute('recordPayout', (b) => !b.clear, async () => answer(500, 'SERVER_ERROR'))],
    ['payout_record', onRoute('recordPayout', (b) => !b.clear, async (go) => go({ payouts: [{ entry_id: ids.member, position: 1, amount: 5 }] }))],
    ['payout_pay', onRoute('payPayout', any, async () => answer(500, 'SERVER_ERROR'))],
    ['payout_pay_again', onRoute('payPayout', any, async (go) => go({ force: true }))],
    ['payout_confirm', onRoute('payPayout', any, async (go) => { const r = await go(); await sql(`UPDATE commander_cash_transactions SET notes='Tournament Payout' WHERE id='${r.body.data?.transaction_id || ids.member}'`); return r; })],
    ['payout_undo_void', onRoute('voidPayout', any, async () => answer(500, 'SERVER_ERROR'))],
    ['payout_undo_clear', onRoute('recordPayout', (b) => b.clear, async () => answer(500, 'SERVER_ERROR'))],
    ['payout_undo_confirm', onRoute('recordPayout', (b) => b.clear, async () => ({ status: 200, body: { success: true, data: { updated: 1 } } }))],
    ['drawer_day', onRoute('listDrawers', any, async () => answer(500, 'SERVER_ERROR'))],
    ['drawer_open', onRoute('drawer', action('open'), async () => answer(500, 'SERVER_ERROR'))],
    ['drawer_open', onRoute('drawer', key(':open'), async (go) => { await go(); throw new Error('the answer was lost'); })],
    ['drawer_open_retry', onRoute('drawer', key(':open'), (() => { const sent = new Set(); return async (go, b) => { const again = sent.has(b.idempotency_key); sent.add(b.idempotency_key); return again ? go({ idempotency_key: `${b.idempotency_key}:again` }) : go(); }; })())],
    ['drawer_second_open', without(`DROP INDEX ${INDEX}`, `CREATE UNIQUE INDEX ${INDEX} ON commander_cashier_drawers (venue_id, staff_id) WHERE status <> 'closed'`)],
    ['drawer_buy_in', onRoute('postCash', key(':drawer:buy_in'), async () => answer(500, 'SERVER_ERROR'))],
    ['drawer_buy_in_confirm', trigger('commander_cash_drawer_assign')],
    ['drawer_buy_in_undo_confirm', trigger('commander_cash_drawer_void')],
    ['drawer_add', onRoute('drawer', move('add'), async () => answer(500, 'SERVER_ERROR'))],
    ['drawer_add_retry', onRoute('drawer', move('add'), async (go, b) => go({ idempotency_key: `${b.idempotency_key}:${Math.random()}` }))],
    ['drawer_drop', onRoute('drawer', move('drop'), async () => answer(500, 'SERVER_ERROR'))],
    ['drawer_moves_confirm', onRoute('drawer', move('drop'), async (go) => go({ direction: 'add' }))],
    ['drawer_close', onRoute('drawer', action('close'), async () => answer(500, 'SERVER_ERROR'))],
    ['drawer_close', onRoute('drawer', action('close'), async (go) => go({ counted_cash: 125 }))],
    ['drawer_close_confirm', onRoute('drawer', action('close'), async (go) => { const r = await go({ counted_cash: 125 }); r.body.data.variance = 0; return r; })],
    ['cash_buy_in_lookup', onRoute('lookupAttempt', (b) => !b.attempt_key.endsWith('never-sent'), async (go) => go({ attempt_key: 'cashier-probe:another' }))],
    ['cash_buy_in_lookup', onRoute('lookupAttempt', (b) => b.attempt_key.endsWith('never-sent'), async (go, b) => go({ attempt_key: b.attempt_key.replace(':never-sent', '') }))],
    ['fill_ticket', onRoute('fillTicket', action('create'), async () => answer(500, 'SERVER_ERROR'))],
    ['fill_ticket_confirm', onRoute('fillTicket', action('create'), async (go) => { await go(); return go(); })],
    ['fill_ticket_undo', onRoute('fillTicket', action('advance'), async () => answer(500, 'SERVER_ERROR'))],
    ['fill_ticket_undo_confirm', onRoute('fillTicket', action('advance'), async () => ({ status: 200, body: { success: true, data: { ticket: { status: 'cancelled' } } } }))],
    ['rebuy_retry', onRoute('rebuy', any, refuseRepeat('MAX_REBUYS_REACHED'))],
    ['addon_retry', onRoute('addon', any, refuseRepeat('ADDON_ALREADY_TAKEN'))],
    ['rebuy_confirm', onRoute('rebuy', any, async (go) => {
      const r = await go();
      await sql(`UPDATE commander_cash_transactions SET notes = regexp_replace(notes, '^\\[MEMBER:[^]]+\\] ', '') WHERE idempotency_key LIKE 'cashier-probe:%:rebuy' AND voided_at IS NULL`);
      return r;
    })],
    ['adoption_check', without(`ALTER FUNCTION ${ADOPT} RENAME TO commander_adopt_live_entry_off`,
      `ALTER FUNCTION public.commander_adopt_live_entry_off(uuid, uuid, text, jsonb, integer, integer, integer) RENAME TO commander_adopt_live_entry`)],
  ];

  for (const [name, broken] of cases) {
    it(`${name}: fails, the next hour fails too, and the books come back once it is fixed`, async () => {
      const start = await books();
      if (broken.ddl) await sql(broken.ddl);
      try {
        const hook = broken.onCall ? { onCall: broken.onCall } : {};
        expect((await probe(hook)).failures.map((f) => f.name)).toContain(name);
        // Two failures in a row are what alerts: a check done once a day must not go quiet.
        expect((await probe({ ...hook, now: later })).ok).toBe(false);
      } finally {
        // Two open drawers cannot get their index back before one is closed.
        if (broken.undo) {
          await sql(`UPDATE commander_cashier_drawers SET status='closed', expected_cash=0, counted_cash=0, variance=0, closed_by=staff_id, closed_at=now() WHERE status <> 'closed'`);
          await sql(broken.undo);
        }
      }
      await probe({ now: later });
      const healthy = await probe({ now: later });
      expect(healthy.failures).toEqual([]);
      expect(await books()).toEqual(start);
    });
  }
});

describe('a drawer or a ticket left behind', () => {
  it('a drawer whose close stopped half way is finished; one that is not the probe\'s is named and left alone', async () => {
    const other = '99999999-9999-4999-8999-999999999999';
    const open = (staff, key, status = 'open') => sql(`INSERT INTO commander_cashier_drawers(venue_id, business_date, staff_id, staff_name, opening_cash, opened_by, opened_at, idempotency_key, status)
      VALUES (${ids.venue}, current_date, '${staff}', 'S', 70, '${staff}', now() - interval '1 hour', 'drawer:${ids.venue}:${key}', '${status}') RETURNING id`);
    const someone = await open(other, 'by-hand');
    const half = await open(ids.staff, 'cashier-probe:old:drawer:open', 'counting');
    const report = await probe();
    expect(report.failures.map((f) => f.code)).toEqual(['LEFTOVER_DRAWER']);
    expect(await json(`SELECT row_to_json(d) FROM commander_cashier_drawers d WHERE id='${half}'`)).toMatchObject({ status: 'closed', expected_cash: 70, counted_cash: 70, variance: 0, variance_note: 'Cashier Probe Recovery' });
    expect(await sql(`SELECT status FROM commander_cashier_drawers WHERE id='${someone}'`)).toBe('open');

    await aNewDay();
    const foreign = await open(ids.staff, 'opened-by-hand');
    const blocked = await probe({ now: later });
    expect(blocked.failures.map((f) => f.code)).toEqual(['DRAWER_NOT_OURS', 'DRAWER_STILL_OPEN']);
    expect(blocked.steps.map((s) => s.name)).toContain('membership_undo_confirm');
    expect(await sql(`SELECT status FROM commander_cashier_drawers WHERE id='${foreign}'`)).toBe('open');
    await sql(`DELETE FROM commander_cashier_drawers WHERE id IN ('${someone}', '${foreign}')`);
  });

  it('a drawer opened seconds ago means another run is going: refused before any write', async () => {
    await sql(`INSERT INTO commander_cashier_drawers(venue_id, business_date, staff_id, staff_name, opening_cash, opened_by, idempotency_key)
      VALUES (${ids.venue}, current_date, '${ids.staff}', 'S', 100, '${ids.staff}', 'drawer:${ids.venue}:cashier-probe:now:drawer:open')`);
    expect(await probe()).toMatchObject({ refused: true, failures: [{ code: 'RUN_IN_PROGRESS' }] });
    expect(await sql(`SELECT count(*) FROM commander_cashier_drawers WHERE status='open'`)).toBe('1');
    await sql(`DELETE FROM commander_cashier_drawers WHERE status='open'`);
  });

  it('a ticket someone else asked for stays, live or cancelled', async () => {
    const theirs = [{ id: 'a', venue_id: ids.venue, requested_by_id: ids.member, note: 'cashier-probe:typed', status: 'requested', amount: 5, history: [] },
      { id: 'b', venue_id: ids.venue, requested_by_id: ids.staff, note: 'Table 4 needs reds', status: 'cancelled', amount: 5, history: [] }];
    await sql(`UPDATE commander_venue_settings SET desk_customization='${JSON.stringify({ tc_config: { chip_fills: theirs, keep: 1 } })}' WHERE venue_id=${ids.venue}`);
    expect((await probe()).failures).toEqual([]);
    expect(await json(`SELECT desk_customization->'tc_config' FROM commander_venue_settings WHERE venue_id=${ids.venue}`)).toEqual({ chip_fills: theirs, keep: 1 });
    await sql(`UPDATE commander_venue_settings SET desk_customization='{}' WHERE venue_id=${ids.venue}`);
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
    expect(await sql(`SELECT count(*) FROM commander_cash_transactions WHERE voided_at IS NOT NULL AND void_reason IS DISTINCT FROM '${PROBE_VOID_REASON}'
      AND void_reason NOT LIKE 'Superseded By%'`) /* the deliberate double payout above */).toBe('0');
  });
});
