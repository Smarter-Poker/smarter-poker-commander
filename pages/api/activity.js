/**
 * Activity Log API
 * GET  /api/commander/activity - List recent activity events for venue
 * POST /api/commander/activity - Log a new activity event
 */
import { createClient } from '../../src/lib/supabaseServerClient';
import { guardStaff } from '../../src/lib/commander/auth';
import { denyUnlessRole, MANAGER_ROLES } from '../../src/lib/commander/roleGuard';
import { denyCrossVenue } from '../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../src/lib/apiRateLimit';
import { reportApiError } from '../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../src/lib/commander/serviceRoleKey';
import { jsonBytes } from '../../src/lib/commander/inputBounds';

const MAX_ACTIVITY_METADATA_BYTES = 4000;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('activity');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

// Auth: STAFF (PIN terminal staff, linked staff, or owner session)
export default async function handler(req, res) {
  try {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (!applyRateLimit(req, res, LIMITS.read)) {
      return;
    }

    const staff = await guardStaff(req, res);
    if (!staff) return;

    res.setHeader('Cache-Control', 'private, no-store');

    try {
      if (req.method === 'GET') {
        // Reading the room's activity log is for owner and manager; any staff
        // session may still write to it.
        if (denyUnlessRole(res, staff, MANAGER_ROLES, 'The Activity Log')) return;
        const { venue_id, event_type, table_number, search, limit: lim } = req.query;
        if (venue_id && denyCrossVenue(res, staff, { venue_id }, 'Venue')) return;

        const parsedLimit = Math.min(Math.max(parseInt(lim, 10) || 100, 1), 500);
        let query = getSupabase()
          .from('commander_activity_log')
          .select('*')
          .eq('venue_id', staff.venue_id)
          .order('created_at', { ascending: false })
          .limit(parsedLimit);

        if (event_type && String(event_type).trim()) {
          query = query.eq('event_type', String(event_type).trim());
        }
        if (table_number !== undefined && table_number !== '') {
          const parsedTable = parseInt(table_number, 10);
          if (Number.isFinite(parsedTable)) {
            query = query.eq('table_number', parsedTable);
          }
        }
        // Push search into SQL before .limit() so older matching events are never dropped post-pagination
        if (search && String(search).trim()) {
          const cleanTerm = String(search).trim().slice(0, 80).replace(/[%_,()]/g, '');
          if (cleanTerm) {
            query = query.or(
              `message.ilike.%${cleanTerm}%,detail.ilike.%${cleanTerm}%,actor_name.ilike.%${cleanTerm}%,event_type.ilike.%${cleanTerm}%`
            );
          }
        }

        const { data, error } = await query;
        if (error) throw error;

        const events = Array.isArray(data) ? data : [];

        return res.status(200).json({
          success: true,
          data: events,
          events,
        });
      }

      if (req.method === 'POST') {
        const {
          venue_id,
          event_type,
          message,
          detail,
          member_id,
          table_number,
          metadata,
        } = req.body || {};

        if (!event_type || !message) {
          return res.status(400).json({ success: false, error: 'Event Type And Message Are Required' });
        }

        if (venue_id && denyCrossVenue(res, staff, { venue_id }, 'Venue')) return;
        const effectiveVenueId = staff.venue_id;
        if (effectiveVenueId === undefined || effectiveVenueId === null) {
          return res.status(400).json({ success: false, error: 'Venue ID Required' });
        }

        // 2026-12-10 (security leftovers): member_id was stored as sent, so
        // an entry could name another room's member; metadata had no size.
        if (metadata !== undefined && metadata !== null) {
          if (typeof metadata !== 'object' || Array.isArray(metadata) || jsonBytes(metadata) > MAX_ACTIVITY_METADATA_BYTES) {
            return res.status(400).json({ success: false, error: 'Activity Details Are Too Large' });
          }
        }
        let boundMemberId = null;
        if (member_id !== undefined && member_id !== null && member_id !== '') {
          if (typeof member_id !== 'string' && typeof member_id !== 'number') {
            return res.status(400).json({ success: false, error: 'Invalid Member' });
          }
          const { data: memberRow, error: memberErr } = await getSupabase()
            .from('commander_members')
            .select('id')
            .eq('id', member_id)
            .eq('venue_id', effectiveVenueId)
            .maybeSingle();
          if (memberErr) throw memberErr;
          if (!memberRow) {
            return res.status(400).json({ success: false, error: 'Member Is Not In This Room' });
          }
          boundMemberId = memberRow.id;
        }

        const { data, error } = await getSupabase()
          .from('commander_activity_log')
          .insert({
            venue_id: effectiveVenueId,
            event_type: String(event_type).slice(0, 64),
            message: String(message).slice(0, 500),
            detail: detail ? String(detail).slice(0, 500) : '',
            // CMD-H 2026-12-10: the actor is the session, never the body.
            // actor_id / actor_name from the body let any staff session write
            // an entry in the room's activity log under someone else's name.
            actor_id: staff.id || null,
            actor_name: staff.display_name || null,
            member_id: boundMemberId,
            table_number: table_number !== undefined && table_number !== null && table_number !== ''
              ? parseInt(table_number, 10)
              : null,
            metadata: metadata && typeof metadata === 'object' ? metadata : {},
          })
          .select()
          .maybeSingle();

        if (error) throw error;
        if (!data) return res.status(500).json({ success: false, error: 'Failed To Log Activity' });
        return res.status(201).json({ success: true, data });
      }

      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({ success: false, error: 'Method Not Allowed' });
    } catch (err) {
      console.warn('Activity log error:', err);
      return res.status(500).json({ success: false, error: 'Internal Server Error' });
    }
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
