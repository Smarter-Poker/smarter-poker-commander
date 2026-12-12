/**
 * Promotional Drop & Jackpot Pool Ledger API
 * GET  /api/commander/promotions/jackpot-ledger?venue_id=...
 * POST /api/commander/promotions/jackpot-ledger
 *
 * Persists audited jackpot/promo pool balances + immutable transaction history
 * inside commander_venue_settings.desk_customization.tc_config.jackpot_pools
 * and records every ledger mutation to commander_activity_log.
 */
import crypto from 'node:crypto';
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff, guardManager } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import {
  readDedicatedRows,
  insertDedicatedRow,
  toCents,
  fromCents,
  toVenueIdInt,
} from '../../../src/lib/commander/dedicatedLedgerAdapter';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { DESK_VERSION_COLUMNS, DESK_CONFLICT_BODY, patchDeskKeyIfUnchanged } from '../../../src/lib/commander/deskCustomizationWrite';

const VALID_POOLS = ['primary_bbj', 'backup_bbj', 'high_hand_pool', 'splash_pot_pool'];
const VALID_ENTRY_TYPES = ['drop', 'seed', 'payout', 'transfer'];
const MAX_LEDGER_ENTRIES = 200;
const MAX_AMOUNT = 5000000;

const POOL_LABELS = {
  primary_bbj: 'Primary Bad Beat',
  backup_bbj: 'Backup Seed Pool',
  high_hand_pool: 'High Hand Fund',
  splash_pot_pool: 'Splash Pot Fund',
};

