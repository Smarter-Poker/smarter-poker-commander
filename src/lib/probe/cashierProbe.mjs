/**
 * CASHIER PROBE - the cage's sign-in probe (2026-12-18).
 *
 * The login-bridge probe (loginBridgeProbe.mjs) proves staff can get IN. This
 * proves the cage can do its job once they are in: look a member up the way
 * the cashier scan does, register them into a tournament and take the buy-in,
 * prove seeding would adopt that entry rather than add a second one
 * (cashierProbeAdoption.mjs), pay that entry a tournament prize and void the
 * payment (cashierProbePayout.mjs), take a paid rebuy and add-on each sent
 * twice with one key and void them (cashierProbeCharges.mjs), then undo the
 * registration the way staff undo a wrong one. Once per business day it works a cash drawer of its own from open
 * to count (cashierProbeDrawer.mjs). Then it does one of each cage operation
 * (cash game buy-in, sent twice with one key and looked up by that key; chip
 * cash-out; table chip fill; table credit; Add Time on the card; membership
 * payment; chip runner ticket, cashierProbeTicket.mjs), each undone before the
 * next starts. It runs against ONE dedicated sandbox venue and never anywhere
 * else.
 *
 * The real server code runs, not copies of it. The caller
 * (pages/api/internal/cashier-probe.js) supplies `invoke`, functions that
 * call the production route handlers in-process:
 *   scan           -> pages/api/members/scan.js            (POST, record_visit false)
 *   register       -> pages/api/tournaments/[id]/register.js (POST)
 *   voidCash       -> pages/api/cashier.js                  (PATCH, the cashier void)
 *   cancel         -> pages/api/tournaments/[id]/entries.js  (DELETE, staff unregister)
 *   postCash       -> pages/api/cashier.js                  (POST)
 *   sellTime       -> pages/api/cashier/prepaid.js          (POST)
 *   voidTime       -> pages/api/cashier/prepaid.js          (PATCH)
 *   sellMembership -> pages/api/cashier/membership.js       (POST)
 *   voidMembership -> pages/api/cashier/membership.js       (PATCH)
 *   lookupAttempt  -> pages/api/cashier.js                  (GET ?attempt_key=)
 *   signReceipt    -> pages/api/receipts/sign-cashier.js    (POST)
 *   verifyReceipt  -> pages/api/public/verify-receipt.js    (GET ?t=)
 *   title31        -> pages/api/cashier/title31.js          (GET)
 *   recordPayout   -> pages/api/tournaments/[id]/payout.js  (PUT)
 *   payPayout, voidPayout -> .../entries/[entryId]/pay.js   (POST)
 *   rebuy          -> .../entries/[entryId]/rebuy.js        (POST)
 *   addon          -> .../entries/[entryId]/addon.js        (POST)
 *   drawer, listDrawers   -> pages/api/cashier/drawers.js   (POST, GET)
 *   fillTicket, listTickets -> pages/api/cashier/fills.js   (POST, GET)
 * Each returns { status, body } exactly as the route answered. This module
 * decides what to call, in what order, and what counts as a pass; it reads the
 * database (service client `db`) only to check config, refuse a non-sandbox
 * venue and confirm what the routes wrote. Its direct writes: its own cancelled
 * chip runner ticket taken back out of the sandbox's settings, the seeding
 * adoption call (commander_adopt_live_entry) on its own entry, and that
 * entry's metadata put back after it.
 *
 * Fail closed: the sandbox guard runs before any write is invoked, and every
 * guard failure is a refusal that writes nothing.
 *
 * Nothing stays behind: "the books" are the venue's live (not voided) ledger
 * rows, the drawer figure the Cashier screen computes from them, and the
 * member's balances and membership. They are read once before the first write
 * and every undo must bring them back to exactly that. An undo is attempted
 * whatever failed before it. If one does not land, no further operation
 * starts, and the next run voids what is left before it begins, touching only
 * what it can prove is the probe's own (isProbeLedgerRow, isProbeDrawer,
 * isProbeTicket). The one thing kept is a closed drawer, one per business day.
 *
 * Runbook: docs/runbooks/cashier.md
 */
import { LIVE_ENTRY_STATUSES } from '../commander/tournamentEntryStatus.js';
import { CASHIER_ROLES } from '../commander/roleGuard.js';
import { isPreStart } from '../commander/tournamentRefunds.js';
import { readPreviousCreditDealer } from '../commander/cashierReceiptDetails.server.js';
import { drawerCheck, isProbeDrawer } from './cashierProbeDrawer.mjs';
import { payoutCheck, payoutEntryOf } from './cashierProbePayout.mjs';
import {
  PROBE_VOID_REASON, answeredOk, describe, errorCode, instant, refusedStep, single, toCents, verdict,
} from './cashierProbeShared.mjs';
import { ticketCheck } from './cashierProbeTicket.mjs';
import { CHARGE_KEY_PATTERN, chargeCheck } from './cashierProbeCharges.mjs';
import { adoptionCheck } from './cashierProbeAdoption.mjs';
import { extendedChecks } from './cashierProbeExtended.mjs';

export const RUNBOOK_PATH = 'docs/runbooks/cashier.md';
export { PROBE_VOID_REASON };

/** The env var names the route reads. Values are never logged or returned. */
export const CASHIER_PROBE_ENV = Object.freeze({
  venueId: 'CASHIER_PROBE_VENUE_ID',
  memberId: 'CASHIER_PROBE_MEMBER_ID',
  tournamentId: 'CASHIER_PROBE_TOURNAMENT_ID',
  staffId: 'CASHIER_PROBE_STAFF_ID',
});

/** The floor sandbox (floorSandboxGuard.mjs) needs a venue with no money in it. */
export const FLOOR_SANDBOX_MEMBER_BATCH = 'floor-sandbox';

/** What the cage operations use. Provisioned by scripts/sandbox/*cashier-sandbox.sql. */
export const PROBE_PLAN_NAME = 'Cashier Probe Membership';
export const PROBE_TABLE_NUMBER = 1;
const OPERATION_AMOUNT = 10;
const TIME_MINUTES = 60;
/**
 * commander_tournaments.settings key of the probe tournament, set by the same
 * transaction that adds the settings row, plan and dealer rotation. Without
 * it a missing one of those is a named skipped step; with it, a failure, so a
 * provisioned check can never quietly stop checking.
 */
export const EXTENDED_MARKER = 'cashier_probe_extended';

