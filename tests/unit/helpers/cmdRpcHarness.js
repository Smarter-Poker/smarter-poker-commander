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

  return {
    data: {
      ...summary,
      expiring_soon_members: summary.expiring_soon_members.slice(0, limit),
      eligible_members: summary.eligible_members.slice(0, limit),
      truncated: false,
      truncated_members: false,
      truncated_logs: false,
      member_limit: limit,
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
  if (!['drop', 'payout', 'seed_in', 'adjustment'].includes(entryType)) {
    return pgError('22023', `fn_commander_jackpot_ledger_mutate: invalid p_entry_type ${a.p_entry_type ?? '<null>'}`);
  }
  if (a.p_amount_cents === null || a.p_amount_cents === undefined || !Number.isFinite(Number(a.p_amount_cents))) {
    return pgError('22023', 'fn_commander_jackpot_ledger_mutate: p_amount_cents is required');
  }
  const amountCents = Math.trunc(Number(a.p_amount_cents));
  if (['drop', 'payout', 'seed_in'].includes(entryType) && amountCents <= 0) {
    return pgError('22023', `fn_commander_jackpot_ledger_mutate: p_amount_cents must be positive for ${entryType}`);
  }
  if (entryType === 'adjustment' && amountCents === 0) {
    return pgError('22023', 'fn_commander_jackpot_ledger_mutate: p_amount_cents must be non-zero for adjustment');
  }
  const seedCents = a.p_seed_amount_cents === null || a.p_seed_amount_cents === undefined ? 0 : Math.trunc(Number(a.p_seed_amount_cents));
  if (!Number.isFinite(seedCents) || seedCents < 0) {
    return pgError('22023', 'fn_commander_jackpot_ledger_mutate: p_seed_amount_cents must be >= 0');
  }
  const taxThreshold = a.p_tax_threshold === null || a.p_tax_threshold === undefined ? 600 : Number(a.p_tax_threshold);
  if (!Number.isFinite(taxThreshold) || taxThreshold < 0) {
    return pgError('22023', 'fn_commander_jackpot_ledger_mutate: p_tax_threshold must be >= 0');
  }
  const notes = String(a.p_notes || '').trim() || null;
  const createdBy = String(a.p_created_by || '').trim() || null;
  const backupPoolKey = String(a.p_backup_pool_key || '').trim() || null;
  const cageIdem = String(a.p_cage_idempotency_key || '').trim() || null;
  const taxNotes = String(a.p_tax_notes || '').trim() || null;
  const baseDate = a.p_now ? new Date(a.p_now) : new Date();
  const baseMs = Number.isNaN(baseDate.getTime()) ? Date.now() : baseDate.getTime();
  const nowIso = new Date(baseMs).toISOString();

  if (entryType === 'payout' && seedCents > 0 && backupPoolKey && backupPoolKey === poolKey) {
    return pgError('22023', 'fn_commander_jackpot_ledger_mutate: p_backup_pool_key must differ from p_pool_key');
  }

  const ledgerRows = (db.tables.commander_jackpot_ledger = db.tables.commander_jackpot_ledger || []);
  const latestPool = latestJackpotRow(ledgerRows, a.p_venue_id, poolKey);
  const currentBalanceCents = latestPool ? (Number(latestPool.balance_after_cents) || 0) : 0;
  const poolLastMs = latestPool?.created_at ? new Date(latestPool.created_at).getTime() : NaN;

  let backupBalanceCents = null;
  let backupLastMs = NaN;
  if (backupPoolKey) {
    const latestBackup = latestJackpotRow(ledgerRows, a.p_venue_id, backupPoolKey);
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
    if (seedCents > 0) {
      const backupTransferCents = backupPoolKey ? Math.min(seedCents, backupBalanceCents || 0) : 0;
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
          pool_key: backupPoolKey,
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
          notes: `Auto-Seeded From ${backupPoolKey}`,
          created_by: createdBy,
          created_at: plus1,
        });
      }

      const houseTopupCents = seedCents - backupTransferCents;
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
          notes: backupPoolKey ? `House Top-Up Seed After Backup (${backupPoolKey})` : 'House Seed In',
          created_by: createdBy,
          created_at: plus2,
        });
      }

      backupAutoSeed = {
        seeded: backupTransferCents > 0 || houseTopupCents > 0,
        requested_seed_cents: seedCents,
        backup_pool_key: backupPoolKey,
        main_pool_key: poolKey,
        backup_transfer_cents: backupTransferCents,
        house_topup_cents: houseTopupCents,
        transfer_amount: round2(backupTransferCents / 100),
        house_topup_amount: round2(houseTopupCents / 100),
        backup_balance_cents: backupBalanceCents,
        main_balance_cents: poolBalanceCents,
        backup_balance_after: backupBalanceCents !== null ? round2(backupBalanceCents / 100) : null,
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
      const existingTax = taxRows.find((te) => {
        if (String(te.venue_id) !== String(a.p_venue_id)) return false;
        if (String(te.player_id) !== String(a.p_tax_player_id)) return false;
        if (te.event_type !== 'jackpot' || te.event_date !== taxEventDate) return false;
        if (taxNotes) return te.notes === taxNotes;
        return Number(te.gross_amount) === amountDollars && te.notes == null && te.created_at === nowIso;
      });
      if (existingTax) {
        taxEventId = existingTax.id;
      } else {
        const taxRow = {
          id: crypto.randomUUID(),
          venue_id: Number(a.p_venue_id),
          player_id: a.p_tax_player_id,
          event_type: 'jackpot',
          event_date: taxEventDate,
          gross_amount: amountDollars,
          buy_in: 0,
          net_amount: amountDollars,
          withholding_required: false,
          withholding_amount: 0,
          w2g_generated: false,
          notes: taxNotes,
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
      backup_balance_cents: backupBalanceCents,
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
        ? Math.round(Number(a.p_prize_amount))
        : row.prize_value;
      amount = round2(nextPrizeValue ?? 0);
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
      row.status = 'void';
      if (a.p_notes !== null && a.p_notes !== undefined) row.notes = a.p_notes;
      row.metadata = { ...(row.metadata && typeof row.metadata === 'object' ? row.metadata : {}), ...metaPatch };
      record = clone(row);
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
        const noteParts = [
          playerName ? `[Player: ${playerName}]` : '',
          sourceTag,
          recordTag,
          String(a.p_notes || '').trim(),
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
          withholding_required: false,
          withholding_amount: 0,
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
    const cashRows = (db.tables.commander_cash_transactions = db.tables.commander_cash_transactions || []);
    for (const ct of cashRows) {
      if (String(ct.venue_id) === String(a.p_venue_id) && ct.idempotency_key === effectiveCageIdem && !ct.voided_at) {
        ct.voided_at = nowIso;
        ct.voided_by = a.p_staff_id || null;
        ct.void_reason = String(a.p_notes || '').trim()
          || (sourceKind === 'high_hand' ? 'High Hand Voided' : 'Promotion Award Voided');
        cageTxId = ct.id;
      }
    }

    const taxRows = (db.tables.commander_tax_events = db.tables.commander_tax_events || []);
    const remaining = [];
    for (const te of taxRows) {
      const matches = String(te.venue_id) === String(a.p_venue_id)
        && (String(te.notes || '').includes(recordTag) || String(te.notes || '').includes(sourceTag));
      if (matches && !te.w2g_generated) {
        taxVoidedCount += 1;
        continue;
      }
      if (matches && te.w2g_generated && !String(te.notes || '').includes('[VOIDED]')) {
        te.notes = `${String(te.notes || '').trim()} [VOIDED]`.trim();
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

export function installPhase4AtomicRpcs(db) {
  installCompLiabilityAging(db);
  installJackpotLedgerMutate(db);
  installPromoPayoutAtomic(db);
  return db;
}
