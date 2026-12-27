/**
 * The cashier probe core (src/lib/probe/cashierProbe.mjs, 2026-12-18).
 *
 * The database is the in-memory stand-in; the route invokers are fakes
 * that write what the real routes write (an entry, a [MEMBER:] tagged buy-in
 * row keyed tournament_register:<entry>, a void, a cancel). What is under test
 * is the probe's own contract: the order of calls, the sandbox refusal (no
 * write ever reaches a non-sandbox venue), a pass/fail with timing for every
 * step, and that an entry it made is always undone. The cage operations run
 * against the real handlers and a real PostgreSQL in
 * tests/postgres/cashierProbe.test.js (scripts/ci/test-cashier-probe.sh).
 */
import { describe, it, expect, vi } from 'vitest';
import { createMemoryDb } from './helpers/memoryDb';
import { readFileSync } from 'node:fs';
import {
  runCashierProbe, evaluateCashierSandbox, parseProbeConfig, isProbeLedgerRow,
  LAST_DRAWER_START_MS, LAST_OPERATION_START_MS, PROBE_PLAN_NAME, PROBE_VOID_REASON,
  CHARGES_LAST_START_MS, CHARGE_PROOF_MAX_AGE_MS, CASHIER_PROBE_JOB, lastChargeProofAt,
} from '../../src/lib/probe/cashierProbe.mjs';
import { memberTagFor } from '../../pages/api/cashier/title31';
import { isReplayedTournamentCharge } from '../../src/lib/commander/tournamentChargeReplay';
import { installAdoptLiveEntry } from './helpers/cashierProbeStandIns';
import { restoredMetadata } from '../../src/lib/probe/cashierProbeAdoption.mjs';
import { classifyCashTxType, summarizeCashierDay } from '../../pages/api/cashier';

const VENUE = 9001;
const MEMBER = '11111111-1111-4111-8111-111111111111';
const TOURNEY = '22222222-2222-4222-8222-222222222222';
const STAFF = '33333333-3333-4333-8333-333333333333';
const ENTRY = '44444444-4444-4444-8444-444444444444';
const PLAN = '66666666-6666-4666-8666-666666666666';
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
  return installAdoptLiveEntry(installAudit(createMemoryDb({
    poker_venues: [{ id: VENUE, is_sandbox: true, ...overrides.venue }],
    // The rebuy and add-on settings the probe tournament needs (cashierProbeCharges.mjs).
    commander_tournaments: [{
      id: TOURNEY, venue_id: VENUE, name: 'Probe Event', status: 'registration', buyin_amount: 5, buyin_fee: 1,
      allows_rebuys: true, rebuy_amount: 4, max_rebuys: 1, rebuy_end_level: null, allows_addon: true, addon_amount: 3, ...overrides.tournament,
    }],
    commander_members: [{ id: MEMBER, venue_id: VENUE, user_id: null, first_name: 'Cage', last_name: 'Probe', membership_status: 'active', membership_tier: 'standard', membership_expires: null, membership_active: true, time_balance_minutes: 15, comp_balance: 0, test_batch: null, ...overrides.member }],
    commander_staff: [{ id: STAFF, venue_id: VENUE, role: 'cashier', is_active: true, display_name: 'Probe', ...overrides.staff }],
    commander_tournament_entries: overrides.entries || [],
    commander_cash_transactions: overrides.cash || [],
    commander_venue_settings: overrides.settings || [{ venue_id: VENUE, time_billing_rate: 12 }],
    commander_membership_plans: overrides.plans || [{ id: PLAN, venue_id: VENUE, name: PROBE_PLAN_NAME, tier: 'weekly', price_weekly: 10, is_active: true }],
    commander_cashier_drawers: overrides.drawers || [],
    commander_cashier_drawer_moves: [],
    commander_floor_calls: overrides.floorCalls || [],
    commander_player_boxes: overrides.playerBoxes || [],
    commander_dealer_rotations: overrides.rotations || [{
      id: 'r1', venue_id: VENUE, table_number: 1, dealer_id: 'd1', dealer_name: 'Probe Dealer', started_at: '2026-12-18T00:00:00Z', ended_at: '2026-12-18T00:30:00Z',
    }],
  })), overrides.adopt);
}