/**
 * Nothing new starts after these; the hub relay gives up at 55 s.
 * Measured in production on 2026-12-22 (run at 00:42 UTC, 25.6 s in all): the
 * drawer check started 11.7 s in and the drawer and cage operations took
 * 13.9 s. The rebuy, add-on and adoption steps added that day are about 12 more
 * handler calls at about 0.7 s, so the drawer check now starts about 20 s in
 * and finishes about 34 s in. 26 s leaves a slow hour 6 s of room before the
 * drawer check is skipped (a TIME_BUDGET failure, never a silent pass). The
 * last cage operation now starts about 32 s in; nothing starts after 40 s, so
 * whatever starts last keeps the 15 s it needs to send and undo itself before
 * the relay's 55 s (pinned in tests/unit/cashierProbe.test.js).
 */
export const LAST_OPERATION_START_MS = 40_000;
export const LAST_DRAWER_START_MS = 26_000;
// The paid rebuy and add-on (cashierProbeCharges.mjs) start only when the run is
// at most this far in after the payout check: about 9 s on an ordinary hour,
// 12.4 s on the slow 2026-12-23 02:42 UTC run, which then reached the 40 s
// operation limit before membership. A slow hour skips them by name so the
// cage operations keep their time; CHARGE_PROOF_MAX_AGE_MS makes sure a skip
// never hides them for long.
export const CHARGES_LAST_START_MS = 11_000;
// A skipped charge check fails the run when this probe has not proved both
// replays (rebuy_retry and addon_retry passing) in a run this recent.
export const CHARGE_PROOF_MAX_AGE_MS = 3 * 60 * 60 * 1000;
// This probe's own run record (pages/api/internal/cashier-probe.js CRON_JOB_NAME).
export const CASHIER_PROBE_JOB = '/commander/internal/cashier-probe';

/** When this probe last proved both charge replays, from its own run record; null if never or unreadable. */
export async function lastChargeProofAt(db) {
  const { data, error } = await db.from('cron_execution_log')
    .select('started_at, result')
    .eq('job_name', CASHIER_PROBE_JOB)
    .order('started_at', { ascending: false })
    .limit(12);
  if (error) throw error;
  const proved = (data || []).find((run) => {
    const steps = Array.isArray(run?.result?.steps) ? run.result.steps : [];
    const ok = (name) => steps.some((st) => st?.name === name && st.ok === true);
    return ok('rebuy_retry') && ok('addon_retry');
  });
  return proved ? Date.parse(proved.started_at) : null;
}
/** Longer than any run can live (maxDuration 60 s): a younger row may be a run still going. */
export const RUN_LIFETIME_MS = 90_000;
const LIVE_ROW_LIMIT = 500;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class CashierProbeRefusal extends Error {
  constructor(reasons) {
    super(`Cashier probe refused to run: ${reasons.join('; ')}`);
    this.name = 'CashierProbeRefusal';
    this.reasons = reasons;
  }
}

export function parseProbeConfig(raw = {}) {
  const reasons = [];
  const venueText = String(raw.venueId ?? '').trim();
  const venueId = /^[1-9][0-9]{0,9}$/.test(venueText) ? Number(venueText) : null;
  if (venueId == null) reasons.push(`${CASHIER_PROBE_ENV.venueId} is not set to a venue id`);
  const ids = {};
  for (const key of ['memberId', 'tournamentId', 'staffId']) {
    const text = String(raw[key] ?? '').trim();
    if (!UUID.test(text)) reasons.push(`${CASHIER_PROBE_ENV[key]} is not set to an id`);
    else ids[key] = text.toLowerCase();
  }
  return { ok: reasons.length === 0, reasons, config: { venueId, ...ids } };
}

/**
 * May the probe write here? Pure: every fact comes from `facts`, read by
 * readSandboxFacts. Anything it cannot prove is a refusal.
 */
export function evaluateCashierSandbox(config, facts = {}) {
  const reasons = [];
  const { venue, tournament, member, staff, floorSandboxMembers } = facts;
  const v = String(config.venueId);
  if (!venue) reasons.push(`venue ${v} does not exist`);
  else if (venue.is_sandbox !== true) reasons.push(`venue ${v} is not flagged sandbox (poker_venues.is_sandbox)`);
  if (!Number.isInteger(floorSandboxMembers)) reasons.push('the floor sandbox check could not be read');
  else if (floorSandboxMembers > 0) {
    reasons.push(`venue ${v} is the floor sandbox (its probe needs a venue with no money); use a separate cashier sandbox venue`);
  }
  if (!tournament) reasons.push('the probe tournament does not exist');
  else {
    if (String(tournament.venue_id) !== v) reasons.push('the probe tournament belongs to another venue');
    if (!isPreStart(tournament.status)) reasons.push(`the probe tournament is ${tournament.status || 'unknown'}, not open for registration before the start`);
    const total = (Number(tournament.buyin_amount) || 0) + (Number(tournament.buyin_fee) || 0);
    if (!(total > 0)) reasons.push('the probe tournament has no buy-in, so there is no cash row to check');
  }
  if (!member) reasons.push('the probe member does not exist');
  else {
    if (String(member.venue_id) !== v) reasons.push('the probe member belongs to another venue');
    // A linked account would get a push and a "Just Registered" story every hour.
    if (member.user_id) reasons.push('the probe member is linked to a player account; use a card with no account');
    const st = String(member.membership_status || '').toLowerCase();
    if (st === 'banned' || st === 'suspended') reasons.push(`the probe member is ${st}`);
  }
  if (!staff) reasons.push('the probe staff row does not exist');
  else {
    if (String(staff.venue_id) !== v) reasons.push('the probe staff row belongs to another venue');
    if (staff.is_active !== true) reasons.push('the probe staff row is not active');
    // Rows this staff row processed are the probe's own only while no person can sign in as it.
    if (staff.user_id || staff.linked_user_id) reasons.push('the probe staff row is linked to an account; use a staff row with no account');
    if (!CASHIER_ROLES.includes(String(staff.role || ''))) reasons.push(`the probe staff role ${staff.role || 'none'} cannot take cage money`);
  }
  return { ok: reasons.length === 0, reasons };
}

