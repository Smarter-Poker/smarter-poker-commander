/**
 * CMD-RPC (2026-12-10): stand-ins for the two Club Arena database functions
 * Commander now writes through, implementing the documented semantics of
 * 20261210071232_commander_desk_value_is_patched_by_key_under_a_row_lock and
 * 20261210071238_commander_tournament_payouts_recheck_the_total_under_a_lock
 * over the in-memory tables. The function body runs synchronously, which is
 * what the row lock / advisory lock gives: nothing else interleaves with it.
 */

import crypto from 'node:crypto';
import { summarizeCompLiabilityAging } from '../../../src/lib/commander/compExpiry';
import { NO_TIN_NOTE } from '../../../src/lib/commander/taxEvents';

const ALLOWED_TAX_EVENT_TYPES = new Set([
  'high_hand',
  'bad_beat_jackpot',
  'cash_jackpot',
  'promotion',
  'tournament_win',
  'other',
]);

function priorPlayerTinStatus(db, venueId, playerId) {
  if (!playerId) return null;
  const rows = (db.tables.commander_tax_events || [])
    .filter((te) => String(te.venue_id) === String(venueId)
      && String(te.player_id) === String(playerId)
      && (te.tin_status === 'on_file' || te.tin_status === 'refused'))
    .sort((a, b) => {
      const ta = new Date(a.tin_status_at || a.created_at || 0).getTime();
      const tb = new Date(b.tin_status_at || b.created_at || 0).getTime();
      return tb - ta;
    });
  return rows[0]?.tin_status || null;
}

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

export function deskPatch(db, a) {
  const path = a.p_path;
  if (a.p_venue_id === null || a.p_venue_id === undefined) return { ok: false, reason: 'venue_required' };
  if (!Array.isArray(path) || path.length < 1 || path.length > 2 || path.some((k) => !k)) {
    return { ok: false, reason: 'path_must_name_one_or_two_keys' };
  }
  const rows = (db.tables.commander_venue_settings = db.tables.commander_venue_settings || []);
  let row = rows.find((r) => String(r.venue_id) === String(a.p_venue_id));
  const found = Boolean(row);
  const was = row ? row.updated_at ?? null : null;
  if (a.p_expected_updated_at) {
    const same = was !== null && new Date(was).getTime() === new Date(a.p_expected_updated_at).getTime();
    if (!found || !same) return { ok: false, reason: 'desk_changed', updated_at: was };
  }
  if (!row) {
    row = { venue_id: a.p_venue_id, desk_customization: {}, updated_at: null };
    rows.push(row);
  }
  let desk = row.desk_customization && typeof row.desk_customization === 'object' && !Array.isArray(row.desk_customization)
    ? clone(row.desk_customization) : {};
  const value = a.p_value === null || a.p_value === undefined ? null : clone(a.p_value);
  if (path.length === 1) {
    if (value === null) delete desk[path[0]]; else desk[path[0]] = value;
  } else {
    let parent = desk[path[0]];
    parent = parent && typeof parent === 'object' && !Array.isArray(parent) ? parent : {};
    if (value === null) delete parent[path[1]]; else parent[path[1]] = value;
    desk[path[0]] = parent;
  }
  let stamp = Date.now();
  if (was !== null && stamp <= new Date(was).getTime()) stamp = new Date(was).getTime() + 1;
  const stampIso = new Date(stamp).toISOString();
  row.desk_customization = desk;
  row.updated_at = stampIso;
  if (a.p_updated_by) row.updated_by = a.p_updated_by;
  if (Array.isArray(db.writes)) db.writes.push({ table: 'commander_venue_settings', op: 'rpc:fn_commander_desk_patch', payload: a });
  return { ok: true, updated_at: stampIso, created: !found };
}

export function installDeskPatch(db) {
  db.rpcHandlers.fn_commander_desk_patch = (a) => ({ data: deskPatch(db, a), error: null });
  db.rpcHandlers.fn_commander_open_day = (a) => ({ data: openDay(db, a), error: null });
  return db;
}

// Actual transaction/constraint/rollback behavior is qualified separately on
// native PostgreSQL. This stand-in supplies the API's documented RPC result.
export function openDay(db, a) {
  const record = a.p_opening_record;
  if (!record || !a.p_venue_id) return { ok: false, reason: 'invalid_opening' };
  deskPatch(db, { p_venue_id: a.p_venue_id, p_path: ['tc_config', 'last_open_day'], p_value: record, p_updated_by: a.p_updated_by });
  const saved = deskPatch(db, { p_venue_id: a.p_venue_id, p_path: ['tc_config', 'room_status'], p_value: 'open', p_updated_by: a.p_updated_by });
  const row = db.tables.commander_venue_settings.find((r) => String(r.venue_id) === String(a.p_venue_id));
  row.room_open = true;
  return { ok: true, updated_at: saved.updated_at };
}

const UUIDISH = /^[0-9a-zA-Z-]+$/;
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

function recordPayouts(db, a) {
  const EPS = 0.01;
  const rows = a.p_rows;
  if (!a.p_tournament_id) return { ok: false, reason: 'tournament_required' };
  if (!Array.isArray(rows) || rows.length === 0) return { ok: false, reason: 'rows_required' };
  if (rows.length > 5000) return { ok: false, reason: 'too_many_rows' };
  const bad = rows.find((r) => !r || typeof r !== 'object'
    || !UUIDISH.test(String(r.entry_id || ''))
    || !isNum(r.payout_amount) || r.payout_amount < 0
    || ('payout_position' in r && r.payout_position !== null && !isNum(r.payout_position))
    || ('finish_position' in r && r.finish_position !== null && !isNum(r.finish_position))
    || ('status' in r && !['winner', 'cashed'].includes(r.status)));
  if (bad) return { ok: false, reason: 'invalid_row', row: bad };
  if (new Set(rows.map((r) => String(r.entry_id).toLowerCase())).size !== rows.length) {
    return { ok: false, reason: 'an_entry_is_named_twice' };
  }
  if (!(db.tables.commander_tournaments || []).some((t) => String(t.id) === String(a.p_tournament_id))) {
    return { ok: false, reason: 'tournament_not_found' };
  }
  const entries = (db.tables.commander_tournament_entries || []).filter((e) => String(e.tournament_id) === String(a.p_tournament_id));
  const missing = rows.find((r) => !entries.some((e) => String(e.id) === String(r.entry_id)));
  if (missing) return { ok: false, reason: 'entry_not_in_tournament', entry_id: missing.entry_id };

  const byId = new Map(rows.map((r) => [String(r.entry_id), r]));
  let before = 0;
  let after = 0;
  for (const e of entries) {
    const recorded = e.status !== 'cancelled' ? Math.max(Number(e.payout_amount) || 0, 0) : 0;
    before += recorded;
    const c = byId.get(String(e.id));
    after += c ? c.payout_amount : recorded;
  }
  if (after > before + EPS) {
    if (a.p_ceiling === null || a.p_ceiling === undefined) {
      return { ok: false, reason: 'ceiling_required', recorded_before: before, recorded_total: after };
    }
    if (after > Number(a.p_ceiling) + EPS) {
      return { ok: false, reason: 'payouts_exceed_prize_pool', recorded_before: before, recorded_total: after, ceiling: a.p_ceiling };
    }
  }
  const written = [];
  for (const e of entries) {
    const c = byId.get(String(e.id));
    if (!c) continue;
    e.payout_amount = c.payout_amount;
    if ('payout_position' in c) e.payout_position = c.payout_position === null ? null : Math.round(c.payout_position);
    if ('finish_position' in c) e.finish_position = c.finish_position === null ? null : Math.round(c.finish_position);
    if ('status' in c) e.status = c.status;
    written.push({ ...e });
  }
  db.writes.push({ table: 'commander_tournament_entries', op: 'rpc:fn_commander_record_tournament_payouts', payload: a });
  return { ok: true, recorded_before: before, recorded_total: after, ceiling: a.p_ceiling, entries: written };
}

