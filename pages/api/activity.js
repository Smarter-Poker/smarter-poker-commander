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
import { CASHIER_FAILURE_EVENT } from '../../src/lib/commander/cashierFailureLog';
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

/**
 * Room events the log itself never receives: table opens and closes (the game
 * rows), member check-ins (last_visit, newest first) and staff clock punches.
 * Until 2026-12-11 the feed page asked the member list for its 25 most
 * frequent visitors and printed each as a check-in, so a room with three
 * tables open showed 25 "Checked In" rows from months ago and nothing under
 * Tables or Staff. Each source fails on its own: a missing one sets `partial`
 * and never fails the log read.
 */
export async function loadRoomEvents(sb, venueId) {
  let partial = false;
  const settle = async (label, run) => {
    try {
      const { data, error } = await run();
      if (error) throw error;
      return Array.isArray(data) ? data : [];
    } catch (err) {
      partial = true;
      console.warn(`[activity] room source ${label} unavailable:`, err?.message || err);
      return [];
    }
  };

  const [games, members, punches] = await Promise.all([
    settle('games', () => sb.from('commander_games')
      .select('id, table_id, game_type, stakes, status, started_at, closed_at')
      .eq('venue_id', venueId)
      .order('started_at', { ascending: false })
      .limit(40)),
    settle('members', () => sb.from('commander_members')
      .select('id, first_name, last_name, membership_tier, last_visit')
      .eq('venue_id', venueId)
      .not('last_visit', 'is', null)
      .order('last_visit', { ascending: false })
      .limit(25)),
    settle('time_clock', () => sb.from('commander_time_clock')
      .select('id, staff_id, clock_in, clock_out')
      .eq('venue_id', venueId)
      .order('clock_in', { ascending: false })
      .limit(20)),
  ]);

  const tableIds = [...new Set(games.map(g => g.table_id).filter(Boolean))];
  const staffIds = [...new Set(punches.map(p => p.staff_id).filter(Boolean))];
  const [tables, staffRows] = await Promise.all([
    tableIds.length
      ? settle('tables', () => sb.from('commander_tables').select('id, table_number, table_name').in('id', tableIds))
      : [],
    staffIds.length
      ? settle('staff', () => sb.from('commander_staff').select('id, display_name').in('id', staffIds))
      : [],
  ]);
  const tableById = new Map(tables.map(t => [String(t.id), t]));
  const staffById = new Map(staffRows.map(s => [String(s.id), s]));

  const events = [];
  for (const g of games) {
    const table = g.table_id ? tableById.get(String(g.table_id)) : null;
    const tableNumber = table?.table_number ?? null;
    const where = tableNumber !== null ? `Table ${tableNumber}` : (table?.table_name || 'Table');
    const game = [String(g.game_type || '').toUpperCase(), g.stakes].filter(Boolean).join(' ');
    if (g.started_at) {
      events.push({
        id: `game-open-${g.id}`, event_type: 'table_opened', message: `${where} Opened`,
        detail: game, table_number: tableNumber, created_at: g.started_at, actor_name: null,
      });
    }
    if (g.closed_at) {
      events.push({
        id: `game-close-${g.id}`, event_type: 'table_closed', message: `${where} Closed`,
        detail: game, table_number: tableNumber, created_at: g.closed_at, actor_name: null,
      });
    }
  }
  for (const m of members) {
    const name = [m.first_name, m.last_name].filter(Boolean).join(' ').trim() || 'Member';
    events.push({
      id: `visit-${m.id}`, event_type: 'check_in', message: `${name} Checked In`,
      detail: m.membership_tier ? `${m.membership_tier} Member` : '',
      table_number: null, created_at: m.last_visit, actor_name: null,
    });
  }
  for (const p of punches) {
    const name = staffById.get(String(p.staff_id))?.display_name || 'Staff Member';
    if (p.clock_in) {
      events.push({
        id: `clock-in-${p.id}`, event_type: 'clock_in', message: `${name} Clocked In`,
        detail: '', table_number: null, created_at: p.clock_in, actor_name: null,
      });
    }
    if (p.clock_out) {
      events.push({
        id: `clock-out-${p.id}`, event_type: 'clock_out', message: `${name} Clocked Out`,
        detail: '', table_number: null, created_at: p.clock_out, actor_name: null,
      });
    }
  }
  events.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  return { events: events.slice(0, 120), partial };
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
        const { venue_id, event_type, table_number, search, limit: lim, include_room } = req.query;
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
        } else {
          // Health counters, not room activity: they belong to the station
          // health panel and would push real events out of this page's limit.
          query = query.neq('event_type', CASHIER_FAILURE_EVENT);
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

        if (String(include_room || '') === '1') {
          const room = await loadRoomEvents(getSupabase(), staff.venue_id);
          return res.status(200).json({
            success: true,
            data: events,
            events,
            room_events: room.events,
            room_events_partial: room.partial,
          });
        }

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