/** Fakes that behave like the routes on the happy path. */
function invokers(db, fail = {}) {
  const calls = [];
  const t = db.tables;
  const memberRow = () => t.commander_members[0];
  // One ledger write: a repeated key answers the stored row, as the routes do.
  const write = (body, extra = {}) => {
    const key = `cashier:${VENUE}:${body.idempotency_key}`;
    const stored = t.commander_cash_transactions.find((r) => r.idempotency_key === key);
    if (stored && !fail.doubleCharge) return { status: 200, body: { success: true, replayed: true, data: { ...stored } } };
    const row = {
      id: `tx-${t.commander_cash_transactions.length + 1}`, venue_id: VENUE, type: body.type, amount: body.amount, table_number: body.table_number ?? null,
      payment_method: body.payment_method || 'chips', processed_by: STAFF, notes: body.member_id ? memberTagFor(body.member_id) : `[${body.type.replace('_', ' ').toUpperCase()}] Table #1`,
      drawer_id: t.commander_cashier_drawers.find((d) => d.status === 'open')?.id ?? null,
      voided_at: null, idempotency_key: stored ? `${key}:again` : key, before: { ...memberRow() },
    };
    t.commander_cash_transactions.push(row);
    Object.assign(memberRow(), extra);
    return { status: 201, body: { success: true, data: { ...row } } };
  };
  const voidRow = (body) => {
    const row = t.commander_cash_transactions.find((r) => r.id === body.transaction_id);
    // A rebuy or add-on goes back through its own function, which puts the entry back too.
    if (!row.voided_at && !fail.entryKept) row.undo?.();
    Object.assign(row, { voided_at: '2026-12-18T00:00:00Z', void_reason: body.void_reason, void_drawer_id: row.drawer_id ?? null });
    if (row.before) Object.assign(memberRow(), row.before);
    return { status: 200, body: { success: true, data: row } };
  };
  // fail.at = { name, how }: 'refused' (nothing written), 'lost' (written, then no answer).
  const cage = (name, fn) => vi.fn(async (_s, body) => {
    const label = name === 'postCash' ? body.type : name;
    calls.push(label);
    const how = fail.at?.name === label ? fail.at.how : null;
    if (how === 'refused') return { status: 500, body: { success: false, error: 'Internal Server Error' } };
    const res = fn(body);
    if (how === 'lost') throw new Error('socket hang up');
    return res;
  });
  // The newer routes are fakes of the happy path only; every way they can break
  // is proved on the real handlers in tests/postgres/cashierProbe.test.js.
  const ok = (data, status = 200, extra = {}) => ({ status, body: { success: true, data, ...extra } });
  const no = (code) => ({ status: 409, body: { success: false, error: { code, message: code } } });
  const quiet = (name, fn) => vi.fn(async (_s, body) => { if (fail.log) calls.push(name); return fn(body); });
  const heldDrawer = () => t.commander_cashier_drawers.find((d) => d.status !== 'closed');
  const holds = (d) => Number(d.opening_cash) + t.commander_cashier_drawer_moves.reduce((s, m) => s + m.amount, 0)
    + t.commander_cash_transactions.filter((r) => r.drawer_id === d.id && !r.voided_at).reduce((s, r) => s + r.amount, 0);
  const payoutRow = () => t.commander_cash_transactions.find((r) => r.idempotency_key === `tournament-payout:${ENTRY}` && !r.voided_at);
  const entryOf = (id) => t.commander_tournament_entries.find((e) => e.id === id);
  const deskList = () => {
    const row = t.commander_venue_settings[0];
    row.desk_customization = { ...row.desk_customization, tc_config: { chip_fills: [], ...row.desk_customization?.tc_config } };
    return row.desk_customization.tc_config.chip_fills;
  };
  /**
   * The rebuy and add-on routes with their RPCs: the route's own pre-check
   * (max rebuys, add-on taken, entry in play) is skipped only when the REAL
   * replay reader (tournamentChargeReplay.js) knows the key; a known key is
   * answered with the original row, as the RPC's unique-key replay does.
   * fail.replayBroken is the 2026-12-17 shape: the reader misses the key.
   */
  const entryCharge = (kind) => vi.fn(async (_s, body) => {
    calls.push(kind);
    const entry = entryOf(body.entry_id);
    const tour = t.commander_tournaments[0];
    const label = kind === 'rebuy' ? 'Rebuy' : 'Add-on';
    const known = fail.replayBroken ? false : await isReplayedTournamentCharge(db.client, { tournamentId: body.tournament_id, entryId: body.entry_id, kind, idempotencyKey: body.idempotency_key });
    const refuse = (code) => ({ status: 400, body: { success: false, error: { code, message: code } } });
    if (!known && kind === 'rebuy' && (entry.rebuy_count || 0) >= tour.max_rebuys) return refuse('MAX_REBUYS_REACHED');
    if (!known && kind === 'addon' && entry.addon_taken) return refuse('ADDON_ALREADY_TAKEN');
    if (!known && kind === 'addon' && !['active', 'seated'].includes(entry.status)) return refuse('PLAYER_NOT_ACTIVE');
    const stored = t.commander_cash_transactions.find((r) => r.idempotency_key === body.idempotency_key);
    if (stored && !fail.chargeTwice) return { status: 200, body: { success: true, data: { entry_id: entry.id, replayed: true } } };
    t.commander_cash_transactions.push({
      id: `cash-${kind}-${t.commander_cash_transactions.length + 1}`, venue_id: VENUE, tournament_id: body.tournament_id, type: 'buy_in',
      amount: kind === 'rebuy' ? tour.rebuy_amount + tour.buyin_fee : tour.addon_amount, payment_method: 'cash', processed_by: STAFF,
      notes: `${fail.untaggedCharge ? '' : `${memberTagFor(MEMBER)} `}Tournament ${label}: Cage Probe (ID: ${entry.id})`,
      // fail.chargeTwice: a route that dropped the key, so the database could not replay it.
      voided_at: null, idempotency_key: stored ? null : body.idempotency_key, created_at: new Date().toISOString(),
    });
    const charged = t.commander_cash_transactions.at(-1);
    const was = { status: entry.status, rebuy_count: entry.rebuy_count || 0, addon_taken: entry.addon_taken || false };
    charged.undo = () => Object.assign(entry, was);
    if (kind === 'rebuy') Object.assign(entry, { rebuy_count: (entry.rebuy_count || 0) + 1, status: 'active' });
    else {
      entry.addon_taken = true;
      // The receipt the real route queues for the room printer; fail.noAddonReceipt drops it.
      const jobs = (t.commander_print_jobs = t.commander_print_jobs || []);
      if (!fail.noAddonReceipt && !jobs.some((j) => j.payload.entry_id === entry.id)) jobs.push({ id: `job-${entry.id}`, venue_id: VENUE, job_type: 'addon', status: 'queued', payload: { entry_id: entry.id } });
    }
    return { status: 200, body: { success: true, data: { entry_id: entry.id, replayed: false } } };
  });
  return {
    calls,
    rebuy: entryCharge('rebuy'),
    addon: entryCharge('addon'),
    lookupAttempt: quiet('lookup', ({ attempt_key: key }) => {
      const row = t.commander_cash_transactions.find((r) => r.idempotency_key === `cashier:${VENUE}:${key}`);
      return ok({ recorded: Boolean(row), transaction: row || null });
    }),
    signReceipt: quiet('signReceipt', ({ transaction_id: id }) => {
      const row = t.commander_cash_transactions.find((r) => String(r.id) === String(id));
      if (!row) return { status: 404, body: { success: false, error: 'Transaction Not Found' } };
      if (row.voided_at || row.type === 'void') {
        return fail.allowSignVoided
          ? ok({ token: `tok:${row.id}` })
          : { status: 409, body: { success: false, error: 'Cannot Sign Receipt For Voided Transaction' } };
      }
      return ok({ token: fail.emptyReceiptToken ? '' : `tok:${row.id}` });
    }),
    verifyReceipt: quiet('verifyReceipt', ({ t: token }) => {
      const id = String(token || '').replace(/^tok:/, '');
      const row = t.commander_cash_transactions.find((r) => String(r.id) === id);
      const voided = fail.staleReceiptVerify ? false : Boolean(row?.voided_at);
      return ok({ authentic: Boolean(row) && !voided, voided, kind: fail.wrongReceiptKind || 'cashier' });
    }),
    title31: quiet('title31', () => (fail.badTitle31
      ? ok({ ctr_count: null, mtl_count: 'nan' })
      : ok({ ctr_count: 0, mtl_count: 0, watch_count: 0, structuring_count: 0, players: [] }))),
    recordPayout: quiet('recordPayout', (body) => {
      const [p] = body.payouts;
      Object.assign(entryOf(p.entry_id), { payout_amount: p.amount, payout_position: p.position });
      return ok({ updated: 1 });
    }),
    payPayout: quiet('payPayout', ({ entry_id: id }) => {
      if (payoutRow()) return no('ALREADY_PAID');
      t.commander_cash_transactions.push({
        id: 'payout-1', venue_id: VENUE, tournament_id: TOURNEY, type: 'cash_out', amount: entryOf(id).payout_amount, payment_method: 'cash', processed_by: STAFF,
        notes: `${memberTagFor(MEMBER)} Tournament Payout`, voided_at: null, idempotency_key: `tournament-payout:${id}`,
      });
      Object.assign(entryOf(id), { payout_status: 'paid', paid_at: '2026-12-18T00:00:00Z' });
      return ok({ transaction_id: 'payout-1' });
    }),
    voidPayout: quiet('voidPayout', ({ entry_id: id, reason }) => {
      Object.assign(payoutRow(), { voided_at: '2026-12-18T00:00:00Z', void_reason: reason });
      Object.assign(entryOf(id), { payout_status: 'voided', paid_at: null });
      return ok({});
    }),
    listDrawers: quiet('listDrawers', () => ok({
      business_date: '2026-12-18', can_manage: true,
      drawers: t.commander_cashier_drawers.map((d) => ({ ...d, mine: d.staff_id === STAFF, expected_cash: d.status === 'closed' ? d.expected_cash : holds(d) })),
    })),
    drawer: quiet('drawer', (body) => {
      const stored = `drawer:${VENUE}:${body.idempotency_key}`;
      const d = heldDrawer();
      if (body.action === 'open') {
        if (d) return d.idempotency_key === stored ? ok({ drawer_id: d.id }, 200, { replayed: true }) : no('DRAWER_ALREADY_OPEN');
        const made = { id: `drawer-${t.commander_cashier_drawers.length + 1}`, venue_id: VENUE, staff_id: STAFF, status: 'open', opening_cash: body.opening_cash, idempotency_key: stored, opened_at: new Date().toISOString() };
        t.commander_cashier_drawers.push(made);
        return ok({ drawer_id: made.id }, 201);
      }
      if (body.action === 'move') {
        if (t.commander_cashier_drawer_moves.some((m) => m.key === stored)) return ok({ drawer_id: d.id }, 200, { replayed: true });
        t.commander_cashier_drawer_moves.push({ id: stored, drawer_id: d.id, key: stored, amount: body.direction === 'add' ? body.amount : -body.amount });
        return ok({ drawer_id: d.id }, 201);
      }
      const expected = holds(d);
      Object.assign(d, { status: 'closed', expected_cash: expected, counted_cash: body.counted_cash, variance: body.counted_cash - expected, variance_note: body.note });
      return ok({ expected_cash: expected, variance: d.variance });
    }),
    fillTicket: quiet('fillTicket', (body) => {
      const list = deskList();
      if (body.action === 'create') {
        list.push({ id: 'ticket-1', venue_id: VENUE, requested_by_id: STAFF, note: body.note, status: 'requested', amount: body.amount, table_number: body.table_number, created_at: new Date().toISOString() });
        return ok({ ticket: list.at(-1) });
      }
      const ticket = list.find((x) => x.id === body.ticket_id);
      ticket.status = body.next_status;
      return ok({ ticket });
    }),
    listTickets: quiet('listTickets', () => ok({ tickets: deskList() })),
    setOpeningBank: quiet('setOpeningBank', (body) => {
      const row = t.commander_venue_settings[0];
      const rec = {
        operation_id: 'op-probe-bank',
        opened_at: new Date().toISOString(),
        business_date: '2026-12-18',
        opening_bank: fail.wrongOpeningBank ? Number(body.opening_bank) + 50 : Number(body.opening_bank),
        opened_by: STAFF,
        opened_by_name: 'Probe',
      };
      row.desk_customization = {
        ...row.desk_customization,
        tc_config: { ...row.desk_customization?.tc_config, last_open_day: rec },
      };
      return ok({ business_date: '2026-12-18', opening_bank: Number(body.opening_bank) });
    }),
    readCashierSummary: quiet('readCashierSummary', () => {
      const rec = t.commander_venue_settings[0]?.desk_customization?.tc_config?.last_open_day;
      return { status: 200, body: { success: true, summary: { opening_bank: rec ? Number(rec.opening_bank) : null } } };
    }),
    createChipPreorder: quiet('createChipPreorder', (body) => {
      const id = `preorder-${t.commander_floor_calls.length + 1}`;
      const desc = `[CHIP_PREORDER] ${JSON.stringify({
        call_type: 'chip_runner',
        stage: 'requested',
        player_name: body.player_name,
        member_id: body.member_id,
        denominations: body.denominations,
        total_amount: body.total_amount,
        notes: body.notes,
      })}`;
      const row = {
        id,
        venue_id: VENUE,
        table_number: body.table_number ?? 1,
        reason: 'chip_fill',
        description: desc,
        status: 'pending',
        created_at: new Date().toISOString(),
      };
      t.commander_floor_calls.push(row);
      return ok({ order: { id, venue_id: VENUE, stage: 'requested', total_amount: body.total_amount, notes: body.notes } }, 201);
    }),
    listChipPreorders: quiet('listChipPreorders', () => {
      if (fail.emptyPreorderList) return ok({ orders: [], summary: { total_orders: 0 } });
      const orders = t.commander_floor_calls
        .filter((r) => r.status !== 'cancelled' && r.status !== 'resolved')
        .map((r) => {
          const parsed = JSON.parse(String(r.description || '').replace(/^\[CHIP_PREORDER\] /, '') || '{}');
          return { id: r.id, venue_id: r.venue_id, stage: parsed.stage || 'requested', total_amount: parsed.total_amount, notes: parsed.notes || '' };
        });
      return ok({ orders, summary: { total_orders: orders.length } });
    }),
    cancelChipPreorder: quiet('cancelChipPreorder', (body) => {
      const row = t.commander_floor_calls.find((r) => String(r.id) === String(body.id));
      if (row) row.status = 'cancelled';
      return ok({ order: { id: body.id, stage: 'cancelled' } });
    }),
    playerBox: quiet('playerBox', (body) => {
      const row = t.commander_venue_settings[0];
      const existingList = Array.isArray(row.desk_customization?.tc_config?.player_boxes)
        ? [...row.desk_customization.tc_config.player_boxes]
        : [];
      for (const b of existingList) {
        const hit = (b.history || []).find((e) => e.idempotency_key && e.idempotency_key === body.idempotency_key);
        if (hit && !fail.boxDoubleDeposit) {
          return ok({ box: b, boxes: existingList, replayed: true }, 200, { replayed: true });
        }
      }
      let box = existingList.find((b) => String(b.box_number).toUpperCase() === String(body.box_number).toUpperCase());
      const entry = { at: new Date().toISOString(), action: body.action, amount: body.amount, idempotency_key: body.idempotency_key };
      if (!box) {
        box = {
          id: 'box-probe-1',
          box_number: body.box_number,
          player_name: body.player_name,
          member_id: body.member_id || null,
          balance: Number(body.amount),
          status: 'active',
          opened_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          history: [entry],
        };
        existingList.push(box);
      } else {
        box.balance = body.action === 'deposit' ? box.balance + Number(body.amount) : box.balance - Number(body.amount);
        box.updated_at = new Date().toISOString();
        box.history = [...(box.history || []), entry];
      }
      row.desk_customization = {
        ...row.desk_customization,
        tc_config: { ...row.desk_customization?.tc_config, player_boxes: existingList },
      };
      return ok({ box, boxes: existingList });
    }),
    listPlayerBoxes: quiet('listPlayerBoxes', () => {
      const boxes = t.commander_venue_settings[0]?.desk_customization?.tc_config?.player_boxes || [];
      return ok({ boxes });
    }),
    postCash: cage('postCash', (body) => write(body)),
    sellTime: cage('sellTime', (body) => write(body, { time_balance_minutes: memberRow().time_balance_minutes + body.prepaid_card.minutes })),
    voidTime: cage('voidTime', voidRow),
    sellMembership: cage('sellMembership', (body) => write(body, { membership_tier: 'weekly', membership_expires: new Date(Date.now() + 7 * 864e5).toISOString() })),
    voidMembership: cage('voidMembership', voidRow),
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
      if (fail.at?.name === 'void cage' && fail.at.how === 'refused' && !String(body.transaction_id).startsWith('cash-')) {
        return { status: 500, body: { success: false, error: 'Internal Server Error' } };
      }
      return voidRow(body);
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

const run = (db, invoke, extra = {}) => runCashierProbe({ db: db.client, rawConfig, invoke, memberTagFor, classify: classifyCashTxType, summarize: summarizeCashierDay, runId: 'run-1', ...extra });
const money = (db) => ({
  live: db.tables.commander_cash_transactions.filter((r) => !r.voided_at && r.type !== 'void').map((r) => r.id),
  member: (({ time_balance_minutes, comp_balance, membership_tier, membership_status, membership_expires, membership_active }) => (
    { time_balance_minutes, comp_balance, membership_tier, membership_status, membership_expires, membership_active }))(db.tables.commander_members[0]),
});
const CAGE_CALLS = [
  'buy_in', 'void', // the drawer's buy-in
  'buy_in', 'buy_in', 'void', 'cash_out', 'void', 'chip_fill', 'void', 'table_credit', 'void',
  'sellTime', 'voidTime', 'sellMembership', 'voidMembership',
];
// The paid rebuy and add-on, each sent twice with one key, then voided (cashierProbeCharges.mjs).
const CHARGE_CALLS = ['rebuy', 'rebuy', 'addon', 'addon', 'void', 'void'];
const ADOPTION_STEPS = ['adoption_check', 'adoption_undo'];
const CHARGE_STEPS = ['charge_settings', 'rebuy', 'rebuy_confirm', 'rebuy_seat', 'addon', 'addon_confirm', 'addon_undo', 'addon_undo_confirm', 'rebuy_undo', 'rebuy_undo_confirm'];
const PAYOUT_STEPS = ['payout_record', 'payout_pay', 'payout_pay_again', 'payout_confirm', 'payout_undo_read', 'payout_undo_void', 'payout_undo_clear', 'payout_undo_confirm'];
const DRAWER_STEPS = [
  'drawer_day', 'drawer_open', 'drawer_buy_in', 'drawer_buy_in_confirm', 'drawer_buy_in_undo', 'drawer_buy_in_undo_confirm',
  'drawer_add', 'drawer_moves_confirm', 'drawer_close', 'drawer_close_confirm',
];
const TICKET_STEPS = ['fill_ticket', 'fill_ticket_confirm', 'fill_ticket_undo', 'fill_ticket_undo_confirm'];
const EXTENDED_STEPS = ['opening_bank_check', 'chip_preorder_check', 'player_box_check'];
const CAGE_STEPS = ['cash_buy_in', 'cash_out', 'chip_fill', 'table_credit', 'add_time', 'membership']
  .flatMap((n) => [n, `${n}_confirm`, `${n}_undo`, `${n}_undo_confirm`]);

describe('cashier probe: happy path', () => {
  it('scans, registers, confirms, voids, cancels and proves the undo, with timing per step', async () => {
    const db = seed();
    const invoke = invokers(db);
    const report = await run(db, invoke);
    expect(report.ok).toBe(true);
    expect(invoke.calls).toEqual(['scan', 'register', ...CHARGE_CALLS, 'void', 'cancel', ...CAGE_CALLS]);
    const names = report.steps.map((s) => s.name);
    // The chip runner ticket and extended non-ledger checks run beside the money operations.
    expect(names.filter((n) => n.startsWith('fill_ticket'))).toEqual(TICKET_STEPS);
    expect(names.filter((n) => EXTENDED_STEPS.includes(n))).toEqual(EXTENDED_STEPS);
    expect(names.filter((n) => !/^fill_ticket|^(opening_bank_check|chip_preorder_check|player_box_check)$|^title31_check$|_(retry|lookup|receipt|receipt_voided)$|^drawer_second_open$|^drawer_drop$/.test(n))).toEqual([
      'sandbox_guard', 'no_run_in_progress', 'no_leftover_entry', 'no_leftover_ledger_row', 'no_leftover_drawer', 'read_books', 'scan_member', 'register', 'confirm_entry', 'confirm_buy_in_row', ...ADOPTION_STEPS, ...PAYOUT_STEPS, ...CHARGE_STEPS,
      'undo_read_cash_row', 'undo_void_cash_row', 'undo_cancel_entry', 'confirm_undo',
      'books_after_registration', ...DRAWER_STEPS, 'read_prerequisites', ...CAGE_STEPS,
    ]);
    expect(names).toEqual(expect.arrayContaining([
      'drawer_open_retry', 'drawer_second_open', 'drawer_add_retry', 'drawer_drop',
      'cash_buy_in_retry', 'cash_buy_in_lookup', 'cash_buy_in_receipt', 'title31_check', 'cash_buy_in_receipt_voided',
      'rebuy_retry', 'addon_retry',
    ]));
    expect(report.skipped).toEqual([]);
    expect(money(db)).toEqual(money(seed()));
    for (const s of report.steps) expect(typeof s.ms).toBe('number');
    expect(invoke.register.mock.calls[0][1]).toMatchObject({ member_id: MEMBER, payment_method: 'cash', idempotency_key: 'cashier-probe:run-1', player_name: 'Cage Probe' });
    expect(invoke.scan.mock.calls[0][1]).toMatchObject({ qr_code: MEMBER, venue_id: VENUE, record_visit: false });
    expect(report.runbook).toBe('docs/runbooks/cashier.md');
  });

  it('hands every route the staff context prepareStaff built', async () => {
    const db = seed();
    const invoke = invokers(db);
    await run(db, invoke, { prepareStaff: async (row) => ({ signed: row.id }) });
    for (const fn of Object.values(invoke).filter((f) => typeof f === 'function')) expect(fn.mock.calls[0][0]).toEqual({ signed: STAFF });
  });
});

describe('cashier probe: sandbox refusal (never touches a non-sandbox venue)', () => {
  const refusals = [
    ['venue not flagged sandbox', { venue: { is_sandbox: false } }, /not flagged sandbox/],
    ['tournament in another venue', { tournament: { venue_id: 1 } }, /tournament belongs to another venue/],
    ['member in another venue', { member: { venue_id: 1 } }, /member belongs to another venue/],
    ['staff in another venue', { staff: { venue_id: 1 } }, /staff row belongs to another venue/],
    ['staff without a cage role', { staff: { role: 'dealer' } }, /cannot take cage money/],
    ['staff row linked to an account', { staff: { linked_user_id: 'u-1' } }, /staff row is linked to an account/],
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
    expect(invoke.calls).toEqual(['scan', 'register', ...CAGE_CALLS]);
  });

  it('a registration that wrote the entry but never answered is undone in the same run', async () => {
    const db = seed();
    const invoke = invokers(db);
    const real = invoke.register;
    invoke.register = vi.fn(async (...args) => { await real(...args); throw new Error('socket hang up'); });
    const report = await run(db, invoke);
    expect(report.failures.map((f) => f.code)).toEqual(['PROBE_EXCEPTION', 'REGISTER_LEFT_ENTRY']);
    expect(db.tables.commander_tournament_entries[0].status).toBe('cancelled');
    expect(money(db)).toEqual(money(seed()));
  });

  it('missing buy-in row fails the confirm and still cancels the entry', async () => {
    const db = seed();
    const invoke = invokers(db, { noCashRow: true });
    const report = await run(db, invoke);
    expect(report.failures.map((f) => f.code)).toEqual(['BUY_IN_ROW_MISSING']);
    expect(invoke.calls).toEqual(['scan', 'register', 'cancel', ...CAGE_CALLS]);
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
    // The add-on goes back first, then the rebuy; both refusals are reported.
    expect(report.failures.map((f) => f.name)).toEqual(['addon_undo', 'addon_undo_confirm', 'rebuy_undo', 'rebuy_undo_confirm', 'undo_void_cash_row', 'confirm_undo', 'books_after_registration']);
    expect(report.skipped.map((s) => s.code)).toEqual(Array(11).fill('STOPPED'));
    expect(report.failures[4].code).toBe('MANAGER_APPROVAL_REQUIRED');
    expect(report.failures[5].detail).toMatch(/still live/);
    expect(invoke.calls).toEqual(['scan', 'register', 'rebuy', 'rebuy', 'addon', 'addon', 'void', 'void', 'void', 'cancel']);
  });

  it('cancel fails: reported, and confirm_undo names the live entry', async () => {
    const db = seed();
    const report = await run(db, invokers(db, { cancel: true }));
    expect(report.failures.map((f) => f.name)).toEqual(['undo_cancel_entry', 'confirm_undo']);
    // The void of the probe's paid rebuy put the entry back to registered before the cancel was refused.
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
    expect(invoke.calls).toEqual(['void', 'cancel', 'scan', 'register', ...CHARGE_CALLS, 'void', 'cancel', ...CAGE_CALLS]);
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

describe('cashier probe: the cage operations', () => {
  const clean = money(seed());
  const failing = async (at, extra) => {
    const db = seed();
    const invoke = invokers(db, { at });
    return { db, invoke, report: await run(db, invoke, extra) };
  };

  for (const name of ['buy_in', 'cash_out', 'chip_fill', 'table_credit', 'sellTime', 'sellMembership']) {
    it(`${name}: refused, or written and never answered, the books end as they were and the rest still runs`, async () => {
      for (const how of ['refused', 'lost']) {
        const { db, invoke, report } = await failing({ name, how });
        expect(report.ok).toBe(false);
        // The drawer check takes a buy-in of its own.
        expect(report.failures.map((f) => f.name)).toEqual(name === 'buy_in' ? ['drawer_buy_in', 'cash_buy_in'] : [expect.any(String)]);
        expect(money(db)).toEqual(clean);
        expect(invoke.calls.at(-1)).toBe(name === 'sellMembership' && how === 'refused' ? 'sellMembership' : 'voidMembership');
      }
    });
  }

  it('an undo that does not land stops the run and the next run finishes it', async () => {
    for (const [at, stopped] of [['voidTime', ['membership']], ['voidMembership', []], ['void cage', ['cash_buy_in', 'cash_out', 'chip_fill', 'table_credit', 'add_time', 'membership', 'fill_ticket', 'opening_bank_check', 'chip_preorder_check', 'player_box_check']]]) {
      const { db, report } = await failing({ name: at, how: 'refused' });
      expect(report.failures.map((f) => f.code)).toEqual(['VOID_FAILED', 'UNDO_INCOMPLETE']);
      expect(report.skipped.map((s) => s.name)).toEqual(stopped);
      // The fake always makes the same entry id; forget the first run's.
      db.tables.commander_tournament_entries = [];
      db.tables.commander_cash_transactions = db.tables.commander_cash_transactions.filter((r) => !r.idempotency_key.startsWith('tournament'));
      const next = await run(db, invokers(db));
      expect(next.failures.map((f) => f.code)).toEqual(['LEFTOVER_LEDGER_ROW']);
      expect(money(db)).toEqual(clean);
    }
  });

  it('a leftover that cannot be voided: the registration is still checked, no cage operation starts', async () => {
    const db = seed({ cash: [{ id: 'old', venue_id: VENUE, type: 'time_purchase', amount: 12, processed_by: STAFF, notes: memberTagFor(MEMBER), idempotency_key: `cashier:${VENUE}:prepaid_${PLAN}`, voided_at: null }] });
    const invoke = invokers(db, { at: { name: 'voidTime', how: 'refused' } });
    const report = await run(db, invoke);
    expect(report.failures.map((f) => f.code)).toEqual(['LEFTOVER_LEDGER_ROW', 'VOID_FAILED', 'LEFTOVER_NOT_CLEANED']);
    expect(invoke.calls).toEqual(['voidTime', 'scan', 'register', 'void', 'cancel']);
  });

  it('a retry that charges again is caught, even under another key', async () => {
    const db = seed();
    const report = await run(db, invokers(db, { doubleCharge: true }));
    expect(report.failures.map((f) => `${f.name} ${f.code}`)).toEqual([
      'cash_buy_in_retry RETRY_REFUSED', 'cash_buy_in_confirm OPERATION_WRONG', 'cash_buy_in_undo_confirm UNDO_INCOMPLETE',
    ]);
    expect(report.failures[1].detail).toMatch(/2 new live ledger row\(s\), expected 1; drawer net 20, expected 10/);
  });

  it('a void that does not give the time back is caught', async () => {
    const db = seed();
    const invoke = invokers(db);
    const real = invoke.voidTime;
    invoke.voidTime = vi.fn(async (...args) => { const r = await real(...args); db.tables.commander_members[0].time_balance_minutes += 60; return r; });
    const report = await run(db, invoke);
    expect(report.failures).toEqual([expect.objectContaining({ name: 'add_time_undo_confirm', code: 'UNDO_INCOMPLETE' })]);
    expect(report.failures[0].detail).toMatch(/time_balance_minutes is 75, expected 15/);
  });

  it('an unprovisioned room passes with named skips; once marked extended the same gap fails', async () => {
    const bare = { settings: [], plans: [], rotations: [] };
    const report = await run(...((db) => [db, invokers(db)])(seed(bare)));
    expect(report.ok).toBe(true);
    expect(report.skipped.map((s) => s.name)).toEqual(expect.arrayContaining(['table_credit', 'add_time', 'membership', 'fill_ticket', 'opening_bank_check', 'chip_preorder_check', 'player_box_check']));
    const marked = seed({ ...bare, tournament: { settings: { cashier_probe_extended: true } } });
    const strict = await run(marked, invokers(marked));
    expect(strict.failures.map((f) => `${f.name} ${f.code}`).sort()).toEqual([
      'add_time PREREQUISITE_MISSING', 'chip_preorder_check PREREQUISITE_MISSING', 'fill_ticket PREREQUISITE_MISSING',
      'membership PREREQUISITE_MISSING', 'opening_bank_check PREREQUISITE_MISSING', 'player_box_check PREREQUISITE_MISSING',
      'table_credit PREREQUISITE_MISSING',
    ]);
  });

  it('a run too slow to finish starts no further operation and says which it left out', async () => {
    const db = seed();
    const invoke = invokers(db);
    let clock = 0;
    const real = invoke.postCash;
    invoke.postCash = vi.fn(async (...args) => { if (args[1].type === 'cash_out') clock = LAST_OPERATION_START_MS + 1; return real(...args); });
    const report = await run(db, invoke, { now: () => clock });
    expect(report.failures).toEqual([expect.objectContaining({ code: 'TIME_BUDGET', detail: expect.stringMatching(/chip_fill, table_credit, add_time, membership/) })]);
    expect(money(db)).toEqual(clean);
  });

  it('a late run leaves the drawer out by name, and a drawer that turns slow is still closed', async () => {
    const at = async (limit, when, rows) => {
      const db = seed(rows);
      const invoke = invokers(db);
      let clock = 0;
      const real = invoke[when];
      invoke[when] = vi.fn(async (...args) => { clock = limit + 1; return real(...args); });
      return { db, report: await run(db, invoke, { now: () => clock }) };
    };
    const late = await at(LAST_DRAWER_START_MS, 'cancel');
    expect(late.report.failures).toEqual([expect.objectContaining({ name: 'drawer_time_budget', code: 'TIME_BUDGET' })]);
    expect(late.db.tables.commander_cashier_drawers).toEqual([]);
    // Already checked today: a slow hour has nothing to leave out.
    const passed = { id: 'd', venue_id: VENUE, staff_id: STAFF, status: 'closed', opening_cash: 100, expected_cash: 130, counted_cash: 130, variance: 0, variance_note: 'Cashier Probe Passed' };
    const done = await at(LAST_DRAWER_START_MS, 'cancel', { drawers: [passed] });
    expect(done.report.failures).toEqual([]);
    expect(done.report.skipped).toEqual([expect.objectContaining({ code: 'DONE_TODAY' })]);
    const slow = await at(LAST_OPERATION_START_MS, 'drawer');
    expect(slow.report.failures.map((f) => f.name)).toEqual(['drawer_time_budget', 'time_budget']);
    expect(slow.db.tables.commander_cashier_drawers).toEqual([expect.objectContaining({ status: 'closed', variance_note: 'Cashier Probe Incomplete' })]);
    expect(money(slow.db)).toEqual(clean);
  });

  describe('the charge checks give way to the cage operations on a slow hour (2026-12-23 02:42 UTC)', () => {
    const HOUR = 3600000;
    const slowRun = async (lastProof) => {
      const db = seed();
      const invoke = invokers(db);
      let clock = 0;
      const real = invoke.voidPayout;
      invoke.voidPayout = vi.fn(async (...args) => { clock = CHARGES_LAST_START_MS + 1; return real(...args); });
      const report = await run(db, invoke, { now: () => clock, lastChargeProofAt: lastProof });
      return { db, invoke, report };
    };
    const names = (report) => report.steps.map((x) => x.name);

    it('proved within the window: both skipped by name with the last proof, every cage operation still runs', async () => {
      const { db, invoke, report } = await slowRun(async () => CHARGES_LAST_START_MS + 1 - HOUR);
      expect(report.failures).toEqual([]);
      expect(invoke.rebuy).not.toHaveBeenCalled();
      expect(invoke.addon).not.toHaveBeenCalled();
      expect(report.skipped.filter((x) => x.code === 'TIME_BUDGET').map((x) => x.name)).toEqual(['rebuy', 'addon']);
      expect(report.skipped.find((x) => x.name === 'rebuy').detail).toMatch(/last proved/);
      for (const op of ['cash_buy_in', 'cash_out', 'chip_fill', 'table_credit', 'add_time', 'membership']) expect(names(report)).toContain(op);
      expect(money(db)).toEqual(clean);
    });

    it('never proved, proved too long ago, or unreadable: the skip is a failure', async () => {
      for (const lastProof of [async () => null, async () => CHARGES_LAST_START_MS + 1 - CHARGE_PROOF_MAX_AGE_MS - 1, async () => { throw new Error('log down'); }]) {
        const { db, invoke, report } = await slowRun(lastProof);
        expect(invoke.rebuy).not.toHaveBeenCalled();
        expect(report.failures).toEqual([expect.objectContaining({ name: 'rebuy', code: 'TIME_BUDGET' })]);
        expect(names(report)).toContain('membership');
        expect(money(db)).toEqual(clean);
      }
    });

    it('on time the charges run as before, and the proof is not even read', async () => {
      const db = seed();
      const proof = vi.fn(async () => null);
      const report = await run(db, invokers(db), { now: () => 0, lastChargeProofAt: proof });
      expect(proof).not.toHaveBeenCalled();
      expect(names(report)).toEqual(expect.arrayContaining(['rebuy_retry', 'addon_retry']));
    });

    it('reads the proof from this probe\'s own run record: the newest run where both replays passed', async () => {
      const rows = [
        { started_at: '2026-12-23T02:42:00Z', result: { steps: [{ name: 'rebuy', ok: true, skipped: true }] } },
        { started_at: '2026-12-23T01:42:00Z', result: { steps: [{ name: 'rebuy_retry', ok: true }, { name: 'addon_retry', ok: false }] } },
        { started_at: '2026-12-23T00:42:00Z', result: { steps: [{ name: 'rebuy_retry', ok: true }, { name: 'addon_retry', ok: true }] } },
      ];
      const asked = {};
      const q = { select: () => q, eq: (k, v) => { asked[k] = v; return q; }, order: () => q, limit: async () => ({ data: rows, error: null }) };
      const db = { from: (t) => { asked.table = t; return q; } };
      expect(await lastChargeProofAt(db)).toBe(Date.parse('2026-12-23T00:42:00Z'));
      expect(asked).toMatchObject({ table: 'cron_execution_log', job_name: CASHIER_PROBE_JOB });
      const { CRON_JOB_NAME } = await import('../../pages/api/internal/cashier-probe.js');
      expect(CASHIER_PROBE_JOB).toBe(CRON_JOB_NAME);
    });
  });

  it('the charge window leaves the measured slow-hour chain room to finish', () => {
    // 02:42 slow run: about 6.8 s of charges and 21 s after them.
    expect(CHARGES_LAST_START_MS + 6_800 + 21_000).toBeLessThanOrEqual(LAST_OPERATION_START_MS);
  });

  it('what starts last can still finish before the hub relay gives up at 55 s', () => {
    expect(LAST_OPERATION_START_MS + 15_000).toBeLessThanOrEqual(55_000);
    expect(LAST_DRAWER_START_MS).toBeLessThan(LAST_OPERATION_START_MS - 10_000);
  });

  it('another run in progress: refused, nothing called', async () => {
    const db = seed({ cash: [{ id: 'x', venue_id: VENUE, type: 'cash_out', amount: 10, processed_by: STAFF, idempotency_key: `cashier:${VENUE}:cashier-probe:a:cash_out`, voided_at: null, created_at: new Date().toISOString() }] });
    const invoke = invokers(db);
    const report = await run(db, invoke);
    expect(report).toMatchObject({ ok: false, refused: true });
    expect(report.failures[0].code).toBe('RUN_IN_PROGRESS');
    expect(invoke.calls).toEqual([]);
  });

  it('owns only rows it can prove: venue, staff row, key shape and member tag together', () => {
    const cfg = parseProbeConfig(rawConfig).config;
    const tag = memberTagFor(MEMBER);
    const row = (o) => ({ venue_id: VENUE, processed_by: STAFF, type: 'buy_in', notes: tag, idempotency_key: `cashier:${VENUE}:cashier-probe:1:buy_in`, ...o });
    const sale = { type: 'membership', idempotency_key: `cashier:${VENUE}:membership_${PLAN}` };
    expect([row(), row(sale), row({ tournament_id: TOURNEY, idempotency_key: 'tournament_register:e' }), row({ type: 'cash_out', tournament_id: TOURNEY, idempotency_key: 'tournament-payout:e' })].map((x) => isProbeLedgerRow(x, cfg, tag))).toEqual([true, true, true, true]);
    for (const no of [
      { venue_id: 1 }, { processed_by: MEMBER }, { processed_by: null }, { idempotency_key: null }, { idempotency_key: `cashier:${VENUE}:buyin-1` },
      { ...sale, notes: '' }, { ...sale, type: 'buy_in' }, { ...sale, idempotency_key: `cashier:${VENUE}:membership_x` },
      { tournament_id: ENTRY, idempotency_key: 'tournament_register:e' }, { tournament_id: ENTRY, idempotency_key: 'tournament-payout:e' },
      { tournament_id: TOURNEY, idempotency_key: 'tournament-payout:e', notes: 'Tournament Payout' },
    ]) expect(isProbeLedgerRow(row(no), cfg, tag)).toBe(false);
  });

  it('every void carries the probe reason', async () => {
    const db = seed();
    await run(db, invokers(db));
    expect(new Set(db.tables.commander_cash_transactions.map((r) => r.void_reason))).toEqual(new Set([PROBE_VOID_REASON]));
  });

  it('catches broken receipt signing, voided receipt verification, and non-finite Title 31 counts while still restoring the books', async () => {
    for (const [fail, expectedStep, expectedCode] of [
      [{ emptyReceiptToken: true }, 'cash_buy_in_receipt', 'RECEIPT_TOKEN_MISSING'],
      [{ wrongReceiptKind: 'comp' }, 'cash_buy_in_receipt', 'RECEIPT_VERIFY_WRONG'],
      [{ badTitle31: true }, 'title31_check', 'TITLE31_WRONG'],
      [{ staleReceiptVerify: true }, 'cash_buy_in_receipt_voided', 'RECEIPT_VOID_WRONG'],
      [{ allowSignVoided: true }, 'cash_buy_in_receipt_voided', 'RECEIPT_VOID_WRONG'],
    ]) {
      const db = seed();
      const report = await run(db, invokers(db, fail));
      expect(report.ok, expectedStep).toBe(false);
      expect(report.failures).toEqual(expect.arrayContaining([expect.objectContaining({ name: expectedStep, code: expectedCode })]));
      expect(money(db)).toEqual(clean);
    }
  });

  it('catches broken opening_bank_check, chip_preorder_check, and player_box_check idempotency while leaving zero residue', async () => {
    for (const [fail, expectedStep, expectedCode] of [
      [{ wrongOpeningBank: true }, 'opening_bank_check', 'OPENING_BANK_WRONG'],
      [{ emptyPreorderList: true }, 'chip_preorder_check', 'PREORDER_WRONG'],
      [{ boxDoubleDeposit: true }, 'player_box_check', 'PLAYER_BOX_REPLAY_WRONG'],
    ]) {
      const db = seed();
      const report = await run(db, invokers(db, fail));
      expect(report.ok, expectedStep).toBe(false);
      expect(report.failures).toEqual(expect.arrayContaining([expect.objectContaining({ name: expectedStep, code: expectedCode })]));
      expect(money(db)).toEqual(clean);
      expect(db.tables.commander_venue_settings[0].desk_customization?.tc_config?.last_open_day ?? null).toBeNull();
      expect(db.tables.commander_venue_settings[0].desk_customization?.tc_config?.player_boxes ?? null).toBeNull();
      expect(db.tables.commander_floor_calls).toEqual([]);
    }
  });
});

describe('cashier sandbox SQL', () => {
  it('the extension for the existing room is the same block a new room is provisioned with', () => {
    const block = (name) => readFileSync(`scripts/sandbox/${name}`, 'utf8').match(/DO \$extend\$[\s\S]*?END \$extend\$;/)?.[0];
    expect(block('extend-cashier-sandbox.sql')).toBeTruthy();
    expect(block('provision-cashier-sandbox.sql')).toBe(block('extend-cashier-sandbox.sql'));
    expect(block('extend-cashier-sandbox.sql')).toContain(PROBE_PLAN_NAME);
  });
});

/**
 * The paid rebuy and add-on retried with their keys (cashierProbeCharges.mjs,
 * 2026-12-22). The fake routes skip their pre-checks only when the REAL replay
 * reader (tournamentChargeReplay.js) recognises the key, so the 2026-12-17
 * regression is reproduced by breaking that reader (fail.replayBroken).
 */
describe('cashier probe: rebuy and add-on replays', () => {
  const clean = money(seed());
  const chargeRows = (db) => db.tables.commander_cash_transactions.filter((r) => /^Tournament (Rebuy|Add-on):/.test(String(r.notes || '').replace(/^\[MEMBER:[^\]]+\]\s*/, '')));

  it('each charge is answered, replayed on the second send, tagged, one row, then voided with the probe reason', async () => {
    const db = seed();
    const invoke = invokers(db);
    const report = await run(db, invoke);
    expect(report.failures).toEqual([]);
    const keys = [invoke.rebuy, invoke.addon].map((fn) => fn.mock.calls.map((c) => c[1].idempotency_key));
    for (const [first, second] of keys) {
      expect(first).toMatch(/^cashier-probe:[0-9a-f-]{36}:(rebuy|addon)$/);
      expect(second).toBe(first);
    }
    expect(invoke.rebuy.mock.calls[0][1]).toMatchObject({ tournament_id: TOURNEY, entry_id: ENTRY });
    const rows = chargeRows(db);
    expect(rows.map((r) => [r.amount, r.notes.startsWith(memberTagFor(MEMBER)), r.void_reason])).toEqual([[5, true, PROBE_VOID_REASON], [3, true, PROBE_VOID_REASON]]);
    expect(money(db)).toEqual(clean);
    expect(report.steps.find((s) => s.name === 'rebuy_retry').detail).toMatch(/original charge/);
  });

  it('a retried paid rebuy refused instead of replayed (the 2026-12-17 regression) fails by name, and the books still come back', async () => {
    const db = seed();
    const report = await run(db, invokers(db, { replayBroken: true }));
    expect(report.failures.map((f) => `${f.name} ${f.code}`)).toEqual(['rebuy_retry MAX_REBUYS_REACHED', 'addon_retry ADDON_ALREADY_TAKEN']);
    expect(report.failures[0].detail).toMatch(/refused instead of replayed/);
    expect(money(db)).toEqual(clean);
    expect(chargeRows(db).every((r) => r.voided_at)).toBe(true);
  });

  it('a retry that writes a second row is caught, and the add-on is not stacked on those books', async () => {
    const db = seed();
    const report = await run(db, invokers(db, { chargeTwice: true }));
    const names = report.failures.map((f) => `${f.name} ${f.code}`);
    expect(names.slice(0, 3)).toEqual(['rebuy_retry RETRY_NOT_REPLAYED', 'rebuy_confirm CHARGE_WRONG', 'rebuy_undo_confirm UNDO_INCOMPLETE']);
    expect(report.failures[1].detail).toMatch(/3 new live ledger row\(s\), expected 2/);
    expect(report.skipped).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'addon', code: 'STOPPED' })]));
  });

  it('a void that gives back the money and not the seat is caught (2026-12-24)', async () => {
    const db = seed();
    const report = await run(db, invokers(db, { entryKept: true }));
    expect(report.failures.map((f) => `${f.name} ${f.code}`)).toEqual(['addon_undo_confirm UNDO_INCOMPLETE', 'rebuy_undo_confirm UNDO_INCOMPLETE']);
    expect(report.failures[0].detail).toMatch(/entry is not as it was/);
  });

  it('with tables open, a rebuy left without a chair at one of them is caught (2026-12-24)', async () => {
    const db = seed();
    (db.tables.commander_tables ||= []).push({ id: 't2', venue_id: VENUE, tournament_id: TOURNEY, table_number: 2, max_seats: 9 });
    const report = await run(db, invokers(db));
    expect(report.failures.map((f) => `${f.name} ${f.code}`)).toEqual(['rebuy_seat REBUY_NOT_SEATED']);
  });

  it('a charge row without the member tag fails the confirm', async () => {
    const db = seed();
    const report = await run(db, invokers(db, { untaggedCharge: true }));
    expect(report.failures.map((f) => `${f.name} ${f.code}`)).toEqual(['rebuy_confirm CHARGE_WRONG', 'addon_confirm CHARGE_WRONG']);
    expect(report.failures[0].detail).toMatch(/member tag missing/);
    expect(money(db)).toEqual(clean);
  });

  it('a tournament that does not allow the charges is a named configuration failure, never a skip', async () => {
    const db = seed({ tournament: { allows_rebuys: false, max_rebuys: null, rebuy_amount: 0 } });
    const invoke = invokers(db);
    const report = await run(db, invoke);
    expect(report.ok).toBe(false);
    expect(report.failures).toEqual([expect.objectContaining({ name: 'rebuy', code: 'PROBE_TOURNAMENT_NOT_CONFIGURED' })]);
    expect(report.failures[0].detail).toMatch(/allows_rebuys is not true; rebuy_amount is 0; max_rebuys is empty \(unlimited\)/);
    expect(report.failures[0].detail).toMatch(/set allows_rebuys true, rebuy_amount above 0, max_rebuys 1/);
    // The add-on needs the entry in play that the rebuy would have put there; said so by name.
    expect(report.skipped).toEqual([expect.objectContaining({ name: 'addon', code: 'STOPPED', detail: expect.stringMatching(/did not land/) })]);
    expect(invoke.rebuy).not.toHaveBeenCalled();

    const noAddon = seed({ tournament: { allows_addon: false } });
    const second = await run(noAddon, invokers(noAddon));
    expect(second.failures).toEqual([expect.objectContaining({ name: 'addon', code: 'PROBE_TOURNAMENT_NOT_CONFIGURED' })]);
    // Unlimited rebuys cannot show a refused retry: still a failure.
    const unlimited = seed({ tournament: { max_rebuys: null } });
    expect((await run(unlimited, invokers(unlimited))).failures.map((f) => f.name)).toEqual(['rebuy']);
  });

  it('a charge row left live by a killed run is the probe\'s own and is voided by the next run', async () => {
    const key = 'cashier-probe:77777777-7777-4777-8777-777777777777:rebuy';
    const db = seed({ cash: [{
      id: 'old-rebuy', venue_id: VENUE, tournament_id: TOURNEY, type: 'buy_in', amount: 4, payment_method: 'cash', processed_by: STAFF,
      notes: `${memberTagFor(MEMBER)} Tournament Rebuy: Cage Probe (ID: ${ENTRY})`, idempotency_key: key, voided_at: null, created_at: '2026-12-18T00:00:00Z',
    }] });
    const report = await run(db, invokers(db));
    expect(report.failures.map((f) => f.code)).toEqual(['LEFTOVER_LEDGER_ROW']);
    expect(db.tables.commander_cash_transactions.find((r) => r.id === 'old-rebuy').void_reason).toBe(PROBE_VOID_REASON);
    const cfg = parseProbeConfig(rawConfig).config;
    const tag = memberTagFor(MEMBER);
    const row = (o) => ({ venue_id: VENUE, processed_by: STAFF, tournament_id: TOURNEY, notes: tag, idempotency_key: key, ...o });
    expect(isProbeLedgerRow(row({}), cfg, tag)).toBe(true);
    for (const no of [{ notes: 'Tournament Rebuy' }, { tournament_id: ENTRY }, { idempotency_key: 'cashier-probe:x:rebuy' }, { idempotency_key: `${key}:again` }, { processed_by: MEMBER }]) {
      expect(isProbeLedgerRow(row(no), cfg, tag)).toBe(false);
    }
  });
});

