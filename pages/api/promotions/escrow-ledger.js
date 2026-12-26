/**
 * Promo & Bad-Beat Jackpot Trust Escrow Ledger API (#14)
 * GET  /api/commander/promotions/escrow-ledger?venue_id=...[&pool_key=...][&business_date=YYYY-MM-DD]
 *      (CASHIER_VIEW_ROLES) -> returns penny-exact pool balances:
 *      `total_drops_cents - total_payouts_cents = held_escrow_balance_cents`
 * POST /api/commander/promotions/escrow-ledger
 *      (MANAGER_ROLES / CASHIER_ROLES) -> invokes `commander_append_jackpot_escrow_entry`
 *      for `drop`, `seed`, `payout`, `adjustment_credit`, and `adjustment_debit`,
 *      hard-refusing negative balances with `422 INSUFFICIENT_PROMO_ESCROW_BALANCE`.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import {
  CASHIER_ROLES,
  CASHIER_VIEW_ROLES,
  MANAGER_ROLES,
  denyUnlessRole,
} from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { businessDateKey, isDateKey } from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';

const ESCROW_WRITE_ROLES = [...new Set([...MANAGER_ROLES, ...CASHIER_ROLES])];
export const VALID_ESCROW_ENTRY_TYPES = Object.freeze([
  'drop',
  'seed',
  'payout',
  'adjustment_credit',
  'adjustment_debit',
]);
const CREDIT_ENTRY_TYPES = new Set(['drop', 'seed', 'seed_in', 'adjustment_credit', 'transfer_in']);
const DEBIT_ENTRY_TYPES = new Set(['payout', 'adjustment_debit', 'transfer_out']);

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('promotions/escrow-ledger');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function toPositiveCents(amountCents, amountDollars) {
  if (amountCents !== undefined && amountCents !== null && amountCents !== '') {
    const c = Number(amountCents);
    if (!Number.isFinite(c)) return NaN;
    return Math.round(c);
  }
  if (amountDollars !== undefined && amountDollars !== null && amountDollars !== '') {
    const d = Number(amountDollars);
    if (!Number.isFinite(d)) return NaN;
    return Math.round((d + Number.EPSILON) * 100);
  }
  return NaN;
}

/**
 * Compute penny-exact escrow summary across `commander_jackpot_ledger` rows.
 * Guarantees `total_drops_cents - total_payouts_cents === held_escrow_balance_cents`.
 */