export function installTournamentPayouts(db) {
  db.rpcHandlers.fn_commander_record_tournament_payouts = (a) => ({ data: recordPayouts(db, a), error: null });
  return db;
}

function round2(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return 0;
  return Math.round((v + Number.EPSILON) * 100) / 100;
}

function pgError(code, message) {
  return { data: null, error: { code, message } };
}

/**
 * Stand-in for public.fn_commander_comp_liability_aging matching
 * Club Arena migration 20261213014636_commander_promo_comp_atomic_rpcs.sql.
 */
export function compLiabilityAging(db, a = {}) {
  if (a.p_venue_id === null || a.p_venue_id === undefined) {
    return pgError('22023', 'fn_commander_comp_liability_aging: p_venue_id is required');
  }
  const expiryDays = a.p_expiry_days === null || a.p_expiry_days === undefined ? 0 : Number(a.p_expiry_days);
  const warningDays = a.p_warning_days === null || a.p_warning_days === undefined ? 14 : Number(a.p_warning_days);
  if (!Number.isFinite(expiryDays) || expiryDays < 0) {
    return pgError('22023', 'fn_commander_comp_liability_aging: p_expiry_days must be >= 0');
  }
  if (!Number.isFinite(warningDays) || warningDays < 0) {
    return pgError('22023', 'fn_commander_comp_liability_aging: p_warning_days must be >= 0');
  }
  const rawLimit = a.p_member_limit === null || a.p_member_limit === undefined ? 100 : Number(a.p_member_limit);
  const limit = Math.min(Math.max(Number.isFinite(rawLimit) ? Math.trunc(rawLimit) : 100, 0), 500);
  const rawOffset = a.p_member_offset === null || a.p_member_offset === undefined ? 0 : Number(a.p_member_offset);
  if (!Number.isFinite(rawOffset) || Math.trunc(rawOffset) < 0) {
    return pgError('22023', 'fn_commander_comp_liability_aging: p_member_offset must be >= 0');
  }
  const offset = Math.trunc(rawOffset);
  const now = a.p_now ? new Date(a.p_now) : new Date();

  const members = (db.tables.commander_members || []).filter(
    (m) => String(m.venue_id) === String(a.p_venue_id) && round2(m.comp_balance) > 0
  );
  const logs = (db.tables.commander_member_comp_log || []).filter(
    (l) => String(l.venue_id) === String(a.p_venue_id) && l.member_id && l.created_at
      && !['void', 'expired'].includes(String(l.type || ''))
  );
  const lastLogByMember = new Map();
  for (const l of logs) {
    const k = String(l.member_id);
    const prev = lastLogByMember.get(k);
    if (!prev || new Date(l.created_at).getTime() > new Date(prev).getTime()) {
      lastLogByMember.set(k, String(l.created_at));
    }
  }

  const summary = summarizeCompLiabilityAging(members, {
    lastLogByMember,
    expiryDays: Math.trunc(expiryDays),
    warningDays: Math.trunc(warningDays),
    now,
  });

  const expiringSlice = limit > 0
    ? summary.expiring_soon_members.slice(offset, offset + limit)
    : [];
  const eligibleSlice = limit > 0
    ? summary.eligible_members.slice(offset, offset + limit)
    : [];
  const truncatedExpiring = limit > 0
    ? summary.expiring_soon_members.length > offset + limit
    : summary.expiring_soon_members.length > 0;
  const truncatedEligible = limit > 0
    ? summary.eligible_members.length > offset + limit
    : summary.eligible_members.length > 0;
  const truncatedAny = truncatedExpiring || truncatedEligible;

  return {
    data: {
      ...summary,
      expiring_soon_members: expiringSlice,
      eligible_members: eligibleSlice,
      truncated: truncatedAny,
      truncated_members: truncatedAny,
      truncated_expiring_roster: truncatedExpiring,
      truncated_eligible_roster: truncatedEligible,
      truncated_logs: false,
      member_limit: limit,
      member_offset: offset,
      source: 'rpc',
    },
    error: null,
  };
}

function latestJackpotRow(rows, venueId, poolKey) {
  const matching = rows
    .filter((r) => String(r.venue_id) === String(venueId) && String(r.pool_key) === String(poolKey))
    .sort((a, b) => {
      const ta = new Date(a.created_at || 0).getTime();
      const tb = new Date(b.created_at || 0).getTime();
      if (tb !== ta) return tb - ta;
      return String(b.id || '').localeCompare(String(a.id || ''));
    });
  return matching[0] || null;
}

/**
 * Stand-in for public.fn_commander_jackpot_ledger_mutate matching
 * Club Arena migration 20261213014636_commander_promo_comp_atomic_rpcs.sql.
 */