const ENTRY_TYPE_LABELS = {
  drop: 'Drop',
  seed: 'Seed',
  payout: 'Payout',
  transfer: 'Transfer',
};

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('promotions/jackpot-ledger');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function roundMoney(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function normalizeJackpotState(raw) {
  const container = raw && typeof raw === 'object' ? raw : {};
  const source = container.pools && typeof container.pools === 'object' ? container.pools : container;
  const pools = {};
  for (const key of VALID_POOLS) {
    const val = roundMoney(Number(source[key]));
    pools[key] = Number.isFinite(val) && val >= 0 ? val : 0;
  }
  const entries = Array.isArray(container.entries)
    ? container.entries.slice(0, MAX_LEDGER_ENTRIES)
    : [];
  return { pools, entries };
}

function computeTotalPromoFunds(pools) {
  return roundMoney(
    VALID_POOLS.reduce((sum, key) => sum + (Number(pools?.[key]) || 0), 0)
  );
}

function mergeDedicatedJackpotLedger(dedicatedRows, jsonbPools, jsonbEntries) {
  const byId = new Map();
  for (const item of jsonbEntries) {
    if (item?.id) byId.set(String(item.id), item);
  }

  const pools = { ...jsonbPools };
  const seenPools = new Set();
  const seenIds = new Set();
  const entries = [];

  for (const row of dedicatedRows) {
    if (!VALID_POOLS.includes(row.pool_key)) continue;
    if (!seenPools.has(row.pool_key)) {
      const bal = roundMoney(fromCents(row.balance_after_cents));
      pools[row.pool_key] = bal >= 0 ? bal : 0;
      seenPools.add(row.pool_key);
    }

    if (row.entry_type === 'transfer_in') continue;

    const idStr = String(row.id);
    const mirror = byId.get(idStr) || null;
    seenIds.add(idStr);
    entries.push({
      id: idStr,
      at: row.created_at || mirror?.at || null,
      pool: row.pool_key,
      entry_type: row.entry_type,
      amount: roundMoney(fromCents(row.amount_cents)),
      balance_after: roundMoney(fromCents(row.balance_after_cents)),
      actor: row.created_by || mirror?.actor || 'Manager',
      note: row.notes || mirror?.note || '',
      target_pool: mirror?.target_pool || null,
    });
  }

  for (const item of jsonbEntries) {
    if (item?.id && seenIds.has(String(item.id))) continue;
    entries.push(item);
  }

  return {
    pools,
    entries: entries.slice(0, MAX_LEDGER_ENTRIES),
  };
}

// Auth: GET -> guardStaff, POST -> guardManager
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method === 'POST') {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    const staff =
      req.method === 'GET' ? await guardStaff(req, res) : await guardManager(req, res);
    if (!staff) return;

    const venue_id =
      (req.method === 'GET' ? req.query?.venue_id : req.body?.venue_id) || staff.venue_id;
    if (!venue_id) {
      return res.status(400).json({ success: false, error: 'Venue ID Required' });
    }

    if (denyCrossVenue(res, staff, { venue_id }, 'Jackpot Pool Ledger')) return;

    const supabase = getSupabase();

    const { data: settingsRow, error: fetchErr } = await supabase
      .from('commander_venue_settings')
      .select(DESK_VERSION_COLUMNS)
      .eq('venue_id', venue_id)
      .maybeSingle();

    if (fetchErr) {
      console.warn('Jackpot ledger fetch error:', fetchErr);
      return res.status(500).json({ success: false, error: 'Failed To Load Jackpot Pool Ledger' });
    }

    const currentDesk =
      settingsRow?.desk_customization && typeof settingsRow.desk_customization === 'object'
        ? { ...settingsRow.desk_customization }
        : {};
    const currentTcConfig =
      currentDesk.tc_config && typeof currentDesk.tc_config === 'object'
        ? { ...currentDesk.tc_config }
        : {};

    const { pools: jsonbPools, entries: jsonbEntries } = normalizeJackpotState(
      currentTcConfig.jackpot_pools
    );

    // The table also holds the progressive jackpot cards' rows
    // (pool_key progressive:<id>, progressiveJackpotLedger.js). They are not
    // reserve pools: read only this panel's four keys.
    const dedicatedRead = await readDedicatedRows(supabase, 'jackpot_ledger', venue_id, {
      limit: MAX_LEDGER_ENTRIES,
      in: { pool_key: VALID_POOLS },
    });
    const { pools: currentPools, entries: currentEntries } =
      dedicatedRead.available && dedicatedRead.rows.length > 0
        ? mergeDedicatedJackpotLedger(dedicatedRead.rows, jsonbPools, jsonbEntries)
        : { pools: jsonbPools, entries: jsonbEntries };

    if (req.method === 'GET') {
      return res.status(200).json({
        success: true,
        data: {
          pools: currentPools,
          total_promo_funds: computeTotalPromoFunds(currentPools),
          entries: currentEntries,
        },
      });
    }

    // POST - Record drop, seed, payout, or atomic pool transfer
    const {
      pool,
      entry_type,
      amount,
      note,
      target_pool,
    } = req.body || {};

    if (!VALID_POOLS.includes(pool)) {
      return res.status(400).json({ success: false, error: 'Invalid Jackpot Pool' });
    }

    if (!VALID_ENTRY_TYPES.includes(entry_type)) {
      return res.status(400).json({ success: false, error: 'Invalid Ledger Entry Type' });
    }

    const rawAmount = Number(amount);
    if (!Number.isFinite(rawAmount) || rawAmount <= 0 || rawAmount > MAX_AMOUNT) {
      return res.status(400).json({
        success: false,
        error: 'Amount Must Be Greater Than $0 And At Most $5,000,000',
      });
    }
    const parsedAmount = roundMoney(rawAmount);
    if (parsedAmount <= 0) {
      return res.status(400).json({
        success: false,
        error: 'Amount Must Be Greater Than $0 And At Most $5,000,000',
      });
    }

    let resolvedTargetPool = null;
    if (entry_type === 'transfer') {
      if (!VALID_POOLS.includes(target_pool)) {
        return res.status(400).json({
          success: false,
          error: 'Valid Target Pool Is Required For Transfer',
        });
      }
      if (target_pool === pool) {
        return res.status(400).json({
          success: false,
          error: 'Target Pool Must Differ From Source Pool',
        });
      }
      resolvedTargetPool = target_pool;
    }

    const sourceBalance = roundMoney(Number(currentPools[pool]) || 0);
    if ((entry_type === 'payout' || entry_type === 'transfer') && parsedAmount > sourceBalance) {
      return res.status(400).json({
        success: false,
        error: 'Insufficient Pool Balance',
      });
    }

    const nextPools = { ...currentPools };
    if (entry_type === 'drop' || entry_type === 'seed') {
      nextPools[pool] = roundMoney(sourceBalance + parsedAmount);
    } else if (entry_type === 'payout') {
      nextPools[pool] = roundMoney(sourceBalance - parsedAmount);
    } else if (entry_type === 'transfer') {
      nextPools[pool] = roundMoney(sourceBalance - parsedAmount);
      nextPools[resolvedTargetPool] = roundMoney(
        (Number(nextPools[resolvedTargetPool]) || 0) + parsedAmount
      );
    }

    const nowIso = new Date().toISOString();
    const actor = staff.display_name || staff.name || staff.email || 'Manager';
    const cleanNote = typeof note === 'string' ? note.trim().slice(0, 300) : '';

    const entry = {
      id: crypto.randomUUID(),
      at: nowIso,
      pool,
      entry_type,
      amount: parsedAmount,
      balance_after: nextPools[pool],
      actor,
      note: cleanNote,
      target_pool: resolvedTargetPool,
    };

    const nextEntries = [entry, ...currentEntries].slice(0, MAX_LEDGER_ENTRIES);
    const totalPromoFunds = computeTotalPromoFunds(nextPools);

    // 2026-12-10 (lane CMD-C): the pool balances are only written onto the
    // value that was read. Two entries saved at the same moment both started
    // from the same balance, and the later write (and its ledger row, which
    // carries balance_after) erased the earlier one: a payout or a drop
    // vanished from the pool. This write now happens FIRST and matches no row
    // when the value has moved, so the request that lost the race writes
    // nothing at all, the ledger row included.
    // Since lane CMD-RPC: one patch of tc_config.jackpot_pools under the row
    // lock (fn_commander_desk_patch), onto the version that was read.
    const saved = await patchDeskKeyIfUnchanged(supabase, {
      venueId: venue_id,
      readRow: settingsRow || null,
      path: ['tc_config', 'jackpot_pools'],
      value: { ...nextPools, entries: nextEntries },
      updatedBy: staff.id || null,
    });
    if (saved.conflict) {
      return res.status(409).json(DESK_CONFLICT_BODY);
    }
    const upsertErr = saved.error || null;

    if (upsertErr) {
      console.warn('Jackpot ledger upsert error:', upsertErr);
      return res.status(500).json({ success: false, error: 'Failed To Save Jackpot Pool Ledger' });
    }

    // Dual-write append-only entry to dedicated SQL jackpot ledger when installed
    const dedicatedInsert = await insertDedicatedRow(supabase, 'jackpot_ledger', {
      id: entry.id,
      venue_id: toVenueIdInt(venue_id),
      pool_key: pool,
      entry_type,
      amount_cents: toCents(parsedAmount),
      balance_after_cents: toCents(entry.balance_after),
      notes: cleanNote || null,
      created_by: actor,
      created_at: nowIso,
    });
    if (entry_type === 'transfer' && resolvedTargetPool && dedicatedInsert.available) {
      await insertDedicatedRow(supabase, 'jackpot_ledger', {
        id: crypto.randomUUID(),
        venue_id: toVenueIdInt(venue_id),
        pool_key: resolvedTargetPool,
        entry_type: 'transfer_in',
        amount_cents: toCents(parsedAmount),
        balance_after_cents: toCents(nextPools[resolvedTargetPool]),
        notes: cleanNote || `Transfer From ${pool}`,
        created_by: actor,
        created_at: nowIso,
      });
    }

    // Best-effort immutable audit log entry
    try {
      const poolLabel = POOL_LABELS[pool] || pool;
      const targetLabel = resolvedTargetPool ? (POOL_LABELS[resolvedTargetPool] || resolvedTargetPool) : '';
      const actionLabel = ENTRY_TYPE_LABELS[entry_type] || entry_type;
      const activityMessage = entry_type === 'transfer'
        ? `Jackpot Pool Transfer: ${poolLabel} To ${targetLabel} - $${parsedAmount.toFixed(2)}`
        : `Jackpot Pool ${actionLabel}: ${poolLabel} - $${parsedAmount.toFixed(2)}`;

      const { error: logInsertErr } = await supabase.from('commander_activity_log').insert({
        venue_id,
        event_type: `jackpot_ledger_${entry_type}`,
        message: activityMessage,
        detail: cleanNote || `Balance After: $${Number(entry.balance_after || 0).toFixed(2)}`,
        actor_id: staff.id || null,
        actor_name: actor,
        metadata: {
          entry_id: entry.id,
          pool,
          target_pool: resolvedTargetPool,
          entry_type,
          amount: parsedAmount,
          balance_after: entry.balance_after,
          total_promo_funds: totalPromoFunds,
        },
      });
      if (logInsertErr) {
        console.warn('Jackpot ledger activity log insert warning:', logInsertErr?.message || logInsertErr);
      }
    } catch (logErr) {
      console.warn('Jackpot ledger activity log warning:', logErr?.message || logErr);
    }

    return res.status(200).json({
      success: true,
      data: {
        pools: nextPools,
        total_promo_funds: totalPromoFunds,
        entry,
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[API Error] Jackpot Ledger:', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
