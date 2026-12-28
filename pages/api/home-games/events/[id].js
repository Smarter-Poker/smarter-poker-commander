/**
 * Single Home Game Event API
 * Reference: IMPLEMENTATION_PHASES.md - Phase 4
 * GET /api/commander/home-games/events/[id] - Get event details
 * PUT /api/commander/home-games/events/[id] - Update event
 * DELETE /api/commander/home-games/events/[id] - Cancel event
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { homeEventInputError, homeScheduleError } from '../../../../src/lib/commander/homeGameInput';
import { guardUser } from '../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { homeGameForViewer } from '../../../../src/lib/commander/homeGameLocation';
import { respondToHomeGamesDbError } from '../../../../src/lib/home-games/homeGamesDbError';
import { noteHomeGameAddressViews } from '../../../../src/lib/commander/homeGameAddressViews';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('home-games/events/[id]');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
  if (['POST','PUT','PATCH','DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (req.method === 'GET') {
      // 2026-12-10 (CMD-J): reads had no rate limit.
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    }

    if (req.method !== 'GET') { const _u = await guardUser(req, res); if (!_u) return; }

    const { id } = req.query;

    if (!id) {
      return res.status(400).json({ success: false, error: 'Event ID Required' });
    }

    if (req.method === 'GET') {
      return getEvent(req, res, id);
    }

    if (req.method === 'PUT') {
      return updateEvent(req, res, id);
    }

    if (req.method === 'DELETE') {
      return cancelEvent(req, res, id);
    }

    res.setHeader('Allow', ['GET', 'PUT', 'DELETE']);
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });

  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (respondToHomeGamesDbError(res, err)) return;
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function getEvent(req, res, id) {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader) {
      return res.status(401).json({ success: false, error: 'Authorization Required' });
    }

    const token = authHeader.replace('Bearer ', '');
    const { data: authData, error: authError } = await getSupabase().auth.getUser(token);
    const user = authData?.user;

    if (authError || !user) {
      return res.status(401).json({ success: false, error: 'Invalid Token' });
    }

    const { data: event, error } = await getSupabase()
      .from('commander_home_games')
      .select(`
        *,
        commander_home_groups (id, name, owner_id),
        profiles:host_id (id, display_name, avatar_url),
        commander_home_rsvps (
          id, user_id, response, bringing_guests, message, is_confirmed,
          profiles:user_id (id, display_name, avatar_url)
        )
      `)
      .eq('id', id)
      .maybeSingle();

    if (error || !event) {
      return res.status(404).json({ success: false, error: 'Event Not Found' });
    }

    // Check if user is a member
    const { data: membership, error: membershipErr } = await getSupabase()
      .from('commander_home_members')
      .select('role, status')
      .eq('group_id', event.group_id)
      .eq('user_id', user.id)
      .maybeSingle();

    if (membershipErr) {
      console.error('[home-games/events/[id]] membership check error:', membershipErr.message || membershipErr);
      if (respondToHomeGamesDbError(res, membershipErr)) return;
      return res.status(500).json({ success: false, error: 'Failed To Verify Group Membership' });
    }

    if (!membership || membership.status !== 'approved') {
      return res.status(403).json({ success: false, error: 'You Are Not A Member Of This Group' });
    }

    // Find user's RSVP
    const myRsvp = event.commander_home_rsvps?.find(r => r.user_id === user.id);

    // DEFENSIVE: Ensure host profile exists
    if (!event.profiles) {
      event.profiles = { id: event.host_id, display_name: 'Unknown Host', avatar_url: null };
    }

    // DEFENSIVE: Ensure all RSVP profiles exist
    if (event.commander_home_rsvps) {
      event.commander_home_rsvps = event.commander_home_rsvps.map(rsvp => ({
        ...rsvp,
        profiles: rsvp.profiles || { id: rsvp.user_id, display_name: 'Guest', avatar_url: null }
      }));
    }

    const isHost = event.host_id === user.id;
    const isAdmin = membership.role === 'owner' || membership.role === 'admin';

    if (event.status === 'draft' && !isHost && !isAdmin) {
      return res.status(404).json({ success: false, error: 'Event Not Found' });
    }

    // M-24: Redact private host-only RSVP messages from non-host / non-admin group members
    if (Array.isArray(event.commander_home_rsvps) && !isHost && !isAdmin) {
      event.commander_home_rsvps = event.commander_home_rsvps.map((rsvp) => {
        if (!rsvp || typeof rsvp !== 'object') return rsvp;
        if (String(rsvp.user_id) === String(user.id)) return rsvp;
        return { ...rsvp, message: null };
      });
    }

    // Find user's RSVP (after profile normalization)
    const sanitizedMyRsvp = event.commander_home_rsvps?.find(r => r.user_id === user.id) || myRsvp;

    const viewerEvent = homeGameForViewer(event, user.id);
    await noteHomeGameAddressViews(getSupabase(), { viewerId: user.id, games: viewerEvent, source: 'event' });

    return res.status(200).json({
      event: viewerEvent,
      my_rsvp: sanitizedMyRsvp || null,
      can_edit: isHost || isAdmin,
      is_host: isHost
    });
  } catch (error) {
    console.warn('Get event error:', error);
    if (respondToHomeGamesDbError(res, error)) return;
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function updateEvent(req, res, id) {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader) {
      return res.status(401).json({ success: false, error: 'Authorization Required' });
    }

    const token = authHeader.replace('Bearer ', '');
    const { data: authData, error: authError } = await getSupabase().auth.getUser(token);
    const user = authData?.user;

    if (authError || !user) {
      return res.status(401).json({ success: false, error: 'Invalid Token' });
    }

    // Get event
    const { data: event, error: eventErr } = await getSupabase()
      .from('commander_home_games')
      .select(`
        host_id, group_id, status, updated_at, scheduled_date, start_time, timezone, rsvp_closes_at,
        max_players, min_players, buyin_min, buyin_max, allow_guests, guest_limit,
        commander_home_groups(owner_id, timezone, state, is_active)
      `)
      .eq('id', id)
      .maybeSingle();

    if (eventErr) {
      console.error('[home-games/events/[id]] event lookup error:', eventErr.message || eventErr);
      if (respondToHomeGamesDbError(res, eventErr)) return;
      return res.status(500).json({ success: false, error: 'Failed To Load Event' });
    }

    if (!event) {
      return res.status(404).json({ success: false, error: 'Event Not Found' });
    }

    // Check permissions
    const isHost = event.host_id === user.id;

    const { data: membership, error: membershipErr } = await getSupabase()
      .from('commander_home_members')
      .select('role')
      .eq('group_id', event.group_id)
      .eq('user_id', user.id)
      .eq('status', 'approved')
      .maybeSingle();

    if (membershipErr) {
      console.error('[home-games/events/[id]] membership check error:', membershipErr.message || membershipErr);
      if (respondToHomeGamesDbError(res, membershipErr)) return;
      return res.status(500).json({ success: false, error: 'Failed To Verify Group Membership' });
    }

    const isAdmin = membership?.role === 'owner' || membership?.role === 'admin';

    if (!isHost && !isAdmin) {
      return res.status(403).json({ success: false, error: 'Only The Host Or Admins Can Update This Event' });
    }

    if (event.commander_home_groups?.is_active === false) {
      return res.status(409).json({ success: false, error: 'This Group Is Inactive' });
    }
    const { action } = req.body || {};

    // Handle special actions
    if (action === 'start') {
      const { data: updated, error } = await getSupabase()
        .from('commander_home_games')
        .update({ status: 'in_progress', updated_at: new Date().toISOString() })
        .in('status', ['scheduled', 'confirmed'])
        .eq('id', id)
        .select()
        .maybeSingle();

      if (error) throw error;

      if (!updated) return res.status(409).json({ success: false, error: 'Game Is No Longer Scheduled' });
      const viewerEvent = homeGameForViewer({ ...updated, commander_home_groups: updated.commander_home_groups || event.commander_home_groups }, user.id);
      await noteHomeGameAddressViews(getSupabase(), { viewerId: user.id, games: viewerEvent, source: 'event' });
      return res.status(200).json({ event: viewerEvent, message: 'Game Started' });
    }

    if (action === 'complete') {
      // CMD-H 2026-12-10: complete a game once. increment_home_game_stats adds
      // a game to every attendee's games_attended and to the host's and the
      // group's games_hosted each time it runs, and nothing stopped a second
      // "complete" (or a completed game being completed again) from counting
      // the same game twice. The status change is the claim: only the request
      // that moves the game out of a live state records the stats.
      if (event.status === 'completed' || event.status === 'cancelled') {
        return res.status(409).json({ success: false, error: event.status === 'completed' ? 'Game Already Completed' : 'Game Was Cancelled' });
      }
      const { data: updated, error } = await getSupabase()
        .from('commander_home_games')
        .update({ status: 'completed', updated_at: new Date().toISOString() })
        .eq('id', id)
        .neq('status', 'completed')
        .neq('status', 'cancelled')
        .select()
        .maybeSingle();

      if (error) throw error;
      if (!updated) {
        return res.status(409).json({ success: false, error: 'Game Already Completed' });
      }

      // XP system removed

      // Award XP to attendees
      const { data: attendees, error: attendeesErr } = await getSupabase()
        .from('commander_home_rsvps')
        .select('user_id')
        .eq('game_id', id)
        .eq('response', 'yes')
        .eq('is_confirmed', true);
      if (attendeesErr) {
        console.error('[home-games/events/[id]] attendees lookup error:', attendeesErr.message || attendeesErr);
      }

      for (const attendee of attendees || []) {
        if (attendee.user_id !== event.host_id) {
          // XP system removed
        }
      }

      // Update member stats
      // 2026-07-25 audit fix: supabase rpc() reports failures via the returned
      // error, not a rejection - log it (non-fatal) instead of swallowing.
      try {
        const { error: statsError } = await getSupabase().rpc('increment_home_game_stats', {
          p_game_id: id
        });
        if (statsError) {
          console.warn(`increment_home_game_stats failed for game ${id}:`, statsError.message || statsError);
        }
      } catch (e) {
        console.warn(`increment_home_game_stats failed for game ${id}:`, e?.message || e);
      }

      const viewerEvent = homeGameForViewer({ ...updated, commander_home_groups: updated.commander_home_groups || event.commander_home_groups }, user.id);
      await noteHomeGameAddressViews(getSupabase(), { viewerId: user.id, games: viewerEvent, source: 'event' });
      return res.status(200).json({ event: viewerEvent, message: 'Game Completed' });
    }

    // Regular update - explicit ALLOW-LIST, same pattern as groups/[id] F67.
    // Prior code took the full req.body, stripped 8 fields, and wrote the
    // rest. A host could smuggle:
    //   • status                  - bypass start/complete/cancel actions,
    //                               revert a completed game back to scheduled
    //   • cancelled_at            - backdate a cancellation to dodge flake
    //                               strikes or refund policies
    //   • address_visible_to      - arbitrary value (CHECK would catch most
    //                               but any valid enum change bypasses UX)
    //   • completed_at            - fake completion timestamp
    //   • rsvp_closes_at          - edit without the safety checks the UI
    //                               would normally impose
    if (event.status === 'completed' || event.status === 'cancelled') {
      return res.status(409).json({ success: false, code: 'GAME_ALREADY_FINAL', error: 'This Game Has Ended' });
    }
    // Allow-list covers every field the "edit event" UI actually exposes.
    const EDITABLE = [
      'title',
      'description',
      'game_type',
      'stakes',
      'buyin_min',
      'buyin_max',
      'scheduled_date',
      'start_time',
      'end_time',
      'address',
      'address_visible_to',
      'location_notes',
      'max_players',
      'min_players',
      'allow_guests',
      'guest_limit',
      'food_drinks',
      'special_rules',
      'settings',
      'rsvp_closes_at',
      'format',
      'starting_stack',
      'structure',
    ];
    const body = req.body || {};
    // 2026-12-10 (security leftovers): editable values were stored at any size.
    const eventInputError = homeEventInputError(body);
    if (eventInputError) {
      return res.status(400).json({ success: false, error: eventInputError });
    }
    const updates = { updated_at: new Date().toISOString() };
    for (const key of EDITABLE) {
      if (!Object.prototype.hasOwnProperty.call(body, key)) continue;
      if (key === 'format') {
        const normalizedFormat = String(body.format || 'cash').trim().toLowerCase();
        updates.format = ['cash', 'tournament'].includes(normalizedFormat) ? normalizedFormat : 'cash';
      } else if (key === 'starting_stack') {
        if (body.starting_stack === null || body.starting_stack === '') {
          updates.starting_stack = null;
        } else {
          const parsedStack = Number.parseInt(String(body.starting_stack), 10);
          updates.starting_stack = Number.isFinite(parsedStack) && parsedStack > 0
            ? Math.min(parsedStack, 10000000)
            : null;
        }
      } else if (key === 'structure') {
        updates.structure = typeof body.structure === 'string' ? body.structure.trim().slice(0, 500) || null : null;
      } else {
        updates[key] = body[key];
      }
    }

    // Validate address_visible_to if present - DB CHECK exists but we want
    // a clean 400 rather than a 500.
    if (Object.prototype.hasOwnProperty.call(updates, 'address_visible_to')) {
      const ALLOWED_AVT = ['all','rsvp','approved'];
      if (typeof updates.address_visible_to !== 'string' ||
          !ALLOWED_AVT.includes(updates.address_visible_to)) {
        return res.status(400).json({
          success: false,
          error: `address_visible_to must be one of: ${ALLOWED_AVT.join(', ')}`
        });
      }
    }

    if (Object.keys(updates).length === 1) return res.status(400).json({ success: false, error: 'Choose A Setting To Update' });
    const conflict = homeScheduleError(updates, event);
    if (conflict) return res.status(400).json({ success: false, error: conflict, code: 'VALIDATION_ERROR' });
    if (updates.max_players !== undefined && Number(updates.max_players) < Number(event.max_players)) {
      const { data: players, error: playersError } = await getSupabase()
        .from('commander_home_rsvps')
        .select('bringing_guests, seat_number')
        .eq('game_id', id)
        .eq('response', 'yes');
      if (playersError) throw playersError;
      const occupied = players.reduce((sum, row) => sum + 1 + Number(row.bringing_guests || 0), 0);
      if (occupied > updates.max_players || players.some(row => Number(row.seat_number) > Number(updates.max_players)))
        return res.status(409).json({ success: false, error: 'Release Reserved Seats Before Reducing Capacity' });
    }

    // The database updates updated_at on every RSVP. A seat reserved after
    // our count or a concurrent cancellation must invalidate this edit.
    const revisionFilter = event.updated_at == null ? 'is' : 'eq';
    const { data: updated, error } = await getSupabase()
      .from('commander_home_games')
      .update(updates)
      .eq('id', id)
      .eq('status', event.status)
      [revisionFilter]('updated_at', event.updated_at ?? null)
      .select()
      .maybeSingle();
    if (error) throw error;
    if (!updated) return res.status(409).json({ success: false, error: 'Game Changed. Reload Before Saving.' });

    const viewerEvent = homeGameForViewer({ ...updated, commander_home_groups: updated.commander_home_groups || event.commander_home_groups }, user.id);
    await noteHomeGameAddressViews(getSupabase(), { viewerId: user.id, games: viewerEvent, source: 'event' });
    return res.status(200).json({ event: viewerEvent });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.error('[home-games/events/[id]] Update event error:', error);
    if (respondToHomeGamesDbError(res, error)) return;
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function cancelEvent(req, res, id) {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader) {
      return res.status(401).json({ success: false, error: 'Authorization Required' });
    }

    const token = authHeader.replace('Bearer ', '');
    const { data: authData, error: authError } = await getSupabase().auth.getUser(token);
    const user = authData?.user;

    if (authError || !user) {
      return res.status(401).json({ success: false, error: 'Invalid Token' });
    }

    // Get event
    const { data: event, error: eventErr } = await getSupabase()
      .from('commander_home_games')
      .select('host_id, group_id, status')
      .eq('id', id)
      .maybeSingle();

    if (eventErr) {
      console.error('[home-games/events/[id]] cancel event lookup error:', eventErr.message || eventErr);
      if (respondToHomeGamesDbError(res, eventErr)) return;
      return res.status(500).json({ success: false, error: 'Failed To Load Event' });
    }

    if (!event) {
      return res.status(404).json({ success: false, error: 'Event Not Found' });
    }

    // Check permissions
    const isHost = event.host_id === user.id;

    const { data: membership, error: membershipErr } = await getSupabase()
      .from('commander_home_members')
      .select('role')
      .eq('group_id', event.group_id)
      .eq('user_id', user.id)
      .eq('status', 'approved')
      .maybeSingle();

    if (membershipErr) {
      console.error('[home-games/events/[id]] cancel membership check error:', membershipErr.message || membershipErr);
      if (respondToHomeGamesDbError(res, membershipErr)) return;
      return res.status(500).json({ success: false, error: 'Failed To Verify Group Membership' });
    }

    const isAdmin = membership?.role === 'owner' || membership?.role === 'admin';

    if (!isHost && !isAdmin) {
      return res.status(403).json({ success: false, error: 'Only The Host Or Admins Can Cancel This Event' });
    }

    // A finished game is history. Cancelling it rewrote the record and sent
    // everybody who had replied an urgent "Home Game Cancelled" alert for a
    // night that was already over. cancel_home_game refuses the same way
    // (GAME_ALREADY_FINAL), but the service role is exempt from the lifecycle
    // trigger, so this route has to check. The condition is on the write too,
    // so a game that finishes in between is not cancelled either.
    const refuseFinal = (status) => res.status(409).json({
      success: false,
      code: 'GAME_ALREADY_FINAL',
      error: status === 'cancelled' ? 'This Game Is Already Cancelled' : 'A Finished Game Cannot Be Deleted',
    });
    if (event.status === 'completed' || event.status === 'cancelled') return refuseFinal(event.status);

    const { data: cancelled, error } = await getSupabase()
      .from('commander_home_games')
      .update({ status: 'cancelled', updated_at: new Date().toISOString() })
      .eq('id', id)
      .neq('status', 'completed')
      .neq('status', 'cancelled')
      .select('id')
      .maybeSingle();

    if (error) throw error;
    if (!cancelled) return refuseFinal('completed');

    return res.status(200).json({ success: true, message: 'Event Cancelled' });
  } catch (error) {
      try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Cancel event error:', error);
    if (respondToHomeGamesDbError(res, error)) return;
    return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