export function jackpotLedgerMutate(db, a = {}) {
  if (a.p_venue_id === null || a.p_venue_id === undefined) {
    return pgError('22023', 'fn_commander_jackpot_ledger_mutate: p_venue_id is required');
  }
  const poolKey = String(a.p_pool_key || '').trim();
  if (!poolKey) {
    return pgError('22023', 'fn_commander_jackpot_ledger_mutate: p_pool_key is required');
  }
  const entryType = String(a.p_entry_type || '').trim().toLowerCase();
  if (!['drop', 'payout', 'seed_in', 'adjustment', 'transfer'].includes(entryType)) {
    return pgError('22023', `fn_commander_jackpot_ledger_mutate: invalid p_entry_type ${a.p_entry_type ?? '<null>'}`);
  }
  if (a.p_amount_cents === null || a.p_amount_cents === undefined || !Number.isFinite(Number(a.p_amount_cents))) {
    return pgError('22023', 'fn_commander_jackpot_ledger_mutate: p_amount_cents is required');
  }
  const amountCents = Math.trunc(Number(a.p_amount_cents));
  if (['drop', 'payout', 'seed_in', 'transfer'].includes(entryType) && amountCents <= 0) {
    return pgError('22023', `fn_commander_jackpot_ledger_mutate: p_amount_cents must be positive for ${entryType}`);
  }
  if (entryType === 'adjustment' && amountCents === 0) {
    return pgError('22023', 'fn_commander_jackpot_ledger_mutate: p_amount_cents must be non-zero for adjustment');
  }
  const hasExplicitSeed = a.p_seed_amount_cents !== null && a.p_seed_amount_cents !== undefined;
  const seedCents = hasExplicitSeed ? Math.trunc(Number(a.p_seed_amount_cents)) : 0;
  if (!Number.isFinite(seedCents) || seedCents < 0) {
    return pgError('22023', 'fn_commander_jackpot_ledger_mutate: p_seed_amount_cents must be >= 0');
  }
  const autoDrainBackup = Boolean(a.p_auto_drain_backup);
  const targetPoolKey = String(a.p_target_pool_key || '').trim() || null;
  const taxEventType = String(a.p_tax_event_type || 'bad_beat_jackpot').trim().toLowerCase();
  if (!ALLOWED_TAX_EVENT_TYPES.has(taxEventType)) {
    return pgError('22023', `fn_commander_jackpot_ledger_mutate: invalid p_tax_event_type ${a.p_tax_event_type ?? '<null>'}`);
  }
  const taxThreshold = a.p_tax_threshold === null || a.p_tax_threshold === undefined ? 600 : Number(a.p_tax_threshold);
  if (!Number.isFinite(taxThreshold) || taxThreshold < 0) {
    return pgError('22023', 'fn_commander_jackpot_ledger_mutate: p_tax_threshold must be >= 0');
  }
  const notes = String(a.p_notes || '').trim() || null;
  const createdBy = String(a.p_created_by || '').trim() || null;
  const backupPoolKey = String(a.p_backup_pool_key || '').trim() || null;
  const cageIdem = String(a.p_cage_idempotency_key || '').trim() || null;
  const transferIdem = String(a.p_idempotency_key || '').trim() || cageIdem;
  const taxNotes = String(a.p_tax_notes || '').trim() || null;
  const baseDate = a.p_now ? new Date(a.p_now) : new Date();
  const baseMs = Number.isNaN(baseDate.getTime()) ? Date.now() : baseDate.getTime();
  const nowIso = new Date(baseMs).toISOString();

  if (entryType === 'transfer') {
    if (!targetPoolKey) {
      return pgError('22023', 'fn_commander_jackpot_ledger_mutate: p_target_pool_key is required for transfer');
    }
    if (targetPoolKey === poolKey) {
      return pgError('22023', 'fn_commander_jackpot_ledger_mutate: p_target_pool_key must differ from p_pool_key');
    }
  }

  let effectiveBackupKey = backupPoolKey;
  if (entryType === 'payout') {
    if (!effectiveBackupKey && autoDrainBackup && poolKey === 'primary_bbj') {
      effectiveBackupKey = 'backup_bbj';
    }
    if ((seedCents > 0 || autoDrainBackup) && effectiveBackupKey && effectiveBackupKey === poolKey) {
      return pgError('22023', 'fn_commander_jackpot_ledger_mutate: p_backup_pool_key must differ from p_pool_key');
    }
  }

  const ledgerRows = (db.tables.commander_jackpot_ledger = db.tables.commander_jackpot_ledger || []);
  const latestPool = latestJackpotRow(ledgerRows, a.p_venue_id, poolKey);
  const currentBalanceCents = latestPool ? (Number(latestPool.balance_after_cents) || 0) : 0;
  const poolLastMs = latestPool?.created_at ? new Date(latestPool.created_at).getTime() : NaN;

  if (entryType === 'transfer') {
    if (transferIdem) {
      const existingOut = ledgerRows.find((r) => r.idempotency_key === transferIdem);
      if (existingOut) {
        const existingIn = ledgerRows.find(
          (r) => r.idempotency_key === `${transferIdem}:in` && String(r.venue_id) === String(a.p_venue_id)
        );
        if (
          String(existingOut.venue_id) !== String(a.p_venue_id)
          || existingOut.pool_key !== poolKey
          || existingOut.entry_type !== 'adjustment'
          || Number(existingOut.amount_cents) !== -amountCents
          || !existingIn
          || existingIn.pool_key !== targetPoolKey
          || Number(existingIn.amount_cents) !== amountCents
        ) {
          return pgError('23505', 'fn_commander_jackpot_ledger_mutate: idempotency_key conflict');
        }
        return {
          data: {
            entry: clone(existingOut),
            target_entry: clone(existingIn),
            balance_after_cents: existingOut.balance_after_cents,
            target_balance_after_cents: existingIn.balance_after_cents,
            pool_balance_cents: existingOut.balance_after_cents,
            target_pool_balance_cents: existingIn.balance_after_cents,
            replayed: true,
            backup_auto_seed: null,
            cage_recorded: false,
            cage_tx_id: null,
            tax_event_id: null,
            backup_balance_cents: null,
          },
          error: null,
        };
      }
      if (ledgerRows.some((r) => r.idempotency_key === `${transferIdem}:in`)) {
        return pgError('23505', 'fn_commander_jackpot_ledger_mutate: idempotency_key conflict');
      }
    }

    const latestTarget = latestJackpotRow(ledgerRows, a.p_venue_id, targetPoolKey);
    const targetBalanceBefore = latestTarget ? (Number(latestTarget.balance_after_cents) || 0) : 0;
    const targetLastMs = latestTarget?.created_at ? new Date(latestTarget.created_at).getTime() : NaN;
    const afterSourceCents = currentBalanceCents - amountCents;
    if (afterSourceCents < 0) {
      return pgError('P0001', 'Insufficient Pool Balance');
    }
    const afterTargetCents = targetBalanceBefore + amountCents;
    const writeMs = Math.max(
      baseMs,
      Number.isFinite(poolLastMs) ? poolLastMs + 1 : baseMs,
      Number.isFinite(targetLastMs) ? targetLastMs + 1 : baseMs
    );
    const writeNowIso = new Date(writeMs).toISOString();
    const sourceEntry = {
      id: crypto.randomUUID(),
      venue_id: Number(a.p_venue_id),
      pool_key: poolKey,
      entry_type: 'adjustment',
      amount_cents: -amountCents,
      balance_after_cents: afterSourceCents,
      notes: `[TRANSFER_TO:${targetPoolKey}] ${notes || 'Transfer'}`,
      created_by: createdBy,
      created_at: writeNowIso,
      idempotency_key: transferIdem || null,
    };
    const targetEntry = {
      id: crypto.randomUUID(),
      venue_id: Number(a.p_venue_id),
      pool_key: targetPoolKey,
      entry_type: 'seed_in',
      amount_cents: amountCents,
      balance_after_cents: afterTargetCents,
      notes: `[TRANSFER_FROM:${poolKey}] ${notes || 'Transfer'}`,
      created_by: createdBy,
      created_at: writeNowIso,
      idempotency_key: transferIdem ? `${transferIdem}:in` : null,
    };
    ledgerRows.push(sourceEntry, targetEntry);
    if (Array.isArray(db.writes)) {
      db.writes.push({ table: 'commander_jackpot_ledger', op: 'rpc:fn_commander_jackpot_ledger_mutate', payload: a });
    }
    return {
      data: {
        entry: clone(sourceEntry),
        target_entry: clone(targetEntry),
        balance_after_cents: afterSourceCents,
        target_balance_after_cents: afterTargetCents,
        pool_balance_cents: afterSourceCents,
        target_pool_balance_cents: afterTargetCents,
        replayed: false,
        backup_auto_seed: null,
        cage_recorded: false,
        cage_tx_id: null,
        tax_event_id: null,
        backup_balance_cents: null,
      },
      error: null,
    };
  }

  let backupBalanceCents = null;
  let backupLastMs = NaN;
  if (effectiveBackupKey) {
    const latestBackup = latestJackpotRow(ledgerRows, a.p_venue_id, effectiveBackupKey);
    backupBalanceCents = Math.max(0, latestBackup ? (Number(latestBackup.balance_after_cents) || 0) : 0);
    backupLastMs = latestBackup?.created_at ? new Date(latestBackup.created_at).getTime() : NaN;
  }

  const writeMs = Math.max(
    baseMs,
    Number.isFinite(poolLastMs) ? poolLastMs + 1 : baseMs,
    Number.isFinite(backupLastMs) ? backupLastMs + 1 : baseMs
  );
  const writeNowIso = new Date(writeMs).toISOString();

  const afterPrimaryCents = entryType === 'payout'
    ? currentBalanceCents - amountCents
    : currentBalanceCents + amountCents;

  if (afterPrimaryCents < 0) {
    return pgError(
      'P0001',
      `fn_commander_jackpot_ledger_mutate: resulting balance cannot be negative for pool ${poolKey} (current ${currentBalanceCents}, change ${amountCents})`
    );
  }

  // Validate cage idempotency_key conflict BEFORE mutating any table (atomic rollback parity).
  const amountDollars = round2(amountCents / 100);
  if (entryType === 'payout' && cageIdem) {
    const cashRows = (db.tables.commander_cash_transactions = db.tables.commander_cash_transactions || []);
    const existingCash = cashRows.find((c) => c.idempotency_key === cageIdem);
    if (existingCash) {
      if (
        String(existingCash.venue_id) !== String(a.p_venue_id)
        || existingCash.type !== 'cash_out'
        || round2(existingCash.amount) !== amountDollars
      ) {
        return pgError('23505', 'fn_commander_jackpot_ledger_mutate: idempotency_key conflict');
      }
    }
  }

  const entry = {
    id: crypto.randomUUID(),
    venue_id: Number(a.p_venue_id),
    pool_key: poolKey,
    entry_type: entryType,
    amount_cents: amountCents,
    balance_after_cents: afterPrimaryCents,
    notes,
    created_by: createdBy,
    created_at: writeNowIso,
  };
  ledgerRows.push(entry);

  let poolBalanceCents = afterPrimaryCents;
  let backupAutoSeed = null;
  let cageTxId = null;
  let cageRecorded = false;
  let taxEventId = null;

  if (entryType === 'payout') {
    const shouldAutoDrain = seedCents === 0 && autoDrainBackup && effectiveBackupKey && afterPrimaryCents === 0;
    const effectiveRequestedSeedCents = shouldAutoDrain
      ? (backupBalanceCents || 0)
      : seedCents;

    if (effectiveRequestedSeedCents > 0 || shouldAutoDrain) {
      const backupTransferCents = effectiveBackupKey
        ? Math.min(effectiveRequestedSeedCents, backupBalanceCents || 0)
        : 0;
      let transferOutId = null;
      let seedInId = null;
      let houseTopupId = null;

      if (backupTransferCents > 0) {
        backupBalanceCents -= backupTransferCents;
        poolBalanceCents += backupTransferCents;
        const plus1 = new Date(writeMs + 1).toISOString();
        transferOutId = crypto.randomUUID();
        seedInId = crypto.randomUUID();
        ledgerRows.push({
          id: transferOutId,
          venue_id: Number(a.p_venue_id),
          pool_key: effectiveBackupKey,
          entry_type: 'transfer_out',
          amount_cents: backupTransferCents,
          balance_after_cents: backupBalanceCents,
          notes: `Auto-Seed Transfer Out To ${poolKey}`,
          created_by: createdBy,
          created_at: plus1,
        });
        ledgerRows.push({
          id: seedInId,
          venue_id: Number(a.p_venue_id),
          pool_key: poolKey,
          entry_type: 'seed_in',
          amount_cents: backupTransferCents,
          balance_after_cents: poolBalanceCents,
          notes: `Auto-Seeded From ${effectiveBackupKey}`,
          created_by: createdBy,
          created_at: plus1,
        });
      }

      const houseTopupCents = shouldAutoDrain ? 0 : Math.max(0, effectiveRequestedSeedCents - backupTransferCents);
      if (houseTopupCents > 0) {
        poolBalanceCents += houseTopupCents;
        const plus2 = new Date(writeMs + 2).toISOString();
        houseTopupId = crypto.randomUUID();
        ledgerRows.push({
          id: houseTopupId,
          venue_id: Number(a.p_venue_id),
          pool_key: poolKey,
          entry_type: 'seed_in',
          amount_cents: houseTopupCents,
          balance_after_cents: poolBalanceCents,
          notes: effectiveBackupKey ? `House Top-Up Seed After Backup (${effectiveBackupKey})` : 'House Seed In',
          created_by: createdBy,
          created_at: plus2,
        });
      }

      backupAutoSeed = {
        seeded: backupTransferCents > 0 || houseTopupCents > 0,
        requested_seed_cents: effectiveRequestedSeedCents,
        backup_pool_key: effectiveBackupKey,
        main_pool_key: poolKey,
        backup_transfer_cents: backupTransferCents,
        house_topup_cents: houseTopupCents,
        transfer_amount: round2(backupTransferCents / 100),
        house_topup_amount: round2(houseTopupCents / 100),
        backup_balance_cents: backupBalanceCents,
        backup_seed_balance_after_cents: backupBalanceCents,
        main_balance_cents: poolBalanceCents,
        main_balance_after_cents: poolBalanceCents,
        backup_balance_after: backupBalanceCents !== null ? round2(backupBalanceCents / 100) : null,
        backup_seed_balance_after: backupBalanceCents !== null ? round2(backupBalanceCents / 100) : null,
        main_balance_after: round2(poolBalanceCents / 100),
        transfer_out_entry_id: transferOutId,
        seed_in_entry_id: seedInId,
        house_topup_entry_id: houseTopupId,
      };
    }

    if (cageIdem) {
      const cashRows = (db.tables.commander_cash_transactions = db.tables.commander_cash_transactions || []);
      const existingCash = cashRows.find((c) => c.idempotency_key === cageIdem);
      if (existingCash) {
        cageTxId = existingCash.id;
      } else {
        const cashRow = {
          id: crypto.randomUUID(),
          venue_id: Number(a.p_venue_id),
          player_name: (String(a.p_cage_player_name || '').trim() || 'Jackpot Winner').slice(0, 120),
          type: 'cash_out',
          amount: amountDollars,
          payment_method: 'cash',
          processed_by: a.p_cage_processed_by || null,
          notes: `[PROMO PAYOUT] ${notes || poolKey}`.slice(0, 500),
          idempotency_key: cageIdem,
          created_at: nowIso,
        };
        cashRows.push(cashRow);
        cageTxId = cashRow.id;
      }
      cageRecorded = Boolean(cageTxId);
    }

    if (a.p_tax_player_id && amountCents / 100 >= taxThreshold) {
      const taxRows = (db.tables.commander_tax_events = db.tables.commander_tax_events || []);
      const taxEventDate = a.p_tax_event_date || nowIso.slice(0, 10);
      const recordTag = `[RECORD_ID:${entry.id}]`;
      const priorTin = priorPlayerTinStatus(db, a.p_venue_id, a.p_tax_player_id);
      const withholdingRequired = priorTin === 'refused';
      const withholdingRate = withholdingRequired ? 0.24 : null;
      const withholdingAmount = withholdingRequired ? round2(amountDollars * 0.24) : null;
      const fullTaxNotes = [
        taxNotes || '',
        recordTag,
        priorTin === null ? NO_TIN_NOTE : '',
      ].filter(Boolean).join(' ').trim();

      const existingTax = taxRows.find((te) => {
        if (String(te.venue_id) !== String(a.p_venue_id)) return false;
        if (String(te.player_id) !== String(a.p_tax_player_id)) return false;
        if (te.event_date !== taxEventDate) return false;
        const n = String(te.notes || '');
        if (n.includes(recordTag)) return true;
        if (taxNotes && n.includes(taxNotes)) return true;
        return false;
      });
      if (existingTax) {
        taxEventId = existingTax.id;
      } else {
        const taxRow = {
          id: crypto.randomUUID(),
          venue_id: Number(a.p_venue_id),
          player_id: a.p_tax_player_id,
          event_type: taxEventType,
          event_date: taxEventDate,
          gross_amount: amountDollars,
          buy_in: 0,
          net_amount: amountDollars,
          withholding_required: withholdingRequired,
          withholding_rate: withholdingRate,
          withholding_amount: withholdingAmount,
          tin_status: priorTin,
          w2g_generated: false,
          notes: fullTaxNotes,
          created_at: nowIso,
        };
        taxRows.push(taxRow);
        taxEventId = taxRow.id;
      }
    }
  }

  if (Array.isArray(db.writes)) {
    db.writes.push({ table: 'commander_jackpot_ledger', op: 'rpc:fn_commander_jackpot_ledger_mutate', payload: a });
  }

  return {
    data: {
      entry: clone(entry),
      backup_auto_seed: backupAutoSeed,
      cage_recorded: cageRecorded,
      cage_tx_id: cageTxId,
      tax_event_id: taxEventId,
      pool_balance_cents: poolBalanceCents,
      balance_after_cents: poolBalanceCents,
      backup_balance_cents: backupBalanceCents,
      replayed: false,
    },
    error: null,
  };
}