export function summarizeEscrowLedgerRows(rows = []) {
  const byPool = new Map();
  const ordered = [...(Array.isArray(rows) ? rows : [])];

  for (const row of ordered) {
    if (!row) continue;
    const poolKey = String(row.pool_key || 'main_jackpot').trim() || 'main_jackpot';
    if (!byPool.has(poolKey)) {
      byPool.set(poolKey, {
        pool_key: poolKey,
        total_drops_cents: 0,
        total_payouts_cents: 0,
        held_escrow_balance_cents: 0,
        latest_balance_after_cents: null,
        entries_count: 0,
      });
    }
    const bucket = byPool.get(poolKey);
    bucket.entries_count += 1;
    if (bucket.latest_balance_after_cents === null && row.balance_after_cents != null) {
      bucket.latest_balance_after_cents = Math.round(Number(row.balance_after_cents) || 0);
    }

    const type = String(row.entry_type || '').trim().toLowerCase();
    const rawCents = Math.round(Number(row.amount_cents) || 0);
    if (CREDIT_ENTRY_TYPES.has(type)) {
      bucket.total_drops_cents += Math.abs(rawCents);
    } else if (DEBIT_ENTRY_TYPES.has(type)) {
      bucket.total_payouts_cents += Math.abs(rawCents);
    } else if (rawCents >= 0) {
      bucket.total_drops_cents += rawCents;
    } else {
      bucket.total_payouts_cents += Math.abs(rawCents);
    }
  }

  let grandDropsCents = 0;
  let grandPayoutsCents = 0;
  const pools = [];

  for (const bucket of byPool.values()) {
    bucket.held_escrow_balance_cents = bucket.total_drops_cents - bucket.total_payouts_cents;
    bucket.held_escrow_balance_usd = Math.round(bucket.held_escrow_balance_cents) / 100;
    bucket.invariant_matches_latest =
      bucket.latest_balance_after_cents === null
      || bucket.latest_balance_after_cents === bucket.held_escrow_balance_cents;
    grandDropsCents += bucket.total_drops_cents;
    grandPayoutsCents += bucket.total_payouts_cents;
    pools.push(bucket);
  }

  const heldEscrowBalanceCents = grandDropsCents - grandPayoutsCents;

  return {
    total_drops_cents: grandDropsCents,
    total_payouts_cents: grandPayoutsCents,
    held_escrow_balance_cents: heldEscrowBalanceCents,
    total_drops_usd: grandDropsCents / 100,
    total_payouts_usd: grandPayoutsCents / 100,
    held_escrow_balance_usd: heldEscrowBalanceCents / 100,
    non_negative_verified: heldEscrowBalanceCents >= 0 && pools.every((p) => p.held_escrow_balance_cents >= 0),
    pools,
  };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (req.method !== 'GET' && req.method !== 'POST') {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else if (!applyRateLimit(req, res, LIMITS.write)) {
      return;
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;

    if (req.method === 'GET') {
      if (denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Promo Escrow Ledger')) return;
    } else if (denyUnlessRole(res, staff, ESCROW_WRITE_ROLES, 'Recording Promo Escrow Entries')) {
      return;
    }

    const rawVenueId = (req.method === 'GET' ? req.query?.venue_id : req.body?.venue_id) ?? staff.venue_id;
    const venueId = Number(rawVenueId);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_VENUE', message: 'Valid Integer Venue ID Is Required' },
      });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Promo Escrow Ledger')) return;

    const sb = getSupabase();

    if (req.method === 'GET') {
      const poolKey = req.query?.pool_key ? String(req.query.pool_key).trim() : null;
      const businessDate = req.query?.business_date ? String(req.query.business_date).trim() : null;
      if (businessDate && !isDateKey(businessDate)) {
        return res.status(400).json({
          success: false,
          error: { code: 'INVALID_DATE', message: 'business_date Must Use YYYY-MM-DD Format' },
        });
      }

      let q = sb
        .from('commander_jackpot_ledger')
        .select('id, venue_id, pool_key, entry_type, amount_cents, balance_after_cents, reference_id, business_date, notes, created_by, created_at')
        .eq('venue_id', venueId)
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(5000);

      if (poolKey) q = q.eq('pool_key', poolKey);
      if (businessDate) q = q.eq('business_date', businessDate);

      const { data: rows, error } = await q;
      if (error) throw error;

      const summary = summarizeEscrowLedgerRows(rows || []);
      return res.status(200).json({
        success: true,
        data: {
          venue_id: venueId,
          ...summary,
          entries: (rows || []).slice(0, 200),
        },
      });
    }

    // POST -> Atomic RPC commander_append_jackpot_escrow_entry
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const poolKey = String(body.pool_key || body.pool || 'main_jackpot').trim() || 'main_jackpot';
    const entryType = String(body.entry_type || '').trim().toLowerCase();
    if (!VALID_ESCROW_ENTRY_TYPES.includes(entryType)) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'INVALID_ESCROW_ENTRY_TYPE',
          message: `entry_type Must Be One Of: ${VALID_ESCROW_ENTRY_TYPES.join(', ')}`,
        },
      });
    }

    const amountCents = toPositiveCents(body.amount_cents, body.amount);
    if (!Number.isInteger(amountCents) || amountCents <= 0 || amountCents > 500_000_000) {
      return res.status(400).json({
        success: false,
        error: { code: 'AMOUNT_CENTS_MUST_BE_POSITIVE', message: 'Escrow Entry Amount Must Be A Positive Cent Amount' },
      });
    }

    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(sb, venueId);
    const todayKey = businessDateKey(new Date(), timeZone, rolloverHour);
    const businessDate = body.business_date ? String(body.business_date).trim() : todayKey;
    if (!isDateKey(businessDate)) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_DATE', message: 'business_date Must Use YYYY-MM-DD Format' },
      });
    }

    const referenceId = String(body.reference_id || req.headers?.['x-idempotency-key'] || '').trim() || null;
    const notes = body.notes ? String(body.notes).trim().slice(0, 500) : null;
    const actor = String(staff.display_name || staff.name || staff.id || 'Manager').trim();

    const { data: rpcResult, error: rpcErr } = await sb.rpc('commander_append_jackpot_escrow_entry', {
      p_venue_id: venueId,
      p_pool_key: poolKey,
      p_entry_type: entryType,
      p_amount_cents: amountCents,
      p_reference_id: referenceId,
      p_business_date: businessDate,
      p_notes: notes,
      p_created_by: actor,
    });

    if (rpcErr) {
      const msg = String(rpcErr.message || '');
      if (msg.includes('INSUFFICIENT_PROMO_ESCROW_BALANCE')) {
        return res.status(422).json({
          success: false,
          error: {
            code: 'INSUFFICIENT_PROMO_ESCROW_BALANCE',
            message: 'Insufficient Promo & Jackpot Trust Escrow Balance: Trust Account Cannot Go Negative',
          },
        });
      }
      if (msg.includes('INVALID_ESCROW_ENTRY_TYPE') || msg.includes('AMOUNT_CENTS_MUST_BE_POSITIVE')) {
        return res.status(400).json({
          success: false,
          error: { code: 'VALIDATION_ERROR', message: msg },
        });
      }
      throw rpcErr;
    }

    // Re-read full pool totals so caller immediately receives penny-exact held_escrow_balance_cents
    const { data: poolRows, error: readErr } = await sb
      .from('commander_jackpot_ledger')
      .select('id, venue_id, pool_key, entry_type, amount_cents, balance_after_cents, reference_id, business_date, notes, created_by, created_at')
      .eq('venue_id', venueId)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(5000);

    if (readErr) throw readErr;
    const summary = summarizeEscrowLedgerRows(poolRows || []);
    const replayed = Boolean(rpcResult?.replayed);

    return res.status(replayed ? 200 : 201).json({
      success: true,
      ...(replayed ? { replayed: true } : {}),
      data: {
        entry: rpcResult,
        ...summary,
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.warn('[promotions/escrow-ledger] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
