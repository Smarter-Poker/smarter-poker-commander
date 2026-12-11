/**
 * Announcements API - Full CRUD
 * GET    /api/commander/announcements?venue_id=X                      - List active (non-expired, started) announcements
 * GET    /api/commander/announcements?venue_id=X&include_scheduled=1  - Include future-scheduled (for management UI)
 * POST   /api/commander/announcements                                 - Create announcement
 * PATCH  /api/commander/announcements                                 - Update announcement
 * DELETE /api/commander/announcements?id=X                            - Delete announcement
 */
import { createClient } from '../../src/lib/supabaseServerClient';
import { guardWriteStaff, verifyStaffSession } from '../../src/lib/commander/auth';
import { denyCrossVenue } from '../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../src/lib/apiRateLimit';
import { reportApiError } from '../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../src/lib/commander/serviceRoleKey';
import { denyUnlessRole, DISPLAY_ROLES } from '../../src/lib/commander/roleGuard';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('announcements');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

// Explicit rank weights so 'urgent' sorts FIRST instead of alphabetically LAST (NT-P0-3)
export const PRIORITY_RANK = Object.freeze({
  urgent: 0,
  high: 1,
  normal: 2,
  low: 3
});

export function sortAnnouncementsByPriority(list) {
  return [...(Array.isArray(list) ? list : [])].sort((a, b) => {
    const rankA = PRIORITY_RANK[a?.priority] ?? PRIORITY_RANK.normal;
    const rankB = PRIORITY_RANK[b?.priority] ?? PRIORITY_RANK.normal;
    if (rankA !== rankB) return rankA - rankB;
    const timeA = a?.created_at ? new Date(a.created_at).getTime() : 0;
    const timeB = b?.created_at ? new Date(b.created_at).getTime() : 0;
    return timeB - timeA;
  });
}