export async function readSandboxFacts(db, config) {
  const [audit, tournament, member, staff, floor] = await Promise.all([
    // The database's own sandbox audit (migration 20261211203500, service
    // role only) is the reader of poker_venues.is_sandbox, as for the floor
    // probe; it never reports a venue as sandbox that is not flagged.
    single(db.rpc('commander_floor_sandbox_audit', { p_venue: config.venueId })),
    single(db.from('commander_tournaments').select('id, venue_id, name, status, buyin_amount, buyin_fee, settings').eq('id', config.tournamentId).maybeSingle()),
    single(db.from('commander_members').select('id, venue_id, user_id, first_name, last_name, membership_status').eq('id', config.memberId).maybeSingle()),
    single(db.from('commander_staff').select('id, venue_id, role, is_active, user_id, linked_user_id, display_name').eq('id', config.staffId).maybeSingle()),
    db.from('commander_members').select('id', { count: 'exact', head: true })
      .eq('venue_id', config.venueId).eq('test_batch', FLOOR_SANDBOX_MEMBER_BATCH),
  ]);
  const venue = audit && audit.venue_found === true
    ? { id: config.venueId, is_sandbox: audit.venue_is_sandbox === true }
    : null;
  return {
    venue, tournament, member, staff,
    floorSandboxMembers: floor?.error ? null : (Number.isInteger(floor?.count) ? floor.count : null),
  };
}

/**
 * Is this live ledger row provably the probe's own? It must be in the sandbox
 * venue, processed by the probe's staff row (no account, no PIN: only the
 * probe signs a session for it) and carry a key only the probe's operations
 * produce. Anything else is left alone.
 */
export function isProbeLedgerRow(row, config, memberTag) {
  if (!row || String(row.venue_id) !== String(config.venueId)) return false;
  if (String(row.processed_by || '').toLowerCase() !== config.staffId) return false;
  const key = String(row.idempotency_key || '');
  const prefix = `cashier:${config.venueId}:`;
  if (key.startsWith(`${prefix}cashier-probe:`)) return true;
  const tagged = String(row.notes || '').includes(memberTag);
  // A rebuy or add-on keeps the key it was sent with (cashierProbeCharges.mjs).
  if (CHARGE_KEY_PATTERN.test(key)) return tagged && String(row.tournament_id) === config.tournamentId;
  if (key.startsWith('tournament_register:') || payoutEntryOf(row)) return tagged && String(row.tournament_id) === config.tournamentId;
  const sale = key.startsWith(prefix) ? key.slice(prefix.length).match(/^(prepaid|membership)_(.+)$/) : null;
  return Boolean(sale) && UUID.test(sale[2]) && tagged
    && row.type === (sale[1] === 'prepaid' ? 'time_purchase' : 'membership');
}

/** The member fields a cage operation may touch, in comparable form. */
function memberState(m) {
  return {
    time_balance_minutes: Number(m.time_balance_minutes) || 0,
    comp_balance: toCents(m.comp_balance),
    membership_tier: m.membership_tier ?? null,
    membership_status: m.membership_status ?? null,
    membership_expires: instant(m.membership_expires),
    membership_active: m.membership_active === true,
    membership_expires_at: instant(m.membership_expires_at),
  };
}

/** How the books differ from `before`; `expected` overrides what should have changed. */
function booksDrift(before, after, { liveIds = [], drawerDelta = 0, member = {} } = {}) {
  const problems = [];
  const known = new Set(before.live.map((r) => String(r.id)));
  const now = new Set(after.live.map((r) => String(r.id)));
  const added = [...now].filter((id) => !known.has(id));
  const gone = [...known].filter((id) => !now.has(id));
  const wanted = liveIds.map(String);
  if (added.length !== wanted.length || added.some((id) => !wanted.includes(id))) {
    problems.push(`${added.length} new live ledger row(s), expected ${wanted.length}`);
  }
  if (gone.length) problems.push(`${gone.length} ledger row(s) that were live are not`);
  if (toCents(after.drawer) !== toCents(before.drawer) + drawerDelta * 100) {
    problems.push(`drawer net ${after.drawer}, expected ${before.drawer + drawerDelta}`);
  }
  const want = { ...before.member, ...member };
  for (const [field, value] of Object.entries(want)) {
    if (after.member[field] !== value) problems.push(`member ${field} is ${after.member[field]}, expected ${value}`);
  }
  return problems;
}

/**
 * Run the probe.
 *
 * @param {object} deps
 * @param {object} deps.db          service client (reads only)
 * @param {object} deps.rawConfig   { venueId, memberId, tournamentId, staffId } from env
 * @param {object} deps.invoke      the route callers (see header)
 * @param {Function} deps.memberTagFor  the ledger member tag (pages/api/cashier/title31.js)
 * @param {Function} deps.classify  the ledger's row classifier (classifyCashTxType, pages/api/cashier.js)
 * @param {Function} deps.summarize the Cashier screen's day summary (summarizeCashierDay, same file)
 * @param {Function} [deps.newId]   a fresh uuid, for the cage operations' keys
 * @param {Function} [deps.prepareStaff] async (staffRow, venue) => staff context handed to invoke
 * @param {string} [deps.runId]     unique per run; becomes the registration idempotency key
 * @param {Function} [deps.now]     clock, ms
 */