/**
 * Stand-in for public.fn_commander_promo_payout_atomic matching
 * Club Arena migration 20261213014636_commander_promo_comp_atomic_rpcs.sql.
 */
export function promoPayoutAtomic(db, a = {}) {
  if (a.p_venue_id === null || a.p_venue_id === undefined || !a.p_record_id) {
    return pgError('22023', 'fn_commander_promo_payout_atomic: p_venue_id and p_record_id are required');
  }
  const sourceKind = String(a.p_source_kind || '').trim().toLowerCase();
  if (!['high_hand', 'award'].includes(sourceKind)) {
    return pgError('22023', `fn_commander_promo_payout_atomic: invalid p_source_kind ${a.p_source_kind ?? '<null>'}`);
  }
  const action = String(a.p_action || '').trim().toLowerCase();
  if (!['pay', 'void'].includes(action)) {
    return pgError('22023', `fn_commander_promo_payout_atomic: invalid p_action ${a.p_action ?? '<null>'}`);
  }
  if (a.p_prize_amount !== null && a.p_prize_amount !== undefined && Number(a.p_prize_amount) < 0) {
    return pgError('22023', 'fn_commander_promo_payout_atomic: p_prize_amount must be >= 0');
  }
  const taxThreshold = a.p_tax_threshold === null || a.p_tax_threshold === undefined ? 600 : Number(a.p_tax_threshold);
  if (!Number.isFinite(taxThreshold) || taxThreshold < 0) {
    return pgError('22023', 'fn_commander_promo_payout_atomic: p_tax_threshold must be >= 0');
  }
  if (a.p_metadata !== null && a.p_metadata !== undefined && (typeof a.p_metadata !== 'object' || Array.isArray(a.p_metadata))) {
    return pgError('22023', 'fn_commander_promo_payout_atomic: p_metadata must be a JSON object');
  }

  const baseDate = a.p_now ? new Date(a.p_now) : new Date();
  const nowIso = (Number.isNaN(baseDate.getTime()) ? new Date() : baseDate).toISOString();
  const cageIdem = String(a.p_cage_idempotency_key || '').trim() || null;
  const recordIdStr = String(a.p_record_id);
  const recordTag = `[RECORD_ID:${recordIdStr}]`;
  const sourceTag = sourceKind === 'high_hand'
    ? `[Source: high-hand:${recordIdStr}]`
    : `[Source: award:${recordIdStr}]`;

  let amount = 0;
  let resolvedPlayerId = null;
  let playerName = 'Winner';
  let tableNumber = null;
  let cageLabel = 'Promotion Payout';
  let record = null;
  let linkedAwardId = null;
  let linkedAward = null;
  let linkedHighHandId = null;
  let linkedHighHandVoided = false;

  if (sourceKind === 'high_hand') {
    const rows = (db.tables.commander_high_hands = db.tables.commander_high_hands || []);
    const row = rows.find((h) => String(h.id) === recordIdStr && String(h.venue_id) === String(a.p_venue_id));
    if (!row) {
      return pgError('P0002', `fn_commander_promo_payout_atomic: high hand ${recordIdStr} not found for venue ${a.p_venue_id}`);
    }

    if (action === 'pay') {
      if (row.status === 'paid' || String(row.notes || '').includes('[PAID')) {
        return pgError('P0001', `fn_commander_promo_payout_atomic: high hand ${recordIdStr} is already paid`);
      }
      if (row.status === 'rejected') {
        return pgError('P0001', `fn_commander_promo_payout_atomic: rejected high hand ${recordIdStr} cannot be paid`);
      }
      amount = round2(a.p_prize_amount ?? row.prize_amount ?? 0);
      if (amount > 0 && cageIdem) {
        const cashRows = (db.tables.commander_cash_transactions = db.tables.commander_cash_transactions || []);
        const existingCash = cashRows.find((c) => c.idempotency_key === cageIdem);
        if (existingCash && (
          String(existingCash.venue_id) !== String(a.p_venue_id)
          || existingCash.type !== 'cash_out'
          || round2(existingCash.amount) !== amount
        )) {
          return pgError('23505', 'fn_commander_promo_payout_atomic: idempotency_key conflict');
        }
      }
      playerName = String(a.p_player_name || '').trim() || String(row.player_name || '').trim() || 'High Hand Winner';
      tableNumber = a.p_table_number ?? row.table_number ?? null;
      cageLabel = `High Hand${tableNumber && Number(tableNumber) > 0 ? ` Table ${tableNumber}` : ''}`;

      row.status = 'paid';
      row.verified = true;
      row.verified_by = row.verified_by ?? (a.p_staff_id || null);
      row.verified_at = row.verified_at ?? nowIso;
      row.prize_amount = amount;
      row.promotion_id = a.p_promotion_id ?? row.promotion_id ?? null;
      row.player_name = String(a.p_player_name || '').trim() || row.player_name;
      row.player_id = a.p_player_id ?? row.player_id ?? null;
      row.table_number = tableNumber;
      if (a.p_notes !== null && a.p_notes !== undefined) row.notes = a.p_notes;
      row.updated_at = nowIso;
      resolvedPlayerId = row.player_id || null;
      record = clone(row);

      if (a.p_linked_promotion_id) {
        const awardRows = (db.tables.commander_promotion_awards = db.tables.commander_promotion_awards || []);
        const awardNoteKey = `High Hand ID ${recordIdStr}`;
        let existingLinked = awardRows.find((aw) => (
          String(aw.venue_id) === String(a.p_venue_id)
          && String(aw.promotion_id) === String(a.p_linked_promotion_id)
          && (aw.notes === awardNoteKey || String(aw.metadata?.high_hand_id || '') === recordIdStr)
        ));
        if (!existingLinked) {
          const cleanDesc = String(row.notes || '').replace(/\s*\[PAID[^\]]*\]/gi, '').replace(/\s*\[PROOF_PHOTO:[^\]]+\]/gi, '').trim();
          const proofUrl = a.p_metadata?.proof_photo_url || null;
          existingLinked = {
            id: crypto.randomUUID(),
            promotion_id: a.p_linked_promotion_id,
            venue_id: Number(a.p_venue_id),
            player_id: resolvedPlayerId,
            player_name: playerName || 'Walk-In Player',
            award_type: 'high_hand',
            prize_value: amount,
            prize_description: cleanDesc || 'High Hand Winner',
            game_details: proofUrl ? { proof_photo_url: proofUrl } : null,
            metadata: {
              ...(a.p_metadata && typeof a.p_metadata === 'object' ? clone(a.p_metadata) : {}),
              high_hand_id: recordIdStr,
            },
            status: 'paid',
            approved_by: a.p_staff_id || null,
            approved_at: nowIso,
            paid_at: nowIso,
            notes: awardNoteKey,
            created_at: nowIso,
          };
          awardRows.push(existingLinked);
        }
        linkedAwardId = existingLinked.id;
        linkedAward = clone(existingLinked);
      }
    } else {
      if (row.status === 'rejected') {
        return pgError('P0001', `fn_commander_promo_payout_atomic: high hand ${recordIdStr} is already rejected`);
      }
      row.status = 'rejected';
      row.verified = false;
      row.verified_at = null;
      row.verified_by = null;
      if (a.p_notes !== null && a.p_notes !== undefined) row.notes = a.p_notes;
      row.updated_at = nowIso;
      record = clone(row);
    }
  } else {
    const rows = (db.tables.commander_promotion_awards = db.tables.commander_promotion_awards || []);
    const row = rows.find((aw) => String(aw.id) === recordIdStr && String(aw.venue_id) === String(a.p_venue_id));
    if (!row) {
      return pgError('P0002', `fn_commander_promo_payout_atomic: promotion award ${recordIdStr} not found for venue ${a.p_venue_id}`);
    }

    const metaPatch = {
      ...(a.p_metadata && typeof a.p_metadata === 'object' ? clone(a.p_metadata) : {}),
      updated_by: a.p_staff_id || null,
      updated_at: nowIso,
      ...(String(a.p_staff_name || '').trim() ? { updated_by_name: String(a.p_staff_name).trim() } : {}),
    };

    if (action === 'pay') {
      if (row.status === 'paid') {
        return pgError('P0001', `fn_commander_promo_payout_atomic: promotion award ${recordIdStr} is already paid`);
      }
      if (row.status === 'void') {
        return pgError('P0001', `fn_commander_promo_payout_atomic: void promotion award ${recordIdStr} cannot be paid`);
      }
      const nextPrizeValue = a.p_prize_amount !== null && a.p_prize_amount !== undefined
        ? round2(a.p_prize_amount)
        : round2(row.prize_value ?? 0);
      amount = round2(nextPrizeValue);
      if (amount > 0 && cageIdem) {
        const cashRows = (db.tables.commander_cash_transactions = db.tables.commander_cash_transactions || []);
        const existingCash = cashRows.find((c) => c.idempotency_key === cageIdem);
        if (existingCash && (
          String(existingCash.venue_id) !== String(a.p_venue_id)
          || existingCash.type !== 'cash_out'
          || round2(existingCash.amount) !== amount
        )) {
          return pgError('23505', 'fn_commander_promo_payout_atomic: idempotency_key conflict');
        }
      }
      playerName = String(a.p_player_name || '').trim() || String(row.player_name || '').trim() || 'Promotion Winner';
      tableNumber = a.p_table_number ?? null;
      cageLabel = String(row.prize_description || '').trim() || 'Promotion Payout';

      row.status = 'paid';
      row.prize_value = nextPrizeValue;
      row.approved_by = row.approved_by ?? (a.p_staff_id || null);
      row.approved_at = row.approved_at ?? nowIso;
      row.paid_at = nowIso;
      row.player_name = String(a.p_player_name || '').trim() || row.player_name;
      row.player_id = a.p_player_id ?? row.player_id ?? null;
      if (a.p_notes !== null && a.p_notes !== undefined) row.notes = a.p_notes;
      row.metadata = { ...(row.metadata && typeof row.metadata === 'object' ? row.metadata : {}), ...metaPatch };
      resolvedPlayerId = row.player_id || null;
      record = clone(row);
    } else {
      if (row.status === 'void') {
        return pgError('P0001', `fn_commander_promo_payout_atomic: promotion award ${recordIdStr} is already void`);
      }
      if (row.award_type === 'high_hand') {
        const metaHh = row.metadata?.high_hand_id ? String(row.metadata.high_hand_id).trim() : '';
        const notesMatch = String(row.notes || '').match(/High Hand ID\s+([A-Za-z0-9-]+)/i);
        linkedHighHandId = metaHh || (notesMatch ? notesMatch[1].trim() : null);
      }
      row.status = 'void';
      if (a.p_notes !== null && a.p_notes !== undefined) row.notes = a.p_notes;
      row.metadata = { ...(row.metadata && typeof row.metadata === 'object' ? row.metadata : {}), ...metaPatch };
      record = clone(row);

      if (linkedHighHandId) {
        const hhRows = (db.tables.commander_high_hands = db.tables.commander_high_hands || []);
        const hhRow = hhRows.find((h) => String(h.id) === String(linkedHighHandId) && String(h.venue_id) === String(a.p_venue_id));
        if (hhRow) {
          hhRow.status = 'rejected';
          hhRow.verified = false;
          hhRow.verified_at = null;
          hhRow.verified_by = null;
          hhRow.updated_at = nowIso;
          linkedHighHandVoided = true;
        }
      }
    }
  }

  let cageTxId = null;
  let taxEventId = null;
  let taxVoidedCount = 0;
  let printJobId = null;

  if (action === 'pay') {
    if (amount > 0 && cageIdem) {
      const cashRows = (db.tables.commander_cash_transactions = db.tables.commander_cash_transactions || []);
      const existingCash = cashRows.find((c) => c.idempotency_key === cageIdem);
      if (existingCash) {
        cageTxId = existingCash.id;
      } else {
        const cashRow = {
          id: crypto.randomUUID(),
          venue_id: Number(a.p_venue_id),
          player_name: playerName.slice(0, 120),
          table_number: tableNumber && Number(tableNumber) > 0 ? Number(tableNumber) : null,
          type: 'cash_out',
          amount,
          payment_method: 'cash',
          processed_by: a.p_staff_id || null,
          notes: `[PROMO PAYOUT] ${cageLabel}`.slice(0, 500),
          idempotency_key: cageIdem,
          created_at: nowIso,
        };
        cashRows.push(cashRow);
        cageTxId = cashRow.id;
      }
    }

    if (resolvedPlayerId && amount >= taxThreshold) {
      const taxRows = (db.tables.commander_tax_events = db.tables.commander_tax_events || []);
      const taxType = String(a.p_tax_event_type || '').trim()
        || (sourceKind === 'high_hand' ? 'high_hand' : 'promotion');
      const taxEventDate = a.p_tax_event_date || nowIso.slice(0, 10);
      const existingTax = taxRows.find((te) => {
        if (String(te.venue_id) !== String(a.p_venue_id)) return false;
        const n = String(te.notes || '');
        return n.includes(recordTag) || n.includes(sourceTag);
      });
      if (existingTax) {
        taxEventId = existingTax.id;
      } else {
        const priorTin = priorPlayerTinStatus(db, a.p_venue_id, resolvedPlayerId);
        const withholdingRequired = priorTin === 'refused';
        const withholdingRate = withholdingRequired ? 0.24 : null;
        const withholdingAmount = withholdingRequired ? round2(amount * 0.24) : null;
        const noteParts = [
          playerName ? `[Player: ${playerName}]` : '',
          sourceTag,
          recordTag,
          String(a.p_notes || '').trim(),
          priorTin === null ? NO_TIN_NOTE : '',
        ].filter(Boolean);
        const taxRow = {
          id: crypto.randomUUID(),
          venue_id: Number(a.p_venue_id),
          player_id: resolvedPlayerId,
          event_type: taxType,
          event_date: taxEventDate,
          gross_amount: amount,
          buy_in: 0,
          net_amount: amount,
          withholding_required: withholdingRequired,
          withholding_rate: withholdingRate,
          withholding_amount: withholdingAmount,
          tin_status: priorTin,
          w2g_generated: false,
          notes: noteParts.join(' '),
          created_at: nowIso,
        };
        taxRows.push(taxRow);
        taxEventId = taxRow.id;
      }
    }

    if (a.p_print_payload && typeof a.p_print_payload === 'object') {
      const printRows = (db.tables.commander_print_jobs = db.tables.commander_print_jobs || []);
      const payload = clone(a.p_print_payload);
      const receipts = Array.isArray(payload.receipts) ? payload.receipts : [];
      const printRow = {
        id: crypto.randomUUID(),
        venue_id: Number(a.p_venue_id),
        job_type: 'payout',
        status: 'queued',
        title: String(payload.title || '').trim()
          || `${sourceKind === 'high_hand' ? 'High Hand Payout: ' : 'Promotion Payout: '}${playerName}`,
        payload,
        receipt_count: Math.max(1, receipts.length),
        source: String(payload.source || '').trim() || 'promotions_payout',
        table_number: tableNumber && Number(tableNumber) > 0 ? Number(tableNumber) : null,
        created_by: a.p_staff_id || null,
        created_at: nowIso,
      };
      printRows.push(printRow);
      printJobId = printRow.id;
    }
  } else {
    const effectiveCageIdem = cageIdem
      || (sourceKind === 'high_hand' ? `promo-payout:high-hand:${recordIdStr}` : `promo-payout:award:${recordIdStr}`);
    const cageKeysToVoid = new Set([effectiveCageIdem]);
    if (linkedHighHandId) {
      cageKeysToVoid.add(`promo-payout:high-hand:${linkedHighHandId}`);
    }
    const cashRows = (db.tables.commander_cash_transactions = db.tables.commander_cash_transactions || []);
    for (const ct of cashRows) {
      if (String(ct.venue_id) === String(a.p_venue_id) && cageKeysToVoid.has(ct.idempotency_key) && !ct.voided_at) {
        ct.voided_at = nowIso;
        ct.voided_by = a.p_staff_id || null;
        ct.void_reason = String(a.p_notes || '').trim()
          || (sourceKind === 'high_hand' ? 'High Hand Voided' : 'Promotion Award Voided');
        cageTxId = ct.id;
      }
    }

    const matchTags = [recordTag, sourceTag];
    if (linkedHighHandId) {
      matchTags.push(`[RECORD_ID:${linkedHighHandId}]`, `[Source: high-hand:${linkedHighHandId}]`);
    }
    const taxRows = (db.tables.commander_tax_events = db.tables.commander_tax_events || []);
    const remaining = [];
    for (const te of taxRows) {
      const n = String(te.notes || '');
      const matches = String(te.venue_id) === String(a.p_venue_id)
        && matchTags.some((tag) => n.includes(tag));
      if (matches && !te.w2g_generated) {
        taxVoidedCount += 1;
        continue;
      }
      if (matches && te.w2g_generated && !n.includes('[VOIDED]')) {
        te.notes = `${n.trim()} [VOIDED]`.trim();
        taxVoidedCount += 1;
      }
      remaining.push(te);
    }
    db.tables.commander_tax_events = remaining;
  }

  if (Array.isArray(db.writes)) {
    db.writes.push({
      table: sourceKind === 'high_hand' ? 'commander_high_hands' : 'commander_promotion_awards',
      op: 'rpc:fn_commander_promo_payout_atomic',
      payload: a,
    });
  }

  return {
    data: {
      record,
      cage_tx_id: cageTxId,
      tax_event_id: taxEventId,
      tax_voided_count: taxVoidedCount,
      print_job_id: printJobId,
      linked_award_id: linkedAwardId,
      linked_award: linkedAward,
      linked_high_hand_id: linkedHighHandId,
      linked_high_hand_voided: linkedHighHandVoided,
    },
    error: null,
  };
}