// Auth: STAFF - PIN and owner session compatible, fail-closed venue scoped
/** Bounds on announcement text (CMD-H, 2026-12-10). Pure. */
export function announcementTextError(b) {
  const limits = { title: 200, message: 2000, type: 40 };
  for (const [key, max] of Object.entries(limits)) {
    const v = b[key];
    if (v === undefined || v === null) continue;
    if (typeof v !== 'string' || v.length > max) return `Announcement ${key.charAt(0).toUpperCase() + key.slice(1)} Is Too Long`;
  }
  return null;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');

    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    if (req.method === 'GET') {
      const result = await verifyStaffSession(req);
      if (result.error) {
        return res.status(result.error.status || 401).json({ success: false, error: result.error });
      }
      const staff = result.staff;
      const requestedVenueId = req.query?.venue_id ?? staff.venue_id;

      if (requestedVenueId === undefined || requestedVenueId === null || requestedVenueId === '') {
        return res.status(400).json({ success: false, error: 'Venue ID Required' });
      }

      if (denyCrossVenue(res, staff, { venue_id: requestedVenueId }, 'Announcements')) return;
      const venueId = staff.venue_id;

      try {
        const now = new Date();
        const includeScheduled = req.query.include_scheduled === '1';
        const includeExpired = req.query.include_expired === '1';
        let listQuery = getSupabase()
          .from('commander_club_announcements')
          .select('*')
          .eq('venue_id', venueId);
        // Expired rows are left out by the database, not after the 100-row
        // cut: every Splash Pot flash and short alert leaves an expired row,
        // and once 100 of them were newer than a standing announcement it
        // fell out of the page and off the TVs.
        if (!includeExpired) {
          listQuery = listQuery.or(`expires_at.is.null,expires_at.gt.${now.toISOString()}`);
        }
        const { data, error } = await listQuery
          .order('created_at', { ascending: false })
          .limit(100);
        if (error) throw error;

        // Filter expired and not-yet-started
        const filtered = (data || []).filter(a => {
          if (!includeExpired && a.expires_at && new Date(a.expires_at) < now) return false;
          if (!includeScheduled && a.starts_at && new Date(a.starts_at) > now) return false;
          return true;
        });

        const sorted = sortAnnouncementsByPriority(filtered);
        return res.status(200).json({ success: true, data: sorted });
      } catch (err) {
        try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
        console.error('[announcements] Get announcements error:', err);
        return res.status(500).json({ success: false, error: 'Failed To Fetch Announcements' });
      }
    }

    // Write operations require staff auth (PIN or owner session)
    const staff = await guardWriteStaff(req, res);
    if (!staff) return;

    // CMD-H 2026-12-10: announcements run on the room's TVs, the dealer ticker
    // and the staff banner. Their writers (Notifications, Promotions,
    // Announcements, Displays) are open to owner, manager, admin, dual rate,
    // floor and brush; a dealer, cashier or security session could post,
    // rewrite or delete them.
    if (denyUnlessRole(res, staff, DISPLAY_ROLES, 'Room Announcements')) return;
    const textError = announcementTextError(req.body || {});
    if (textError) return res.status(400).json({ success: false, error: textError });

    // POST - Create announcement
    if (req.method === 'POST') {
      const { venue_id: vid, title, message, type, priority, expires_at, starts_at } = req.body || {};
      const targetVenueId = vid ?? staff.venue_id;

      if (denyCrossVenue(res, staff, { venue_id: targetVenueId }, 'Announcement')) return;

      if (!message || !String(message).trim()) {
        return res.status(400).json({ success: false, error: 'Message Is Required' });
      }

      if (starts_at && expires_at && new Date(expires_at) <= new Date(starts_at)) {
        return res.status(400).json({ success: false, error: 'Expiration Time Must Be After Start Time' });
      }

      try {
        const safePriority = PRIORITY_RANK[priority] !== undefined ? priority : 'normal';
        const insertRow = {
          venue_id: staff.venue_id,
          title: title ? String(title).trim() : null,
          message: String(message).trim(),
          type: type || 'general',
          priority: safePriority,
          expires_at: expires_at || null,
          starts_at: starts_at || null
        };
        // author_id references profiles(id) - only set if user_id is available
        if (staff.user_id) insertRow.author_id = staff.user_id;

        const { data, error } = await getSupabase()
          .from('commander_club_announcements')
          .insert(insertRow)
          .select()
          .maybeSingle();
        if (error) throw error;
        return res.status(200).json({ success: true, data: { announcement: data } });
      } catch (err) {
        try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
        console.error('[announcements] Create announcement error:', err);
        return res.status(500).json({ success: false, error: 'Failed To Create Announcement' });
      }
    }

    // PATCH - Update announcement
    if (req.method === 'PATCH') {
      const { id, title, message, type, priority, expires_at, starts_at } = req.body || {};
      if (!id) return res.status(400).json({ success: false, error: 'Announcement ID Required' });

      if (starts_at && expires_at && new Date(expires_at) <= new Date(starts_at)) {
        return res.status(400).json({ success: false, error: 'Expiration Time Must Be After Start Time' });
      }

      try {
        const { data: existing, error: loadError } = await getSupabase()
          .from('commander_club_announcements')
          .select('id, venue_id, starts_at, expires_at')
          .eq('id', id)
          .maybeSingle();
        if (loadError) throw loadError;
        if (!existing) {
          return res.status(404).json({ success: false, error: 'Announcement Not Found' });
        }
        if (denyCrossVenue(res, staff, existing, 'Announcement')) return;

        const effectiveStart = starts_at !== undefined ? (starts_at || null) : existing.starts_at;
        const effectiveExpire = expires_at !== undefined ? (expires_at || null) : existing.expires_at;
        if (effectiveStart && effectiveExpire && new Date(effectiveExpire) <= new Date(effectiveStart)) {
          return res.status(400).json({ success: false, error: 'Expiration Time Must Be After Start Time' });
        }

        const updates = {};
        if (title !== undefined) updates.title = title ? String(title).trim() : null;
        if (message !== undefined) updates.message = String(message).trim();
        if (type !== undefined) updates.type = type;
        if (priority !== undefined) updates.priority = PRIORITY_RANK[priority] !== undefined ? priority : 'normal';
        if (expires_at !== undefined) updates.expires_at = expires_at || null;
        if (starts_at !== undefined) updates.starts_at = starts_at || null;
        updates.updated_at = new Date().toISOString();

        if (Object.keys(updates).length <= 1) {
          return res.status(400).json({ success: false, error: 'No Updates Provided' });
        }

        const { data, error } = await getSupabase()
          .from('commander_club_announcements')
          .update(updates)
          .eq('id', id)
          .eq('venue_id', staff.venue_id)
          .select()
          .maybeSingle();
        if (error) throw error;
        return res.status(200).json({ success: true, data: { announcement: data } });
      } catch (err) {
        try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
        console.error('[announcements] Update announcement error:', err);
        return res.status(500).json({ success: false, error: 'Failed To Update Announcement' });
      }
    }

    // DELETE - Remove announcement
    if (req.method === 'DELETE') {
      const { id } = req.query;
      if (!id) return res.status(400).json({ success: false, error: 'Announcement ID Required' });

      try {
        const { data: existing, error: loadError } = await getSupabase()
          .from('commander_club_announcements')
          .select('id, venue_id')
          .eq('id', id)
          .maybeSingle();
        if (loadError) throw loadError;
        if (!existing) {
          return res.status(404).json({ success: false, error: 'Announcement Not Found' });
        }
        if (denyCrossVenue(res, staff, existing, 'Announcement')) return;

        const { error } = await getSupabase()
          .from('commander_club_announcements')
          .delete()
          .eq('id', id)
          .eq('venue_id', staff.venue_id);
        if (error) throw error;
        return res.status(200).json({ success: true });
      } catch (err) {
        try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
        console.error('[announcements] Delete announcement error:', err);
        return res.status(500).json({ success: false, error: 'Failed To Delete Announcement' });
      }
    }

    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