export async function runCashierProbe(deps) {
  const { db, invoke, memberTagFor, classify, summarize } = deps;
  const newId = deps.newId || (() => globalThis.crypto.randomUUID());
  const now = deps.now || (() => Date.now());
  const runId = String(deps.runId || now()).slice(0, 80);
  const steps = [];
  const startedAt = now();

  const step = async (name, fn) => {
    const t0 = now();
    try {
      const out = await fn();
      const ok = out?.ok !== false;
      steps.push({ name, ok, ms: now() - t0, detail: out?.detail || '', ...(out?.code ? { code: out.code } : {}) });
      return { ok, value: out?.value };
    } catch (err) {
      steps.push({ name, ok: false, ms: now() - t0, detail: String(err?.message || err).slice(0, 240), code: 'PROBE_EXCEPTION' });
      return { ok: false };
    }
  };

  const skip = (name, detail, code) => steps.push({ name, ok: true, skipped: true, ms: 0, detail, code });

  const finish = (refused = false) => {
    const failures = steps.filter((s) => !s.ok);
    return {
      ok: failures.length === 0,
      refused,
      steps,
      failures,
      skipped: steps.filter((s) => s.skipped),
      elapsed_ms: now() - startedAt,
      runbook: RUNBOOK_PATH,
    };
  };

  // 1. Configuration and the sandbox guard. Nothing is written before both pass.
  const parsed = parseProbeConfig(deps.rawConfig);
  if (!parsed.ok) {
    steps.push({ name: 'config', ok: false, ms: 0, detail: parsed.reasons.join('; '), code: 'PROBE_NOT_CONFIGURED' });
    return finish(true);
  }
  const config = parsed.config;
  let facts = null;
  const guard = await step('sandbox_guard', async () => {
    facts = await readSandboxFacts(db, config);
    const verdict = evaluateCashierSandbox(config, facts);
    return verdict.ok
      ? { detail: `venue ${config.venueId} is a sandbox venue` }
      : { ok: false, detail: verdict.reasons.join('; '), code: 'SANDBOX_REFUSED' };
  });
  if (!guard.ok) return finish(true);

  const staff = deps.prepareStaff ? await deps.prepareStaff(facts.staff, facts.venue) : facts.staff;
  const { tournament, member } = facts;
  const memberTag = memberTagFor(config.memberId);
  const own = (row) => isProbeLedgerRow(row, config, memberTag);
  const expectedAmount = Math.round(((Number(tournament.buyin_amount) || 0) + (Number(tournament.buyin_fee) || 0)) * 100) / 100;

  // Undo for one entry: the cashier void of its buy-in row, then the staff
  // unregister. Void first, so the cashier's own void path is the one tested;
  // the unregister then finds no live buy-in to refund.
  const undo = async (label, entryId) => {
    const cash = await step(`${label}_read_cash_row`, async () => {
      const { data, error } = await db.from('commander_cash_transactions')
        .select('id, voided_at')
        .eq('venue_id', config.venueId)
        .eq('idempotency_key', `tournament_register:${entryId}`)
        .maybeSingle();
      if (error) return { ok: false, detail: error.message, code: 'DB_ERROR' };
      return { value: data || null, detail: data ? 'found' : 'no buy-in row' };
    });
    if (cash.value && !cash.value.voided_at) {
      await step(`${label}_void_cash_row`, async () => {
        const res = await invoke.voidCash(staff, { transaction_id: cash.value.id, void_reason: PROBE_VOID_REASON });
        return res?.status === 200 && res?.body?.success
          ? { detail: 'voided through the cashier void' }
          : { ok: false, detail: describe(res), code: errorCode(res?.body) || 'VOID_FAILED' };
      });
    }
    await step(`${label}_cancel_entry`, async () => {
      const res = await invoke.cancel(staff, { tournament_id: config.tournamentId, entry_id: entryId });
      return res?.status === 200 && res?.body?.success
        ? { detail: 'cancelled through the staff unregister' }
        : { ok: false, detail: describe(res), code: errorCode(res?.body) || 'CANCEL_FAILED' };
    });
  };

  const readBooks = async () => {
    const [rows, row] = await Promise.all([
      single(db.from('commander_cash_transactions')
        .select('id, venue_id, tournament_id, type, amount, payment_method, processed_by, notes, idempotency_key, created_at, voided_at')
        .eq('venue_id', config.venueId).is('voided_at', null).neq('type', 'void')
        .order('created_at', { ascending: false }).limit(LIVE_ROW_LIMIT)),
      single(db.from('commander_members')
        .select('time_balance_minutes, comp_balance, membership_tier, membership_status, membership_expires, membership_active, membership_expires_at')
        .eq('id', config.memberId).eq('venue_id', config.venueId).maybeSingle()),
    ]);
    const live = rows || [];
    if (live.length >= LIVE_ROW_LIMIT) throw new Error(`${LIVE_ROW_LIMIT} or more live ledger rows in the sandbox; the books cannot be compared`);
    if (!row) throw new Error('the probe member could not be read');
    return { live, drawer: Number(summarize(live)?.net_cash_flow) || 0, member: memberState(row) };
  };
  const voidRow = (row) => {
    const paidEntry = payoutEntryOf(row);
    if (paidEntry) return invoke.voidPayout(staff, { tournament_id: config.tournamentId, entry_id: paidEntry, reason: PROBE_VOID_REASON });
    const body = { transaction_id: row.id, void_reason: PROBE_VOID_REASON };
    if (row.type === 'time_purchase') return invoke.voidTime(staff, { ...body, prepaid_void: true });
    if (row.type === 'membership') return invoke.voidMembership(staff, body);
    return invoke.voidCash(staff, body);
  };
  const liveEntries = () => db.from('commander_tournament_entries')
    .select('id, status')
    .eq('tournament_id', config.tournamentId)
    .eq('metadata->>member_id', config.memberId)
    .in('status', [...LIVE_ENTRY_STATUSES, 'alternate']);

  let before = null;
  const booksNow = async (expect) => booksDrift(before, await readBooks(), expect);
  const payouts = payoutCheck({ db, invoke, staff, config, tournament, memberTag, step, booksNow });
  const charges = chargeCheck({ db, invoke, staff, config, memberTag, step, skip, booksNow, newId });
  const adoption = adoptionCheck({ db, config, step });
  const tickets = ticketCheck({ db, invoke, staff, config, step, amount: OPERATION_AMOUNT, tableNumber: PROBE_TABLE_NUMBER });
  const extended = extendedChecks({ db, invoke, staff, config, step, amount: OPERATION_AMOUNT });
  const drawers = drawerCheck({
    db, invoke, staff, config, step, skip, operation, amount: OPERATION_AMOUNT,
    buyIn: (key) => ledgerOperation('buy_in', key, cashBody(), { method: 'cash', drawer: OPERATION_AMOUNT }),
    tooLateToStart: () => now() - startedAt > LAST_DRAWER_START_MS,
    late: () => now() - startedAt > LAST_OPERATION_START_MS,
  });

  // 2. Another run may still be going (a manual call beside the hourly one).
  // Its live rows, drawer and ticket look like leftovers; undoing them would break it.
  const alone = await step('no_run_in_progress', async () => {
    const [{ live }, held, ownTickets, extLeftovers] = await Promise.all([
      readBooks(), drawers.readHeld(), tickets.readOwn(), extended.readLeftovers(),
    ]);
    const started = [
      ...live.filter(own).map((r) => r.created_at),
      ...held.filter((d) => isProbeDrawer(d, config)).map((d) => d.opened_at),
      ...ownTickets.map((t) => t.created_at),
      ...extLeftovers.timestamps,
    ];
    const young = started.filter((at) => now() - instant(at) < RUN_LIFETIME_MS).length;
    return young
      ? { ok: false, detail: `${young} probe record(s) are under ${RUN_LIFETIME_MS / 1000} s old; another run may still be going`, code: 'RUN_IN_PROGRESS' }
      : { value: { held, ownTickets, extLeftovers }, detail: 'none' };
  });
  if (!alone.ok) return finish(true);

  // 3. Anything left live by an earlier run is a failure (the previous run did
  // not undo itself). It is undone here so this run starts clean.
  const leftover = await step('no_leftover_entry', async () => {
    const { data, error } = await liveEntries();
    if (error) return { ok: false, detail: error.message, code: 'DB_ERROR' };
    const rows = data || [];
    return rows.length === 0
      ? { detail: 'none' }
      : { ok: false, value: rows, detail: `${rows.length} live probe entr${rows.length === 1 ? 'y' : 'ies'} left by an earlier run`, code: 'LEFTOVER_ENTRY' };
  });
  if (Array.isArray(leftover.value)) {
    for (const row of leftover.value) {
      await payouts.undo('leftover_payout', row.id);
      await undo('leftover', row.id);
    }
  }
  const leftoverRows = await step('no_leftover_ledger_row', async () => {
    const rows = (await readBooks()).live.filter(own);
    return rows.length === 0
      ? { detail: 'none' }
      : { ok: false, value: rows, detail: `${rows.length} live probe ledger row(s) left by an earlier run`, code: 'LEFTOVER_LEDGER_ROW' };
  });
  // Newest first: a membership void only restores the sale that is on the card.
  for (const row of leftoverRows.value || []) {
    await step('leftover_void_ledger_row', async () => {
      const res = await voidRow(row);
      return res?.status === 200 && res?.body?.success
        ? { detail: `${row.type} voided` }
        : { ok: false, detail: describe(res), code: errorCode(res?.body) || 'VOID_FAILED' };
    });
  }
  // After the ledger: a row voided while its drawer is open comes back out of it.
  const { held, ownTickets, extLeftovers } = alone.value;
  await step('no_leftover_drawer', async () => {
    const foreign = held.filter((d) => !isProbeDrawer(d, config)).length;
    if (foreign) return { ok: false, detail: `${foreign} open drawer(s) of the probe staff row were not opened by the probe; left alone`, code: 'DRAWER_NOT_OURS' };
    return held.length ? { ok: false, detail: `${held.length} drawer(s) left open by an earlier run`, code: 'LEFTOVER_DRAWER' } : { detail: 'none' };
  });
  await drawers.recover(held);
  if (ownTickets.length) {
    await step('no_leftover_ticket', async () => ({ ok: false, detail: `${ownTickets.length} chip runner ticket(s) left by an earlier run`, code: 'LEFTOVER_TICKET' }));
    await tickets.undo('leftover_ticket');
  }
  await extended.recover(extLeftovers);
  // The books every undo must restore. None while a leftover is still live.
  await step('read_books', async () => {
    const books = await readBooks();
    const stuck = books.live.filter(own).length;
    if (stuck) return { ok: false, detail: `${stuck} probe ledger row(s) are still live after the cleanup`, code: 'LEFTOVER_NOT_CLEANED' };
    before = books;
    return { detail: `${books.live.length} live ledger row(s), drawer net ${books.drawer}` };
  });

  // 4. Member lookup the way the cashier scan does it.
  let entrantName = null;
  const scan = await step('scan_member', async () => {
    const res = await invoke.scan(staff, { qr_code: config.memberId, venue_id: config.venueId, record_visit: false });
    const found = res?.body?.data?.member;
    if (res?.status !== 200 || !res?.body?.success || !found) {
      return { ok: false, detail: describe(res), code: errorCode(res?.body) || 'SCAN_FAILED' };
    }
    if (String(found.id) !== config.memberId) return { ok: false, detail: 'scan resolved a different member', code: 'SCAN_WRONG_MEMBER' };
    entrantName = `${found.first_name || ''} ${found.last_name || ''}`.trim()
      || `${member.first_name || ''} ${member.last_name || ''}`.trim() || 'Cashier Probe';
    return { detail: 'member resolved' };
  });
  if (!scan.ok) return finish();

  // 5. Register through the cage registration route.
  let entryId = null;
  const reg = await step('register', async () => {
    const res = await invoke.register(staff, {
      tournament_id: config.tournamentId,
      member_id: config.memberId,
      player_name: entrantName,
      payment_method: 'cash',
      idempotency_key: `cashier-probe:${runId}`,
    });
    const entry = res?.body?.data?.entry;
    if (res?.status !== 201 || !res?.body?.success || !entry?.id) {
      return { ok: false, detail: describe(res), code: errorCode(res?.body) || 'REGISTER_FAILED' };
    }
    entryId = entry.id;
    return { detail: res.body.data.is_alternate ? 'registered as an alternate' : 'registered' };
  });
  if (!reg.ok) {
    // The route may have written the entry and then failed to answer.
    const stray = await step('register_left_nothing', async () => {
      const { data, error } = await liveEntries();
      if (error) return { ok: false, detail: error.message, code: 'DB_ERROR' };
      return data?.length
        ? { ok: false, value: data, detail: 'the refused registration left a live entry', code: 'REGISTER_LEFT_ENTRY' }
        : { detail: 'no entry was written' };
    });
    for (const row of stray.value || []) await undo('undo', row.id);
    await cageOperations();
    return finish();
  }

  // 6. Confirm what the route wrote: the entry, and its buy-in row with the member tag.
  await step('confirm_entry', async () => {
    const { data, error } = await db.from('commander_tournament_entries')
      .select('id, tournament_id, status, metadata')
      .eq('id', entryId).maybeSingle();
    if (error) return { ok: false, detail: error.message, code: 'DB_ERROR' };
    if (!data) return { ok: false, detail: 'entry not found after registration', code: 'ENTRY_MISSING' };
    if (String(data.tournament_id) !== config.tournamentId) return { ok: false, detail: 'entry is in another tournament', code: 'ENTRY_WRONG_TOURNAMENT' };
    if (![...LIVE_ENTRY_STATUSES, 'alternate'].includes(data.status)) return { ok: false, detail: `entry status is ${data.status}`, code: 'ENTRY_NOT_LIVE' };
    if (String(data.metadata?.member_id || '') !== config.memberId) return { ok: false, detail: 'entry is not linked to the probe member', code: 'ENTRY_MEMBER_MISSING' };
    return { detail: `entry ${data.status}` };
  });
  const buyIn = await step('confirm_buy_in_row', async () => {
    const { data, error } = await db.from('commander_cash_transactions')
      .select('id, venue_id, tournament_id, type, amount, notes, voided_at')
      .eq('venue_id', config.venueId)
      .eq('idempotency_key', `tournament_register:${entryId}`)
      .maybeSingle();
    if (error) return { ok: false, detail: error.message, code: 'DB_ERROR' };
    if (!data) return { ok: false, detail: 'no buy-in row for the entry', code: 'BUY_IN_ROW_MISSING' };
    const problems = [];
    if (data.type !== 'buy_in') problems.push(`type ${data.type}`);
    if (String(data.tournament_id) !== config.tournamentId) problems.push('not linked to the tournament');
    if (Math.round(Number(data.amount) * 100) !== Math.round(expectedAmount * 100)) problems.push(`amount ${data.amount}, expected ${expectedAmount}`);
    if (!String(data.notes || '').startsWith(memberTagFor(config.memberId))) problems.push('member tag missing');
    if (data.voided_at) problems.push('already voided');
    return problems.length
      ? { ok: false, detail: problems.join('; '), code: 'BUY_IN_ROW_WRONG' }
      : { detail: `buy-in ${expectedAmount} tagged to the member`, value: data.id };
  });

  // 7. Seeding adopts that entry instead of adding a second one. Moves no money.
  await adoption.run(entryId);

  // 8. Pay that entry a prize, and take it back; then a paid rebuy and add-on,
  // each retried with its key, and taken back. Not on books already wrong.
  if (before && buyIn.ok) {
    await payouts.run(entryId, buyIn.value);
    const at = now() - startedAt;
    if (at <= CHARGES_LAST_START_MS) {
      await charges.run(entryId, buyIn.value, expectedAmount);
    } else {
      let lastProof = null;
      let unreadable = null;
      try { lastProof = await (deps.lastChargeProofAt || lastChargeProofAt)(db); } catch (err) { unreadable = err?.message || String(err); }
      const why = `not started: the run was ${(at / 1000).toFixed(1)} s in, past ${CHARGES_LAST_START_MS / 1000} s, so the cage operations keep their time`;
      if (!unreadable && lastProof && now() - lastProof <= CHARGE_PROOF_MAX_AGE_MS) {
        for (const name of ['rebuy', 'addon']) skip(name, `${why}; last proved ${new Date(lastProof).toISOString()}`, 'TIME_BUDGET');
      } else {
        await step('rebuy', async () => ({
          ok: false,
          detail: `${why}, and ${unreadable ? `the last proof could not be read (${unreadable.slice(0, 120)})` : lastProof ? `the last proof (${new Date(lastProof).toISOString()}) is older than ${CHARGE_PROOF_MAX_AGE_MS / 3600000} h` : 'no run has proved them'}`,
          code: 'TIME_BUDGET',
        }));
        skip('addon', why, 'TIME_BUDGET');
      }
    }
  } else {
    skip('payout', 'not started: the registration or the books before it are not as they should be', 'STOPPED');
    for (const name of ['rebuy', 'addon']) skip(name, 'not started: the registration or the books before it are not as they should be', 'STOPPED');
  }

  // 9. Undo, always attempted once an entry exists.
  await undo('undo', entryId);

  // 10. Prove the undo: entry cancelled, buy-in voided, nothing live left.
  await step('confirm_undo', async () => {
    const [{ data: entry, error: eErr }, { data: cash, error: cErr }] = await Promise.all([
      db.from('commander_tournament_entries').select('id, status').eq('id', entryId).maybeSingle(),
      db.from('commander_cash_transactions').select('id, voided_at')
        .eq('venue_id', config.venueId).eq('idempotency_key', `tournament_register:${entryId}`).maybeSingle(),
    ]);
    if (eErr || cErr) return { ok: false, detail: (eErr || cErr).message, code: 'DB_ERROR' };
    const problems = [];
    if (entry?.status !== 'cancelled') problems.push(`entry is ${entry?.status || 'missing'}`);
    if (cash && !cash.voided_at) problems.push('buy-in row is still live');
    return problems.length ? { ok: false, detail: problems.join('; '), code: 'UNDO_INCOMPLETE' } : { detail: 'entry cancelled, buy-in voided' };
  });

  // 11. The drawer of the day, then one of each cage operation.
  await cageOperations();
  return finish();

  function cashBody() {
    return { venue_id: config.venueId, member_id: config.memberId, player_name: entrantName, payment_method: 'cash' };
  }

  /** A plain ledger operation through the Cashier POST and void. */
  function ledgerOperation(type, key, body, expect) {
    return {
      key,
      send: () => invoke.postCash(staff, { venue_id: config.venueId, type, amount: OPERATION_AMOUNT, ...body, idempotency_key: key }),
      voidWith: (row) => voidRow({ id: row.id }),
      expect: { type, amount: OPERATION_AMOUNT, drawer: 0, ...expect },
    };
  }

  /**
   * One operation: send it, confirm the row and the books, void it, confirm
   * the books are back. `drawer` is the open drawer the row must join and come
   * back out of. Returns { ok: every step passed, restored: the books are back }.
   */
  async function operation({ name, key, send, voidWith, retry, expect, drawer = null }) {
    const storedKey = `cashier:${config.venueId}:${key}`;
    const rowsByKey = async () => await single(db.from('commander_cash_transactions')
      .select('id, venue_id, type, amount, payment_method, table_number, processed_by, notes, voided_at, void_reason, drawer_id, void_drawer_id')
      .eq('venue_id', config.venueId).eq('idempotency_key', storedKey)) || [];
    const drawerHolds = async (undone) => (drawer ? await drawer.holds(undone) : []);
    const drawerProblems = (row, undone) => {
      if (!drawer) return [];
      const problems = [];
      if (String(row?.drawer_id) !== String(drawer.id)) problems.push('the row did not join the open drawer');
      if (undone && String(row?.void_drawer_id) !== String(drawer.id)) problems.push('the void did not come back out of the drawer');
      return problems;
    };
    let id = null;
    let lookup = null;
    let receiptToken = null;
    const sent = await step(name, async () => {
      const res = await send();
      if (res?.status !== 201 || !res?.body?.success || !res?.body?.data?.id) {
        return { ok: false, detail: describe(res), code: errorCode(res?.body) || 'OPERATION_FAILED' };
      }
      id = res.body.data.id;
      return { detail: `recorded ${expect.amount}` };
    });
    if (sent.ok && retry) {
      await step(`${name}_retry`, async () => {
        const res = await send();
        if (res?.status !== 200 || !res?.body?.success) return { ok: false, detail: describe(res), code: errorCode(res?.body) || 'RETRY_REFUSED' };
        if (res.body.replayed !== true || String(res.body.data?.id) !== String(id)) {
          return { ok: false, detail: 'the repeat was not answered with the original transaction', code: 'RETRY_NOT_REPLAYED' };
        }
        return { detail: 'the same key answered the original transaction' };
      });
      // What the Cashier page asks when an answer never arrived. Reads only: it
      // runs beside the confirm below.
      lookup = step(`${name}_lookup`, async () => {
        const [known, unknown] = await Promise.all([
          invoke.lookupAttempt(staff, { venue_id: config.venueId, attempt_key: key }),
          invoke.lookupAttempt(staff, { venue_id: config.venueId, attempt_key: `${key}:never-sent` }),
        ]);
        for (const res of [known, unknown]) if (!answeredOk(res)) return refusedStep(res, 'LOOKUP_FAILED');
        const problems = [];
        if (known.body.data?.recorded !== true || String(known.body.data?.transaction?.id) !== String(id)) problems.push('a recorded key was not answered with its transaction');
        if (unknown.body.data?.recorded !== false || unknown.body.data?.transaction) problems.push('a key that was never sent was answered as recorded');
        return verdict(problems, 'LOOKUP_WRONG', 'recorded is answered yes, never sent is answered no');
      });
    }
    if (sent.ok) {
      await step(`${name}_confirm`, async () => {
        const [rows, after, holds] = await Promise.all([rowsByKey(), readBooks(), drawerHolds(false)]);
        if (rows.length !== 1) return { ok: false, detail: `${rows.length} ledger rows for one operation`, code: 'LEDGER_ROW_COUNT' };
        const row = rows[0];
        const problems = [];
        if (String(row.id) !== String(id)) problems.push('the answered transaction is not the stored one');
        if (classify(row) !== expect.type) problems.push(`type ${classify(row)}, expected ${expect.type}`);
        if (toCents(row.amount) !== toCents(expect.amount)) problems.push(`amount ${row.amount}, expected ${expect.amount}`);
        if (row.payment_method !== expect.method) problems.push(`paid by ${row.payment_method}, expected ${expect.method}`);
        if (String(row.processed_by || '').toLowerCase() !== config.staffId) problems.push('not recorded to the probe staff row');
        if (expect.table ? Number(row.table_number) !== expect.table : !String(row.notes || '').includes(memberTag)) {
          problems.push(expect.table ? 'table number missing' : 'member tag missing');
        }
        problems.push(...holds, ...drawerProblems(row, false));
        problems.push(...booksDrift(before, after, { liveIds: [id], drawerDelta: expect.drawer, member: expect.member?.(after.member) }));
        return problems.length
          ? { ok: false, detail: problems.join('; '), code: 'OPERATION_WRONG' }
          : { detail: `one row, drawer ${expect.drawer >= 0 ? '+' : ''}${expect.drawer}` };
      });
    }
    await lookup;
    if (sent.ok && retry) {
      await step(`${name}_receipt`, async () => {
        const signed = await invoke.signReceipt(staff, { transaction_id: String(id), venue_id: config.venueId });
        if (!answeredOk(signed)) return refusedStep(signed, 'RECEIPT_SIGN_FAILED');
        const token = typeof signed.body?.data?.token === 'string' ? signed.body.data.token.trim() : '';
        if (!token) return { ok: false, detail: 'signed receipt returned no token', code: 'RECEIPT_TOKEN_MISSING' };
        receiptToken = token;
        const verified = await invoke.verifyReceipt(staff, { t: token });
        if (!answeredOk(verified)) return refusedStep(verified, 'RECEIPT_VERIFY_FAILED');
        const data = verified.body?.data || {};
        const problems = [];
        if (data.authentic !== true) problems.push(`authentic is ${data.authentic}, expected true`);
        if (data.voided !== false) problems.push(`voided is ${data.voided}, expected false`);
        if (data.kind !== 'cashier') problems.push(`kind is ${data.kind}, expected cashier`);
        return verdict(problems, 'RECEIPT_VERIFY_WRONG', 'signed and verified authentic cashier receipt');
      });
      await step('title31_check', async () => {
        const res = await invoke.title31(staff, { venue_id: config.venueId });
        if (!answeredOk(res)) return refusedStep(res, 'TITLE31_FAILED');
        const data = res.body?.data || {};
        const finiteCount = (v) => (typeof v === 'number' || (typeof v === 'string' && v.trim() !== '')) && Number.isFinite(Number(v));
        const problems = [];
        if (!finiteCount(data.ctr_count)) problems.push(`ctr_count is ${data.ctr_count}`);
        if (!finiteCount(data.mtl_count)) problems.push(`mtl_count is ${data.mtl_count}`);
        return verdict(problems, 'TITLE31_WRONG', `ctr ${Number(data.ctr_count)}, mtl ${Number(data.mtl_count)}`);
      });
    }
    // Whatever happened above, void whatever the key left live.
    const voided = await step(`${name}_undo`, async () => {
      const live = (await rowsByKey()).filter((r) => !r.voided_at);
      if (!live.length) return sent.ok ? { ok: false, detail: 'no live row to void', code: 'LEDGER_ROW_MISSING' } : { detail: 'nothing was written' };
      const res = await voidWith(live[0]);
      return res?.status === 200 && res?.body?.success
        ? { detail: 'voided' }
        : { ok: false, detail: describe(res), code: errorCode(res?.body) || 'VOID_FAILED' };
    });
    if (sent.ok && retry && voided.ok) {
      await step(`${name}_receipt_voided`, async () => {
        const problems = [];
        if (receiptToken) {
          const verified = await invoke.verifyReceipt(staff, { t: receiptToken });
          if (!answeredOk(verified)) return refusedStep(verified, 'RECEIPT_VERIFY_FAILED');
          const data = verified.body?.data || {};
          if (data.authentic !== false) problems.push(`authentic is ${data.authentic}, expected false`);
          if (data.voided !== true) problems.push(`voided is ${data.voided}, expected true`);
        } else {
          problems.push('no token from live receipt step');
        }
        const reSigned = await invoke.signReceipt(staff, { transaction_id: String(id), venue_id: config.venueId });
        if (reSigned?.status !== 409) problems.push(`signing a voided transaction answered HTTP ${reSigned?.status ?? 'none'}, expected 409`);
        return verdict(problems, 'RECEIPT_VOID_WRONG', 'voided token rejected and re-sign refused 409');
      });
    }
    const undone = await step(`${name}_undo_confirm`, async () => {
      const [rows, after, holds] = await Promise.all([rowsByKey(), readBooks(), drawerHolds(Boolean(sent.ok))]);
      const problems = booksDrift(before, after);
      if (rows.some((r) => !r.voided_at)) problems.push('the ledger row is still live');
      else if (rows.some((r) => r.void_reason !== PROBE_VOID_REASON)) problems.push('the void has another reason');
      if (sent.ok) problems.push(...holds, ...drawerProblems(rows[0], true));
      return problems.length
        ? { ok: false, detail: problems.join('; '), code: 'UNDO_INCOMPLETE' }
        : { detail: 'ledger, drawer and member as before' };
    });
    return {
      ok: steps.every((s) => s.ok || !(s.name.startsWith(name) || (retry && s.name === 'title31_check'))),
      restored: undone.ok,
    };
  }

  async function cageOperations() {
    const names = ['cash_buy_in', 'cash_out', 'chip_fill', 'table_credit', 'add_time', 'membership'];
    const sideNames = ['fill_ticket', 'opening_bank_check', 'chip_preorder_check', 'player_box_check'];
    const clean = before && await step('books_after_registration', async () => {
      const problems = booksDrift(before, await readBooks());
      return problems.length ? { ok: false, detail: problems.join('; '), code: 'UNDO_INCOMPLETE' } : { detail: 'unchanged' };
    });
    // Never stack a new operation on books an undo did not restore.
    if (!clean?.ok) {
      for (const name of ['cashier_drawer', ...names, ...sideNames]) skip(name, 'not started: the books are not as they were', 'STOPPED');
      return;
    }

    const runKey = `cashier-probe:${newId()}`;
    if (!await drawers.run(runKey)) {
      for (const name of [...names, ...sideNames]) skip(name, 'not started: the drawer check did not undo its buy-in', 'STOPPED');
      return;
    }

    let found = null;
    await step('read_prerequisites', async () => {
      const [settings, plans, dealer] = await Promise.all([
        single(db.from('commander_venue_settings').select('venue_id, time_billing_rate').eq('venue_id', config.venueId).maybeSingle()),
        single(db.from('commander_membership_plans').select('id, tier, price_weekly')
          .eq('venue_id', config.venueId).eq('name', PROBE_PLAN_NAME).eq('is_active', true).order('id').limit(1)),
        readPreviousCreditDealer(db, config.venueId, PROBE_TABLE_NUMBER),
      ]);
      found = { settings, plan: plans?.[0] || null, dealer };
      return { detail: 'read' };
    });
    const rate = Math.round((Number(found?.settings?.time_billing_rate) || 0) * 100) / 100;
    const missing = {
      table_credit: found?.dealer ? null : `no finished dealer rotation at table ${PROBE_TABLE_NUMBER}`,
      add_time: rate > 0 ? null : 'no venue settings row with a time billing rate',
      membership: !found?.settings ? 'no venue settings row' : !found.plan ? `no active plan named ${PROBE_PLAN_NAME}` : null,
      fill_ticket: found?.settings ? null : 'no venue settings row',
      opening_bank_check: found?.settings ? null : 'no venue settings row',
      chip_preorder_check: found?.settings ? null : 'no venue settings row',
      player_box_check: found?.settings ? null : 'no venue settings row',
    };
    const provisioned = tournament.settings?.[EXTENDED_MARKER] === true;

    const timeId = newId();
    const saleId = newId();
    const base = cashBody();
    const ledger = (type, body, expect) => ledgerOperation(type, `${runKey}:${type}`, body, expect);
    const atTable = { table_number: PROBE_TABLE_NUMBER };
    const chips = { method: 'chips', table: PROBE_TABLE_NUMBER };
    const build = {
      cash_buy_in: () => ({ ...ledger('buy_in', base, { method: 'cash', drawer: OPERATION_AMOUNT }), retry: true }),
      cash_out: () => ledger('cash_out', base, { method: 'cash', drawer: -OPERATION_AMOUNT }),
      chip_fill: () => ledger('chip_fill', atTable, chips),
      table_credit: () => ledger('table_credit', atTable, chips),
      add_time: () => ({
        key: `prepaid_${timeId}`,
        send: () => invoke.sellTime(staff, {
          ...base, type: 'time_purchase', amount: rate, idempotency_key: `prepaid_${timeId}`,
          prepaid_card: { member_id: config.memberId, minutes: TIME_MINUTES, operation_id: timeId },
        }),
        voidWith: (row) => voidRow({ id: row.id, type: 'time_purchase' }),
        expect: {
          type: 'time_purchase', amount: rate, method: 'cash', drawer: rate,
          member: () => ({ time_balance_minutes: before.member.time_balance_minutes + TIME_MINUTES }),
        },
      }),
      membership: () => {
        const price = Number(found.plan.price_weekly);
        return {
          key: `membership_${saleId}`,
          send: () => invoke.sellMembership(staff, {
            ...base, type: 'membership', amount: price, plan_id: found.plan.id, operation_id: saleId, idempotency_key: `membership_${saleId}`,
          }),
          voidWith: (row) => voidRow({ id: row.id, type: 'membership' }),
          expect: {
            type: 'membership', amount: price, method: 'cash', drawer: price,
            member: (after) => ({
              membership_tier: found.plan.tier,
              membership_status: 'active',
              // The database sets the term; it must reach past now.
              membership_expires: after.membership_expires > now() ? after.membership_expires : 'a later date',
              // Derived columns: free while sold, exact again after the void.
              membership_active: after.membership_active,
              membership_expires_at: after.membership_expires_at,
            }),
          },
        };
      },
    };

    const missed = async (name) => {
      if (!missing[name]) return false;
      if (!found) skip(name, 'not started: the prerequisites could not be read', 'STOPPED');
      else if (provisioned) await step(name, async () => ({ ok: false, detail: missing[name], code: 'PREREQUISITE_MISSING' }));
      else skip(name, `${missing[name]}; run scripts/sandbox/extend-cashier-sandbox.sql`, 'PREREQUISITE_MISSING');
      return true;
    };
    // Settings and floor-call checks move no ledger rows, so they run sequentially
    // on their own track beside moneyOperations without racing desk_customization.
    const nonLedger = (async () => {
      if (!await missed('fill_ticket')) await tickets.run(runKey);
      if (now() - startedAt <= LAST_OPERATION_START_MS && !await missed('opening_bank_check')) {
        await extended.runOpeningBank();
      }
      if (now() - startedAt <= LAST_OPERATION_START_MS && !await missed('chip_preorder_check')) {
        await extended.runChipPreorder(runKey, entrantName);
      }
      if (now() - startedAt <= LAST_OPERATION_START_MS && !await missed('player_box_check')) {
        await extended.runPlayerBox(runKey, entrantName);
      }
    })();
    await moneyOperations();
    await nonLedger;

    async function moneyOperations() {
      for (const [i, name] of names.entries()) {
        if (now() - startedAt > LAST_OPERATION_START_MS) {
          await step('time_budget', async () => ({
            ok: false, detail: `the run was too slow to check: ${names.slice(i).join(', ')}`, code: 'TIME_BUDGET',
          }));
          return;
        }
        if (await missed(name)) continue;
        if (!(await operation({ name, ...build[name]() })).restored) {
          for (const rest of names.slice(i + 1)) skip(rest, `not started: ${name} was not undone`, 'STOPPED');
          return;
        }
      }
    }
  }
}
