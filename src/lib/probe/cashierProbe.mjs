/**
 * CASHIER PROBE - the cage's sign-in probe (2026-12-18).
 *
 * The login-bridge probe (loginBridgeProbe.mjs) proves staff can get IN. This
 * proves the cage can do its job once they are in: look a member up the way
 * the cashier scan does, register them into a tournament and take the buy-in,
 * then undo both the way staff undo a wrong registration. It runs against ONE
 * dedicated sandbox venue and never anywhere else.
 *
 * The real server code runs, not copies of it. The caller
 * (pages/api/internal/cashier-probe.js) supplies `invoke`, four functions that
 * call the production route handlers in-process:
 *   scan     -> pages/api/members/scan.js            (POST, record_visit false)
 *   register -> pages/api/tournaments/[id]/register.js (POST)
 *   voidCash -> pages/api/cashier.js                  (PATCH, the cashier void)
 *   cancel   -> pages/api/tournaments/[id]/entries.js  (DELETE, staff unregister)
 * Each returns { status, body } exactly as the route answered. This module
 * decides what to call, in what order, and what counts as a pass; it reads the
 * database (service client `db`) only to check config, refuse a non-sandbox
 * venue and confirm what the routes wrote.
 *
 * Fail closed: the sandbox guard runs before any write is invoked, and every
 * guard failure is a refusal that writes nothing.
 *
 * Runbook: docs/runbooks/cashier.md
 */
import { LIVE_ENTRY_STATUSES } from '../commander/tournamentEntryStatus.js';
import { CASHIER_ROLES } from '../commander/roleGuard.js';
import { isPreStart } from '../commander/tournamentRefunds.js';

export const RUNBOOK_PATH = 'docs/runbooks/cashier.md';
export const PROBE_VOID_REASON = 'Cashier Probe Undo';

/** The env var names the route reads. Values are never logged or returned. */
export const CASHIER_PROBE_ENV = Object.freeze({
  venueId: 'CASHIER_PROBE_VENUE_ID',
  memberId: 'CASHIER_PROBE_MEMBER_ID',
  tournamentId: 'CASHIER_PROBE_TOURNAMENT_ID',
  staffId: 'CASHIER_PROBE_STAFF_ID',
});

/** The floor sandbox (floorSandboxGuard.mjs) needs a venue with no money in it. */
export const FLOOR_SANDBOX_MEMBER_BATCH = 'floor-sandbox';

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
    if (!CASHIER_ROLES.includes(String(staff.role || ''))) reasons.push(`the probe staff role ${staff.role || 'none'} cannot take cage money`);
  }
  return { ok: reasons.length === 0, reasons };
}

async function single(query) {
  const { data, error } = await query;
  if (error) throw new Error(error.message || 'read failed');
  return data || null;
}

export async function readSandboxFacts(db, config) {
  const [audit, tournament, member, staff, floor] = await Promise.all([
    // The database's own sandbox audit (migration 20261211203500, service
    // role only) is the reader of poker_venues.is_sandbox, as for the floor
    // probe; it never reports a venue as sandbox that is not flagged.
    single(db.rpc('commander_floor_sandbox_audit', { p_venue: config.venueId })),
    single(db.from('commander_tournaments').select('id, venue_id, name, status, buyin_amount, buyin_fee').eq('id', config.tournamentId).maybeSingle()),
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

function errorCode(body) {
  if (!body || typeof body !== 'object') return null;
  if (typeof body.code === 'string') return body.code;
  if (body.error && typeof body.error === 'object' && typeof body.error.code === 'string') return body.error.code;
  return null;
}

function errorText(body) {
  if (!body || typeof body !== 'object') return '';
  const e = body.error;
  if (typeof e === 'string') return e;
  if (e && typeof e.message === 'string') return e.message;
  return typeof body.message === 'string' ? body.message : '';
}

function describe(res) {
  const code = errorCode(res?.body);
  const text = errorText(res?.body);
  return `HTTP ${res?.status ?? 'none'}${code ? ` ${code}` : ''}${text ? ` - ${text}` : ''}`.slice(0, 240);
}

/**
 * Run the probe.
 *
 * @param {object} deps
 * @param {object} deps.db          service client (reads only)
 * @param {object} deps.rawConfig   { venueId, memberId, tournamentId, staffId } from env
 * @param {object} deps.invoke      { scan, register, voidCash, cancel } (see header)
 * @param {Function} deps.memberTagFor  the ledger member tag (pages/api/cashier/title31.js)
 * @param {Function} [deps.prepareStaff] async (staffRow, venue) => staff context handed to invoke
 * @param {string} [deps.runId]     unique per run; becomes the registration idempotency key
 * @param {Function} [deps.now]     clock, ms
 */
export async function runCashierProbe(deps) {
  const { db, invoke, memberTagFor } = deps;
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

  const finish = (refused = false) => {
    const failures = steps.filter((s) => !s.ok);
    return {
      ok: failures.length === 0,
      refused,
      steps,
      failures,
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

  // 2. A live entry left by an earlier run is a failure (the previous run did
  // not undo itself). It is undone here so the next run starts clean.
  const leftover = await step('no_leftover_entry', async () => {
    const { data, error } = await db.from('commander_tournament_entries')
      .select('id, status')
      .eq('tournament_id', config.tournamentId)
      .eq('metadata->>member_id', config.memberId)
      .in('status', [...LIVE_ENTRY_STATUSES, 'alternate']);
    if (error) return { ok: false, detail: error.message, code: 'DB_ERROR' };
    const rows = data || [];
    return rows.length === 0
      ? { detail: 'none' }
      : { ok: false, value: rows, detail: `${rows.length} live probe entr${rows.length === 1 ? 'y' : 'ies'} left by an earlier run`, code: 'LEFTOVER_ENTRY' };
  });
  if (Array.isArray(leftover.value)) {
    for (const row of leftover.value) await undo('leftover', row.id);
  }

  // 3. Member lookup the way the cashier scan does it.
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

  // 4. Register through the cage registration route.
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
  if (!reg.ok) return finish();

  // 5. Confirm what the route wrote: the entry, and its buy-in row with the member tag.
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
  await step('confirm_buy_in_row', async () => {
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
      : { detail: `buy-in ${expectedAmount} tagged to the member` };
  });

  // 6. Undo, always attempted once an entry exists.
  await undo('undo', entryId);

  // 7. Prove the undo: entry cancelled, buy-in voided, nothing live left.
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

  return finish();
}
