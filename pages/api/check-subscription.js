/**
 * Server-side subscription check for Commander login
 * Uses service role key to bypass RLS
 */
import { createClient } from '../../src/lib/supabaseServerClient';
import { signStaffSession } from '../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../src/lib/apiRateLimit';
import { checkMemoryRateLimit } from '../../src/lib/commander/rateLimit';
import { reportApiError } from '../../src/lib/apiErrorHandler';
// Note: No auth guard - this route is called during login BEFORE staff session exists.
// It has its own inline JWT validation below.

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
        _supabase = createClient(url, key);
    }
    return _supabase;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST','PUT','PATCH','DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    // IP rate limit (abuse prevention).
    const fwd = req.headers['x-forwarded-for'];
    const ip = fwd ? fwd.split(',')[0].trim() : req.socket?.remoteAddress || '0';
    const rl = checkMemoryRateLimit(`chksub:${ip}`, 40, 60000);
    if (!rl.allowed) { return res.status(429).json({ error: 'Too Many Requests' }); }

      if (req.method !== 'POST') {
          return res.status(405).json({ error: 'Method Not Allowed' });
      }

      // Require JWT auth - always resolve identity from verified Supabase token.
      const token = req.headers.authorization?.replace('Bearer ', '');
      if (!token) {
          return res.status(401).json({ error: 'Authentication Required' });
      }

      // Per-identity limit: one user cannot burn the whole IP budget.
      const tokenRl = checkMemoryRateLimit(`chksub:tok:${token.slice(-32)}`, 12, 60000);
      if (!tokenRl.allowed) { return res.status(429).json({ error: 'Too Many Requests' }); }

      const { data: authData, error: authErr } = await getSupabase().auth.getUser(token);
      const user = authData?.user;
      if (authErr || !user) {
          return res.status(401).json({ error: 'Invalid Token' });
      }

      // Always use the authenticated user's ID, ignore body.userId
      const userId = user.id;

      try {
          const preferredVenueId = req.body?.preferred_venue_id;
          const hasPreferred = preferredVenueId !== undefined && preferredVenueId !== null && preferredVenueId !== '';

          // Path 1: Owner subscription check (honoring preferred_venue_id)
          let query = getSupabase()
              .from('commander_subscriptions')
              .select('*, venue:poker_venues(*)')
              .eq('owner_id', userId)
              .in('status', ['active', 'trialing']);
          if (hasPreferred) {
              query = query.eq('venue_id', preferredVenueId);
          }
          let { data: subs, error } = await query
              .order('created_at', { ascending: false })
              .limit(1);

          if (error) {
              console.warn('Subscription check error:', error.message);
              return res.status(500).json({ error: 'Failed To Check Subscription' });
          }

          // Preferred venue no longer valid for owner - check if user is staff at preferred venue
          // before falling back to another owned venue.
          if (!subs?.length && hasPreferred) {
              const { data: prefStaff } = await getSupabase()
                  .from('commander_staff')
                  .select('id, venue_id, role, display_name, permissions, is_active')
                  .or(`user_id.eq.${userId},linked_user_id.eq.${userId}`)
                  .eq('venue_id', preferredVenueId)
                  .eq('is_active', true)
                  .limit(1)
                  .maybeSingle();

              if (prefStaff) {
                  const { data: venueSub } = await getSupabase()
                      .from('commander_subscriptions')
                      .select('*, venue:poker_venues(*)')
                      .eq('venue_id', prefStaff.venue_id)
                      .in('status', ['active', 'trialing'])
                      .order('created_at', { ascending: false })
                      .limit(1)
                      .maybeSingle();

                  let resolvedSub = venueSub;
                  if (!resolvedSub) {
                      const { data: venueRow } = await getSupabase()
                          .from('poker_venues')
                          .select('*')
                          .eq('id', prefStaff.venue_id)
                          .eq('commander_enabled', true)
                          .maybeSingle();
                      if (venueRow) {
                          resolvedSub = {
                              venue_id: venueRow.id,
                              status: 'active',
                              tier: venueRow.commander_tier || 'club',
                              venue: venueRow,
                          };
                      }
                  }

                  if (resolvedSub) {
                      const staff_session = signStaffSession({
                          id: prefStaff.id,
                          user_id: userId,
                          venue_id: prefStaff.venue_id,
                          role: prefStaff.role || 'staff',
                          display_name: prefStaff.display_name || user.user_metadata?.full_name || user.email,
                          permissions: prefStaff.permissions || {},
                      });
                      return res.status(200).json({ subscription: resolvedSub, staff_session });
                  }
              }

              const fallback = await getSupabase()
                  .from('commander_subscriptions')
                  .select('*, venue:poker_venues(*)')
                  .eq('owner_id', userId)
                  .in('status', ['active', 'trialing'])
                  .order('created_at', { ascending: false })
                  .limit(1);
              if (fallback.error) {
                  console.warn('Subscription check error:', fallback.error.message);
                  return res.status(500).json({ error: 'Failed To Check Subscription' });
              }
              subs = fallback.data;
          }

          const subscription = subs?.[0] || null;

          if (subscription) {
              const staff_session = signStaffSession({
                  user_id: userId,
                  venue_id: subscription.venue_id,
                  role: 'owner',
              });

              return res.status(200).json({ subscription, staff_session });
          }

          // Path 2: Non-owner commander_staff member (managers, floor, brush, dualrate, dealers)
          // Match either user_id or linked_user_id and resolve their venue's active subscription.
          const { data: staffRows, error: staffErr } = await getSupabase()
              .from('commander_staff')
              .select('id, venue_id, role, display_name, permissions, is_active')
              .or(`user_id.eq.${userId},linked_user_id.eq.${userId}`)
              .eq('is_active', true)
              .limit(10);

          if (staffErr) {
              console.warn('Staff lookup error:', staffErr.message);
              return res.status(500).json({ error: 'Failed To Check Staff Access' });
          }

          const activeStaffRows = (staffRows || []).filter((s) => s.venue_id !== null && s.venue_id !== undefined);
          if (activeStaffRows.length > 0) {
              const orderedRows = hasPreferred
                  ? [
                      ...activeStaffRows.filter((s) => String(s.venue_id) === String(preferredVenueId)),
                      ...activeStaffRows.filter((s) => String(s.venue_id) !== String(preferredVenueId)),
                    ]
                  : activeStaffRows;

              for (const staffRow of orderedRows) {
                  const { data: venueSub } = await getSupabase()
                      .from('commander_subscriptions')
                      .select('*, venue:poker_venues(*)')
                      .eq('venue_id', staffRow.venue_id)
                      .in('status', ['active', 'trialing'])
                      .order('created_at', { ascending: false })
                      .limit(1)
                      .maybeSingle();

                  let resolvedSub = venueSub;
                  if (!resolvedSub) {
                      const { data: venueRow } = await getSupabase()
                          .from('poker_venues')
                          .select('*')
                          .eq('id', staffRow.venue_id)
                          .eq('commander_enabled', true)
                          .maybeSingle();
                      if (venueRow) {
                          resolvedSub = {
                              venue_id: venueRow.id,
                              status: 'active',
                              tier: venueRow.commander_tier || 'club',
                              venue: venueRow,
                          };
                      }
                  }

                  if (resolvedSub) {
                      const staff_session = signStaffSession({
                          id: staffRow.id,
                          user_id: userId,
                          venue_id: staffRow.venue_id,
                          role: staffRow.role || 'staff',
                          display_name: staffRow.display_name || user.user_metadata?.full_name || user.email,
                          permissions: staffRow.permissions || {},
                      });
                      return res.status(200).json({ subscription: resolvedSub, staff_session });
                  }
              }
          }

          return res.status(404).json({ error: 'No Active Subscription Found' });
      } catch (err) {
          console.warn('check-subscription error:', err);
          return res.status(500).json({ error: 'Internal Server Error' });
      }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
