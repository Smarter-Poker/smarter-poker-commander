/**
 * Cage Marker Cash-Out Intercept Precheck API (P4-11)
 * GET /api/commander/cashier/marker-intercept-check?venue_id=...&member_id=...&player_name=...&cashout_amount=...
 *
 * Returns open and overdue house marker balances for the selected patron plus
 * the suggested cash-out offset before chips are redeemed at the cage.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { CASHIER_VIEW_ROLES, denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { extractVaultDeskState, fetchVenueMemberById } from '../../../src/lib/commander/cashier/vaultMarkersHelpers';
import { evaluateCashoutMarkerIntercept } from '../../../src/lib/commander/cashier/markerCashoutIntercept';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('cashier/marker-intercept-check');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;
    if (denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Marker Cash-Out Intercept Check')) return;

    const venueId = Number(req.query?.venue_id ?? staff.venue_id);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_VENUE', message: 'Valid Venue ID Is Required' },
      });
    }
    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Marker Cash-Out Intercept Check')) return;

    const rawMemberId = req.query?.member_id ? String(req.query.member_id).trim() : '';
    const rawPlayerName = req.query?.player_name ? String(req.query.player_name).trim().slice(0, 120) : '';
    const rawAmount = req.query?.cashout_amount !== undefined && req.query?.cashout_amount !== ''
      ? Number(req.query.cashout_amount)
      : 0;
    if (!Number.isFinite(rawAmount) || rawAmount < 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'INVALID_AMOUNT', message: 'cashout_amount Must Be A Non-Negative Number' },
      });
    }

    const sb = getSupabase();
    const { data: settingsRow, error: settingsErr } = await sb
      .from('commander_venue_settings')
      .select('desk_customization')
      .eq('venue_id', venueId)
      .maybeSingle();

    if (settingsErr) {
      console.warn('[cashier/marker-intercept-check] settings read error:', settingsErr.message || settingsErr);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Unable To Read Venue Marker Ledger' },
      });
    }

    const { currentMarkers } = extractVaultDeskState(settingsRow);
    let canonicalName = rawPlayerName;
    const extraNames = [];

    if (rawMemberId) {
      const lookup = await fetchVenueMemberById(sb, venueId, rawMemberId);
      if (lookup.member) {
        const full = [lookup.member.first_name, lookup.member.last_name].filter(Boolean).join(' ').trim();
        if (full) {
          if (rawPlayerName && rawPlayerName !== full) extraNames.push(rawPlayerName);
          canonicalName = full;
        }
      }
    }

    const intercept = evaluateCashoutMarkerIntercept({
      markers: currentMarkers,
      memberId: rawMemberId || null,
      playerName: canonicalName,
      extraNames,
      cashoutAmountUsd: rawAmount,
    });

    return res.status(200).json({
      success: true,
      data: intercept,
    });
  } catch (err) {
    try { reportApiError(err, req); } catch { /* ignore */ }
    console.warn('[cashier/marker-intercept-check] error:', err?.message || err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Internal Server Error' },
      });
    }
  }
}
