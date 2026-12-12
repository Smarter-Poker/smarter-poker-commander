/**
 * Title 31 Cash Compliance Aggregation API
 * GET /api/commander/cashier/title31?venue_id=...&date=...
 *
 * Aggregates non-voided cash-in and cash-out totals per player for a venue
 * business day and flags FinCEN Title 31 thresholds, each side on its own
 * (31 CFR 1021.313: cash in and cash out are aggregated separately):
 *   - CTR: cash in or cash out of more than $10,000 (31 CFR 1021.311)
 *   - MTL: a side at or above $3,000
 *   - Watch: a side at or above $2,000
 * 2026-12-11: CTR was ">= $10,000" on in + out combined; corrected.
 * 2026-12-11 (r3 sweep): aggregated by complianceGuard.evaluateTitle31DailyCash,
 * the same function as GET /reports/title31 and the regulatory packet.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, CASHIER_ROLES } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { businessDateKey, businessDayRange, isDateKey } from '../../../src/lib/commander/businessDate';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { readSnapshotRows } from '../../../src/lib/commander/cageReport';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

import { TITLE31_MTL_THRESHOLD, TITLE31_CTR_THRESHOLD, evaluateTitle31DailyCash } from '../../../src/lib/commander/complianceGuard';

const WATCH_THRESHOLD = 2000;
const MTL_THRESHOLD = TITLE31_MTL_THRESHOLD;
const CTR_THRESHOLD = TITLE31_CTR_THRESHOLD;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('cashier/title31');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

function roundMoney(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/**
 * The cage's tier for one player's day: the shared Title 31 flags
 * (complianceGuard.classifyTitle31Flags) plus the cage-only Watch tier.
 */
export function cageTitle31Tier(flags, cashIn, cashOut) {
  if (flags.ctr) return 'ctr';
  if (flags.mtl) return 'mtl';
  if (roundMoney(cashIn) >= WATCH_THRESHOLD || roundMoney(cashOut) >= WATCH_THRESHOLD) return 'watch';
  return 'standard';
}

// Auth: STAFF - requires valid staff session (Owner JWT or PIN terminal)
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, CASHIER_ROLES, 'Compliance Records')) return;

    const venue_id = req.query?.venue_id || staff.venue_id;
    if (!venue_id) {
      return res.status(400).json({ success: false, error: 'Venue ID Required' });
    }

    if (denyCrossVenue(res, staff, { venue_id }, 'Title 31 Compliance')) return;

    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(getSupabase(), venue_id);
    const suppliedDate = req.query?.date;
    const rawDate = typeof suppliedDate === 'string' ? suppliedDate.trim() : '';
    let businessDate = null;
    if (suppliedDate === undefined || rawDate === 'today') businessDate = businessDateKey(new Date(), timeZone, rolloverHour);
    else if (isDateKey(rawDate)) businessDate = rawDate;
    else if (/^[0-9]{4}-[0-9]{2}-[0-9]{2}T/.test(rawDate) && isDateKey(rawDate.slice(0,10))) {
      businessDate = businessDateKey(new Date(rawDate), timeZone, rolloverHour);
    }

    if (!businessDate) {
      return res.status(400).json({ success: false, error: 'Invalid Business Date' });
    }

    const bounds = businessDayRange(businessDate, timeZone, rolloverHour);
    if (!bounds) {
      return res.status(400).json({ success: false, error: 'Invalid Business Date Range' });
    }

    const txRows = await readSnapshotRows(() => getSupabase()
      .from('commander_cash_transactions')
      .select('id, session_id, player_name, type, amount, payment_method, notes, voided_at, created_at')
      .eq('venue_id', venue_id)
      .is('voided_at', null)
      .gte('created_at', bounds.start)
      .lt('created_at', bounds.end)
      .order('created_at', { ascending: false }));

    // One aggregation for every Title 31 screen (r3 sweep 2026-12-11): the
    // cage used its own copy, which disagreed with Close Day and Daily
    // Summary on what is cash out (it dropped 'payout') and never raised a
    // structuring review.
    const day = evaluateTitle31DailyCash(txRows);
    const players = day.players
      .map((p) => ({
        player_key: p.player_key,
        player_id: null,
        player_name: p.player_name,
        cash_in: p.cash_in_usd,
        cash_out: p.cash_out_usd,
        total_cash: roundMoney(p.cash_in_usd + p.cash_out_usd),
        transaction_count: p.transaction_count,
        last_transaction_at: p.last_transaction_at,
        structuring_review: p.structuring_review,
        tier: cageTitle31Tier(p, p.cash_in_usd, p.cash_out_usd),
      }))
      .sort((a, b) => b.total_cash - a.total_cash);

    const ctr_count = players.filter((p) => p.tier === 'ctr').length;
    const mtl_count = players.filter((p) => p.tier === 'mtl').length;
    const watch_count = players.filter((p) => p.tier === 'watch').length;
    const structuring_count = day.structuring_alert_count;

    return res.status(200).json({
      success: true,
      data: {
        business_date: businessDate,
        timezone: timeZone,
        watch_threshold: WATCH_THRESHOLD,
        mtl_threshold: MTL_THRESHOLD,
        ctr_threshold: CTR_THRESHOLD,
        ctr_count,
        mtl_count,
        watch_count,
        structuring_count,
        players,
      },
    });
  } catch (err) {
    try {
      reportApiError(err, req);
    } catch (_loggingErr) {
      console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr);
    }
    console.warn('[API Error] Title 31:', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  }
}
