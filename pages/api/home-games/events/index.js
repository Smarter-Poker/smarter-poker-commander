/**
 * Home Game Events API
 * Reference: IMPLEMENTATION_PHASES.md - Phase 4
 * GET /api/commander/home-games/events - List events
 * POST /api/commander/home-games/events - Create event
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { homeEventInputError } from '../../../../src/lib/commander/homeGameInput';
import { guardUser } from '../../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../../src/lib/apiErrorHandler';
import { addDaysToKey, businessDateKey, venueTimeZone } from '../../../../src/lib/commander/businessDate';
import { noteWrite } from '../../../../src/lib/commander/writeGuard';
import { requireServiceRoleKey } from '../../../../src/lib/commander/serviceRoleKey';
import { homeGameForViewer } from '../../../../src/lib/commander/homeGameLocation';
import { respondToHomeGamesDbError } from '../../../../src/lib/home-games/homeGamesDbError';
import { noteHomeGameAddressViews } from '../../../../src/lib/commander/homeGameAddressViews';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('home-games/events/index');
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

    if (req.method === 'GET') {
      return listEvents(req, res);
    }

    if (req.method === 'POST') {
      return createEvent(req, res);
    }

    res.setHeader('Allow', ['GET', 'POST']);
    return res.status(405).json({ error: 'Method Not Allowed' });

  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (respondToHomeGamesDbError(res, err)) return;
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function listEvents(req, res) {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader) {
      return res.status(401).json({ error: 'Authorization Required' });
    }

    const token = authHeader.replace('Bearer ', '');
    const { data: authData, error: authError } = await getSupabase().auth.getUser(token);
    const user = authData?.user;

    if (authError || !user) {
      return res.status(401).json({ error: 'Invalid Token' });
    }

    const safeP = (v) => Array.isArray(v) ? v[0] : v;
    const group_id = safeP(req.query.group_id);
    const upcoming = safeP(req.query.upcoming);
    const host_id = safeP(req.query.host_id);

    // Get user's group memberships
    const { data: memberships, error: membershipsErr } = await getSupabase()
      .from('commander_home_members')
      .select('group_id, role')
      .eq('user_id', user.id)
      .eq('status', 'approved')
      .limit(100);

    if (membershipsErr) {
      console.error('[home-games/events] memberships lookup error:', membershipsErr.message || membershipsErr);
      if (respondToHomeGamesDbError(res, membershipsErr)) return;
      return res.status(500).json({ error: 'Failed To Load Group Memberships' });
    }

    const groupIds = memberships?.map(m => m.group_id) || [];

    if (groupIds.length === 0) {
      return res.status(200).json({ events: [] });
    }

    let query = getSupabase()
      .from('commander_home_games')
      .select(`
        *,
        commander_home_groups (id, name, timezone, state),
        profiles:host_id (id, display_name, avatar_url),
        commander_home_rsvps (id, user_id, response, is_confirmed)
      `)
      .in('group_id', groupIds)
      .neq('status', 'cancelled')
      .order('scheduled_date', { ascending: true })
          .limit(100);

    if (group_id) {
      query = query.eq('group_id', group_id)
          .limit(100);
    }

    if (upcoming === 'true') {
      // Coarse SQL bound (a day of slack either side of every US zone), then
      // the exact per-game cut below, in the game's own calendar.
      query = query.in('status', ['scheduled','confirmed','in_progress']).gte('scheduled_date', addDaysToKey(businessDateKey(new Date(), 'UTC'), -1));
    }

    if (host_id) {
      query = query.eq('host_id', host_id);
    }

    let { data, error } = await query.limit(50);

    if (error) throw error;

    if (upcoming === 'true') {
      data = (data || []).filter(event => isUpcomingHomeGame(event));
    }

    // The exact location of each game follows its host's address rule, as on
    // the event page (homeGameLocation.js). This list used to send the
    // address, the location notes and the notes for attendees of every game
    // to every member of the group. The RSVP list is not sent, only the
    // caller's own reply.
    const adminGroupIds = new Set((memberships || [])
      .filter(m => m.role === 'owner' || m.role === 'admin')
      .map(m => String(m.group_id)));
    const events = (data || []).map(event => {
      const myRsvp = event.commander_home_rsvps?.find(r => r.user_id === user.id);
      const { commander_home_rsvps: _rsvps, ...rest } = event;
      return {
        ...homeGameForViewer(rest, user.id, myRsvp, { mayEdit: adminGroupIds.has(String(event.group_id)) }),
        my_rsvp: myRsvp?.response || null,
        my_confirmed: myRsvp?.response === 'yes' && myRsvp.is_confirmed === true,
      };
    });

    await noteHomeGameAddressViews(getSupabase(), { viewerId: user.id, games: events, source: 'event' });

    return res.status(200).json({ events });
  } catch (error) {
    console.warn('List events error:', error);
    if (respondToHomeGamesDbError(res, error)) return;
    return res.status(500).json({ error: 'Internal Server Error' });
  }
}

async function createEvent(req, res) {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader) {
      return res.status(401).json({ error: 'Authorization Required' });
    }

    const token = authHeader.replace('Bearer ', '');
    const { data: authData, error: authError } = await getSupabase().auth.getUser(token);
    const user = authData?.user;

    if (authError || !user) {
      return res.status(401).json({ error: 'Invalid Token' });
    }

    const {
      group_id,
      title,
      description,
      game_type,
      format,
      starting_stack,
      structure,
      stakes,
      buyin_min,
      buyin_max,
      scheduled_date,
      start_time,
      end_time,
      address,
      address_visible_to,
      location_notes,
      max_players,
      min_players,
      allow_guests,
      guest_limit,
      food_drinks,
      special_rules,
      settings
    } = req.body || {};

    if (!group_id || !scheduled_date || !start_time) {
      return res.status(400).json({
        error: 'Required: group_id, scheduled_date, start_time'
      });
    }
    // 2026-12-10 (security leftovers): values were stored at any size.
    const eventInputError = homeEventInputError(req.body);
    if (eventInputError) {
      return res.status(400).json({ error: eventInputError, code: 'VALIDATION_ERROR' });
    }

    // Check if user can host
    const { data: membership, error: membershipErr } = await getSupabase()
      .from('commander_home_members')
      .select('role, can_host')
      .eq('group_id', group_id)
      .eq('user_id', user.id)
      .eq('status', 'approved')
      .maybeSingle();

    if (membershipErr) {
      console.error('[home-games/events] host membership check error:', membershipErr.message || membershipErr);
      if (respondToHomeGamesDbError(res, membershipErr)) return;
      return res.status(500).json({ error: 'Failed To Verify Group Membership' });
    }

    if (!membership) {
      return res.status(403).json({ error: 'You Are Not A Member Of This Group' });
    }

    const canHost = membership.role === 'owner' ||
      membership.role === 'admin' ||
      membership.can_host;

    if (!canHost) {
      return res.status(403).json({ error: 'You Do Not Have Permission To Host Games' });
    }

    // Get group defaults
    const { data: group, error: groupErr } = await getSupabase()
      .from('commander_home_groups')
      .select('default_game_type, default_stakes, max_players')
      .eq('id', group_id)
      .maybeSingle();

    if (groupErr) {
      console.error('[home-games/events] group defaults lookup error:', groupErr.message || groupErr);
    }

    const { data: event, error } = await getSupabase()
      .from('commander_home_games')
      .insert({
        group_id,
        host_id: user.id,
        title: title || 'Home Game',
        description,
        game_type: game_type || group?.default_game_type || 'nlhe',
        format: String(format || 'cash').trim().toLowerCase() === 'tournament' ? 'tournament' : 'cash',
        ...(starting_stack !== undefined && starting_stack !== null && starting_stack !== '' && Number.isFinite(Number(starting_stack)) && Number(starting_stack) > 0
          ? { starting_stack: Math.min(Math.floor(Number(starting_stack)), 10000000) }
          : {}),
        ...(typeof structure === 'string' && structure.trim() ? { structure: structure.trim().slice(0, 500) } : {}),
        stakes: stakes || group?.default_stakes,
        buyin_min,
        buyin_max,
        scheduled_date,
        start_time,
        end_time,
        address,
        address_visible_to: address_visible_to || 'rsvp',
        location_notes,
        max_players: max_players || group?.max_players || 9,
        min_players: min_players || 4,
        allow_guests: allow_guests || false,
        guest_limit: guest_limit || 1,
        food_drinks,
        special_rules,
        settings: settings || {},
        status: 'scheduled'
      })
      .select(`
        *,
        commander_home_groups (id, name, timezone, state),
        profiles:host_id (id, display_name, avatar_url)
      `)
      .maybeSingle();

    if (error) throw error;

    // Auto-RSVP host as yes
    noteWrite(await getSupabase()
      .from('commander_home_rsvps')
      .insert({
        game_id: event.id,
        user_id: user.id,
        response: 'yes',
        is_confirmed: true
      }), 'home-games/events/index:commander_home_rsvps.insert');

    await noteHomeGameAddressViews(getSupabase(), { viewerId: user.id, games: event, source: 'event' });

    return res.status(201).json({ event });
  } catch (error) {
      try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Create event error:', error);
    if (respondToHomeGamesDbError(res, error)) return;
    return res.status(500).json({ error: 'Internal Server Error' });
  }
}

/**
 * A game is upcoming while its scheduled_date has not passed in ITS OWN zone
 * (game timezone, else group timezone, else group state, else Central).
 */
function isUpcomingHomeGame(event) {
  if (!event?.scheduled_date) return true;
  const group = event.commander_home_groups || {};
  const today = businessDateKey(new Date(), venueTimeZone({
    timezone: event.timezone || group.timezone,
    state: group.state,
  }));
  return String(event.scheduled_date).slice(0, 10) >= today;
}
