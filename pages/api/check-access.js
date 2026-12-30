import { organizerSetup } from '../../src/lib/commander/organizerSetup';
/**
 * Check if the logged-in user has Commander access (staff or subscription)
 * GET /api/commander/check-access
 *
 * Security & Identity Hardening (Round 2A):
 *  - Sets `Cache-Control: private, no-store`
 *  - Uses case-insensitive Bearer parsing via `getUser` / Bearer extraction
 *  - Checks BOTH `user_id` AND `linked_user_id` on `commander_staff` so linked
 *    staff accounts are never misreported as `hasAccess: false`
 *  - Logs and checks DB query errors cleanly
 */
import { createClient } from '../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../src/lib/apiRateLimit';
import { reportApiError } from '../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('check-access');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');

  try {
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      return res.status(405).json({ error: 'Method Not Allowed' });
    }

    try {
      const authHeader = req.headers.authorization;
      if (!authHeader || !/^Bearer\s+/i.test(authHeader)) {
        return res.status(401).json({ hasAccess: false, error: 'Authentication Required' });
      }
      const token = authHeader.replace(/^Bearer\s+/i, '').trim();
      if (!token) {
        return res.status(401).json({ hasAccess: false, error: 'Authentication Required' });
      }

      const supabase = getSupabase();
      const { data: authData, error: authError } = await supabase.auth.getUser(token);
      const user = authData?.user;

      if (authError || !user) {
        return res.status(401).json({ hasAccess: false, error: 'Invalid Or Expired Session' });
      }

      if (req.query?.organizer !== undefined) {
        try {
          const organizer = await organizerSetup(supabase, user, req.query.organizer);
          if (!organizer) return res.status(403).json({ error: 'Invitation Unavailable' });
          return res.status(200).json({ organizer });
        } catch {
          return res.status(503).json({ error: 'Unable To Verify Invitation' });
        }
      }

      // Check 1: commander_staff table — match BOTH user_id AND linked_user_id
      const [byUserId, byLinkedId] = await Promise.all([
        supabase
          .from('commander_staff')
          .select('id, venue_id, role, display_name, poker_venues(id, name, commander_tier)')
          .eq('user_id', user.id)
          .eq('is_active', true)
          .limit(1),
        supabase
          .from('commander_staff')
          .select('id, venue_id, role, display_name, poker_venues(id, name, commander_tier)')
          .eq('linked_user_id', user.id)
          .eq('is_active', true)
          .limit(1),
      ]);

      if (byUserId.error) {
        console.warn('[check-access] staff user_id query error:', byUserId.error.message);
      }
      if (byLinkedId.error) {
        console.warn('[check-access] staff linked_user_id query error:', byLinkedId.error.message);
      }

      const staffRecord = (byUserId.data && byUserId.data[0]) || (byLinkedId.data && byLinkedId.data[0]) || null;
      if (staffRecord) {
        return res.status(200).json({
          hasAccess: true,
          tier: staffRecord.poker_venues?.commander_tier || 'home_game',
          staff: {
            user_id: user.id,
            id: staffRecord.id,
            venue_id: staffRecord.venue_id,
            role: staffRecord.role,
            venue_name: staffRecord.poker_venues?.name || 'My Venue',
            display_name: staffRecord.display_name || undefined,
          },
        });
      }

      // Check 2: commander_subscriptions table (venue owners with active/trialing subscription)
      const { data: subs, error: subError } = await supabase
        .from('commander_subscriptions')
        .select('id, venue_id, tier, billing_name, status, venue:poker_venues(id, name)')
        .eq('owner_id', user.id)
        .in('status', ['active', 'trialing'])
        .limit(1);

      if (subError) {
        console.warn('[check-access] subscription query error:', subError.message);
      }

      if (!subError && subs && subs.length > 0) {
        const sub = subs[0];
        return res.status(200).json({
          hasAccess: true,
          tier: sub.tier || 'home_game',
          staff: {
            user_id: user.id,
            role: 'owner',
            venue_id: sub.venue_id,
            venue_name: sub.venue?.name || 'My Venue',
            display_name: sub.billing_name || user.email,
          },
        });
      }

      return res.status(200).json({ hasAccess: false });
    } catch (err) {
      console.warn('[check-access] Error:', err?.message || err);
      return res.status(200).json({ hasAccess: false });
    }
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err?.message || err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