/**
 * Stand-in for public.fn_commander_display_heartbeat_telemetry.
 * Atomically merges config.telemetry via jsonb_set semantics without
 * clobbering sibling staff config keys and without bumping updated_at.
 */
export function displayHeartbeatTelemetry(db, a = {}) {
  if (a.p_venue_id === null || a.p_venue_id === undefined) {
    return pgError('22023', 'fn_commander_display_heartbeat_telemetry: p_venue_id is required');
  }
  const deviceId = String(a.p_device_id || '').trim();
  if (!deviceId) {
    return pgError('22023', 'fn_commander_display_heartbeat_telemetry: p_device_id is required');
  }
  if (a.p_telemetry !== null && a.p_telemetry !== undefined && (typeof a.p_telemetry !== 'object' || Array.isArray(a.p_telemetry))) {
    return pgError('22023', 'fn_commander_display_heartbeat_telemetry: p_telemetry must be a JSON object');
  }
  const baseDate = a.p_now ? new Date(a.p_now) : new Date();
  const nowIso = (Number.isNaN(baseDate.getTime()) ? new Date() : baseDate).toISOString();

  const rows = (db.tables.commander_table_displays = db.tables.commander_table_displays || []);
  const row = rows.find((d) => String(d.venue_id) === String(a.p_venue_id) && String(d.device_id) === deviceId);
  if (!row) {
    return { data: { found: false }, error: null };
  }

  const baseCfg = row.config && typeof row.config === 'object' && !Array.isArray(row.config)
    ? clone(row.config)
    : {};
  const telemetryObj = a.p_telemetry && typeof a.p_telemetry === 'object' && Object.keys(a.p_telemetry).length > 0
    ? clone(a.p_telemetry)
    : null;
  if (telemetryObj) {
    const candidate = { ...baseCfg, telemetry: telemetryObj };
    row.config = candidate; // The installed RPC uses jsonb_set even after a photo capture.
  }
  row.is_online = true;
  row.last_heartbeat = nowIso;
  if (a.p_reported_screen !== null && a.p_reported_screen !== undefined && String(a.p_reported_screen).trim() !== '') {
    row.reported_screen = String(a.p_reported_screen).trim();
    row.reported_tournament_id = a.p_reported_tournament_id || null;
    row.reported_at = nowIso;
  }
  // Intentionally do NOT modify row.updated_at (mirrors trg_commander_table_displays_touch).

  const cfgNow = row.config && typeof row.config === 'object' && !Array.isArray(row.config) ? row.config : {};
  const reloadRequestedAt = typeof cfgNow.reload_requested_at === 'string' && cfgNow.reload_requested_at.trim()
    ? cfgNow.reload_requested_at.trim()
    : (Number.isFinite(Number(cfgNow.force_reload_nonce)) && Number(cfgNow.force_reload_nonce) > 0
      ? new Date(Number(cfgNow.force_reload_nonce)).toISOString()
      : null);

  if (Array.isArray(db.writes)) {
    db.writes.push({
      table: 'commander_table_displays',
      op: 'rpc:fn_commander_display_heartbeat_telemetry',
      payload: a,
    });
  }

  return {
    data: {
      found: true,
      id: row.id,
      device_id: row.device_id,
      venue_id: row.venue_id,
      display_mode: row.display_mode ?? null,
      is_online: true,
      last_heartbeat: row.last_heartbeat,
      updated_at: row.updated_at ?? null,
      reported_screen: row.reported_screen ?? null,
      reported_tournament_id: row.reported_tournament_id ?? null,
      reported_at: row.reported_at ?? null,
      reload_requested_at: reloadRequestedAt,
      config: clone(cfgNow),
    },
    error: null,
  };
}

