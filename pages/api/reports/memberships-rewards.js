// @ts-check
/**
 * Rewards Economics & Membership report (2026-12-14, Phase 5)
 *
 * GET /api/commander/reports/memberships-rewards?range=today|week|month|quarter|custom&start=&end=
 *   Active members and monthly-equivalent recurring revenue by plan, the
 *   grandfathered and current-price split, renewals and lapses, promo code
 *   discounts, upgrade credits, points outstanding and redeemed, seat-fee
 *   discount and comp multiplier cost by tier, the monthly liability rows and
 *   the anti-abuse anomaly digest.
 * GET ...&format=csv
 *   The monthly points and comp liability CSV for the same period.
 *
 * Auth: MANAGER / OWNER / ADMIN (guardManager), own room only.
 * Reading the report also records membership.expired events for memberships
 * that ran out recently (src/lib/commander/memberEvents.js), best effort.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { guardManager } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { fetchVenueBusinessContext } from '../../../src/lib/commander/venueTimeZone';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { gatherRewardsEconomics } from '../../../src/lib/commander/rewardsEconomicsServer';
import { liabilityCsv } from '../../../src/lib/commander/rewardsEconomics';
import { detectExpiredMemberships } from '../../../src/lib/commander/memberEvents';
import { logAudit } from '../../../src/lib/commander/audit';
import { csvSafeCell } from '../../../src/lib/commander/csvSafe';
import { getPeriodKeys, getDateRange } from './summary';

export { csvSafeCell };

const EXPIRY_SCAN_DAYS = 35;

/** @type {any} */
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    _supabase = createClient(url, requireServiceRoleKey('reports/memberships-rewards'));
  }
  return _supabase;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    }
    if (!applyRateLimit(req, res, LIMITS.read)) return;
    const staff = await guardManager(req, res);
    if (!staff) return;
    const venueId = Number(req.query.venue_id || staff.venue_id);
    if (!Number.isSafeInteger(venueId) || venueId <= 0) return res.status(400).json({ success: false, error: 'Venue ID Required' });
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Report')) return;

    const range = typeof req.query.range === 'string' && req.query.range ? req.query.range : 'month';
    const sb = getSupabase();
    const { timeZone, rolloverHour } = await fetchVenueBusinessContext(sb, venueId);
    const keys = getPeriodKeys(range, timeZone, undefined, req.query.start, req.query.end, rolloverHour);
    const window = keys ? getDateRange(range, timeZone, undefined, req.query.start, req.query.end, rolloverHour) : null;
    if (!keys || !window) return res.status(400).json({ success: false, error: 'Invalid Date Range' });
    if (Date.parse(window.end) - Date.parse(window.start) > 366 * 24 * 3600 * 1000) {
      return res.status(400).json({ success: false, error: 'Choose A Period Of One Year Or Less' });
    }

    const nowMs = Date.now();
    const report = await gatherRewardsEconomics(sb, venueId, { start: window.start, endInclusive: window.end, timeZone, nowMs });
    const period = { start: window.start, end: window.end, start_key: keys.startKey, end_key: keys.endKey, label: range, timezone: timeZone };

    if (req.query.format === 'csv') {
      await logAudit({
        venueId,
        staffId: staff.id || null,
        userId: staff.user_id || staff.linked_user_id || null,
        actorType: 'staff',
        action: 'export_memberships_rewards_liability_csv',
        actionCategory: 'export',
        targetType: 'commander_members',
        targetId: `${keys.startKey}..${keys.endKey}`,
        changes: {
          range,
          liability_months: Array.isArray(report.liability_rows) ? report.liability_rows.length : 0,
        },
        req,
      });
      const csv = liabilityCsv(report.liability_rows, {
        pointsOutstanding: report.points?.enabled === false ? 0 : report.points?.outstanding ?? null,
        compOutstanding: report.summary.comp_balance_outstanding,
        period,
        asOf: new Date(nowMs).toISOString(),
      });
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="points-comp-liability-${keys.startKey}-to-${keys.endKey}.csv"`);
      return res.status(200).send(`﻿${csv}`);
    }

    const sinceIso = new Date(Math.max(Date.parse(window.start), nowMs - EXPIRY_SCAN_DAYS * 24 * 3600 * 1000)).toISOString();
    await detectExpiredMemberships(sb, venueId, /** @type {any} */ ({ sinceIso, nowIso: new Date(nowMs).toISOString() }));

    return sendOk(res, { ...report, period });
  } catch (/** @type {any} */ err) {
    try { reportApiError(err, req); } catch (/** @type {any} */ _loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error] reports/memberships-rewards:', err?.code || err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Memberships And Rewards Report Unavailable' });
  }
}

// Success responses go through one place, kept apart from the refusals above.
function sendOk(res, data) {
  return res.status(200).json({ success: true, data });
}
