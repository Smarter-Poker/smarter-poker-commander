/**
 * Venue Rewards Analytics & Live Threshold Impact Preview API
 * GET  /api/commander/memberships/rewards-analytics?venue_id=...
 * POST /api/commander/memberships/rewards-analytics  { preview_rules }
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff, guardManager } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { CASHIER_VIEW_ROLES, denyUnlessRole } from '../../../src/lib/commander/roleGuard';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { parseRewardRules } from '../../../src/lib/commander/venueRewards';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('memberships/rewards-analytics');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (!['GET', 'POST'].includes(req.method)) {
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }
  const reading = req.method === 'GET';
  if (!applyRateLimit(req, res, reading ? LIMITS.read : LIMITS.write)) return;

  const venueIdRaw = req.query?.venue_id ?? req.body?.venue_id;
  const venueIdStr = String(venueIdRaw ?? '');
  if (!/^[1-9]\d{0,15}$/.test(venueIdStr) || !Number.isSafeInteger(Number(venueIdStr))) {
    return res.status(400).json({ success: false, error: 'A Valid Venue ID Is Required' });
  }

  try {
    const staff = reading ? await guardStaff(req, res) : await guardManager(req, res, venueIdStr);
    if (!staff || denyCrossVenue(res, staff, { venue_id: venueIdStr }, 'Venue')) return;
    if (reading && denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Rewards Analytics')) return;

    let previewPayload = null;
    if (!reading) {
      const candidate = req.body?.preview_rules || req.body;
      const parsed = parseRewardRules(candidate);
      if (!parsed) {
        return res.status(400).json({
          success: false,
          error: 'Enter Valid Rewards Rules Before Previewing Impact',
        });
      }
      previewPayload = parsed;
    }

    const { data, error } = await getSupabase().rpc('commander_venue_rewards_summary', {
      p_venue: Number(venueIdStr),
      p_preview: previewPayload,
    });
    if (error) throw error;

    return res.status(200).json({
      success: true,
      data: data || {
        total_members: 0,
        tiered_member_count: 0,
        current_distribution: { Standard: 0, Gold: 0, Platinum: 0, VIP: 0, Tier5: 0 },
        almost_next_tier: [],
        preview: null,
      },
    });
  } catch (error) {
    reportApiError(error, req);
    return res.status(500).json({ success: false, error: 'Could Not Load Rewards Analytics' });
  }
}