describe('cashier probe: seeding adopts the registered entry', () => {
  const ADOPTION_KEYS = ['probe_adoption_check', 'adopted_by_seeding_at', 'adopted_from_status'];
  const entryMeta = (db) => db.tables.commander_tournament_entries.find((e) => e.id === ENTRY)?.metadata || {};

  it('calls commander_adopt_live_entry by member card with the marker and no stack or seat, then leaves no trace', async () => {
    const db = seed();
    const report = await run(db, invokers(db));
    expect(report.failures).toEqual([]);
    const call = db.rpcCalls.find((c) => c.fn === 'commander_adopt_live_entry');
    expect(call.args).toEqual({
      p_tournament_id: TOURNEY, p_player_id: null, p_member_id: MEMBER, p_markers: { probe_adoption_check: true }, p_chips: null, p_table: null, p_seat: null,
    });
    for (const k of ADOPTION_KEYS) expect(entryMeta(db)).not.toHaveProperty(k);
    expect(entryMeta(db)).toMatchObject({ member_id: MEMBER });
    expect(report.steps.find((s) => s.name === 'adoption_undo').ok).toBe(true);
  });

  it('adoption answering another entry id fails by name, and the marker still comes off', async () => {
    const db = seed({ adopt: { adoptWrongId: true } });
    const report = await run(db, invokers(db));
    expect(report.failures).toEqual([expect.objectContaining({ name: 'adoption_check', code: 'ADOPTED_ANOTHER_ENTRY' })]);
    expect(report.failures[0].detail).toMatch(/entry 99999999-9999-4999-8999-999999999999 was adopted/);
    for (const k of ADOPTION_KEYS) expect(entryMeta(db)).not.toHaveProperty(k);
  });

  it('a seeding call that adds a second entry is caught', async () => {
    const db = seed({ adopt: { adoptInserts: true } });
    const report = await run(db, invokers(db));
    const f = report.failures.find((x) => x.name === 'adoption_check');
    expect(f.code).toBe('ADOPTED_ANOTHER_ENTRY');
    expect(f.detail).toMatch(/2 live entries for the member, expected 1/);
  });

  it('adoption that seats the entry with no stack or seat given is caught', async () => {
    const db = seed({ adopt: { adoptSeats: true } });
    const report = await run(db, invokers(db));
    const f = report.failures.find((x) => x.name === 'adoption_check');
    expect(f.code).toBe('ADOPTION_WRONG');
    expect(f.detail).toMatch(/status changed from registered to seated/);
  });

  it('the function missing or failing is a failure, not a pass', async () => {
    const db = seed({ adopt: { adoptError: true } });
    const report = await run(db, invokers(db));
    expect(report.failures).toEqual([expect.objectContaining({ name: 'adoption_check', code: 'ADOPTION_FAILED' })]);
  });

  it('restoredMetadata removes only the adoption keys the entry did not already have', () => {
    expect(restoredMetadata(
      { member_id: MEMBER, probe_adoption_check: true, adopted_by_seeding_at: 't', adopted_from_status: 'registered', other: 1 },
      { member_id: MEMBER, adopted_from_status: 'alternate' },
    )).toEqual({ member_id: MEMBER, adopted_from_status: 'alternate', other: 1 });
    expect(restoredMetadata(null, null)).toEqual({});
  });
});