export function installCompLiabilityAging(db) {
  db.rpcHandlers.fn_commander_comp_liability_aging = (a) => compLiabilityAging(db, a);
  return db;
}

export function installJackpotLedgerMutate(db) {
  db.rpcHandlers.fn_commander_jackpot_ledger_mutate = (a) => jackpotLedgerMutate(db, a);
  return db;
}

export function installPromoPayoutAtomic(db) {
  db.rpcHandlers.fn_commander_promo_payout_atomic = (a) => promoPayoutAtomic(db, a);
  return db;
}

export function installDisplayHeartbeatTelemetry(db) {
  db.rpcHandlers.fn_commander_display_heartbeat_telemetry = (a) => displayHeartbeatTelemetry(db, a);
  return db;
}

export function installPhase4AtomicRpcs(db) {
  db.rpcHandlers.commander_update_tv_observations = ({ p_venue_id, p_device_id, p_expected, p_next }) => {
    const row = db.tables.commander_table_displays?.find(d =>
      String(d.venue_id) === String(p_venue_id) && d.device_id === p_device_id);
    if (!row || JSON.stringify(row.config ?? null) !== JSON.stringify(p_expected)) return { data: false, error: null };
    row.config = { ...row.config, ...p_next };
    return { data: true, error: null };
  };
  installCompLiabilityAging(db);
  installJackpotLedgerMutate(db);
  installPromoPayoutAtomic(db);
  installDisplayHeartbeatTelemetry(db);
  return db;
}
