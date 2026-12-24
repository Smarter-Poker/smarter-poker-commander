/**
 * GET /api/members/membership-form
 *
 * Everything the printable membership form needs for the signed-in staff
 * member's own club: its name and address, membership prices, and the current
 * agreement with the version the server enforces. No member data.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyUnlessRole, CASHIER_VIEW_ROLES } from '../../../src/lib/commander/roleGuard';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { clubWaiver, enforcedIdSecurity } from '../../../src/lib/commander/clubWaiver';
import { isEarnedRewardPlan } from '../../../src/lib/commander/earnedRewardBoundary';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    _supabase = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co',
      requireServiceRoleKey('members/membership-form'),
    );
  }
  return _supabase;
}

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
    if (denyUnlessRole(res, staff, CASHIER_VIEW_ROLES, 'Membership Form')) return;

    const sb = getSupabase();
    const venueId = Number(staff.venue_id);
    const [settings, venue, plans] = await Promise.all([
      sb.from('commander_venue_settings').select('desk_customization, house_rules, club_logo_url').eq('venue_id', venueId).maybeSingle(),
      sb.from('poker_venues').select('name, address, city, state, phone').eq('id', venueId).maybeSingle(),
      sb.from('commander_membership_plans').select('id, name, tier, price_daily, price_weekly, price_monthly, price_yearly').eq('venue_id', venueId).eq('is_active', true).order('sort_order', { ascending: true }).limit(20),
    ]);
    const failed = settings.error || venue.error || plans.error;
    if (failed || !venue.data) {
      console.warn('[members/membership-form] load error:', failed?.message || 'Club Not Found');
      return res.status(503).json({ success: false, error: 'Could Not Load The Membership Form' });
    }

    const { version, text } = clubWaiver(settings.data);
    return res.status(200).json({
      success: true,
      data: {
        club: { ...venue.data, logo_url: settings.data?.club_logo_url || null },
        minimum_age: enforcedIdSecurity(settings.data).minimum_age,
        waiver: { version, text },
        plans: (plans.data || []).filter((p) => !isEarnedRewardPlan(p)),
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
