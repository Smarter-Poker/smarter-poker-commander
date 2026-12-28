/**
 * Home Game Events API
 * Reference: IMPLEMENTATION_PHASES.md - Phase 4
 * GET /api/commander/home-games/events - List events
 * POST /api/commander/home-games/events - Create event
 */
import { createClient } from '../../../../src/lib/supabaseServerClient';
import { homeEventInputError, homeScheduleError } from '../../../../src/lib/commander/homeGameInput';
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

const PAST_GAMES = 20;
const byStart = (a, b) => {
  const key = (event) => `${String(event.scheduled_date || '').slice(0, 10)} ${event.start_time || ''}`;
  return key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0;
};
const ownReply = (rsvp) => (rsvp ? {
  response: rsvp.response,
  is_confirmed: rsvp.is_confirmed === true,
  seat_number: rsvp.seat_number ?? null,
  bringing_guests: Number(rsvp.bringing_guests) || 0,
  guest_names: Array.isArray(rsvp.guest_names) ? rsvp.guest_names : [],
  message: rsvp.message || null,
} : null);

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

    if (groupIds.length === 0 || (group_id && !groupIds.some(id => String(id) === String(group_id)))) {
      return res.status(200).json({ events: [], total: 0 });
    }

    const games = () => {
      let query = getSupabase()
        .from('commander_home_games')
        .select(`
          *,
          commander_home_groups (id, name, owner_id, timezone, state),
          profiles:host_id (id, display_name, avatar_url),
          commander_home_rsvps (id, user_id, response, is_confirmed, seat_number, bringing_guests, guest_names, message)
        `)
        .in('group_id', groupIds)
        .neq('status', 'cancelled');
      if (group_id) query = query.eq('group_id', group_id);
      if (host_id) query = query.eq('host_id', host_id);
      return query;
    };
    const read = async (query) => {
      const { data, error } = await query;
      if (error) throw error;
      return data || [];
    };
    // Coarse SQL bounds (a day of slack either side of every zone), then the
    // exact per-game cut in the game's own calendar.
    const utcToday = businessDateKey(new Date(), 'UTC');
    const ahead = (query) => query.gte('scheduled_date', addDaysToKey(utcToday, -1));

    let data;
    if (group_id) {
      // One ascending page of 50 used to be read here, so a group with 50
      // finished games lost every upcoming one, and `limit` was ignored. The
      // two halves are read apart: what is on or coming, soonest first, then
      // the latest past games, newest first.
      const [live, coming] = await Promise.all([
        read(games().eq('status', 'in_progress').order('scheduled_date', { ascending: true }).limit(100)),
        read(ahead(games().in('status', upcoming === 'true' ? ['scheduled','confirmed'] : ['draft','scheduled','confirmed']))
          .order('scheduled_date', { ascending: true }).limit(100)),
      ]);
      data = [...live, ...coming.filter(isUpcomingHomeGame)].sort(byStart);
      if (upcoming !== 'true') {
        const [finished, unstarted] = await Promise.all([
          read(games().eq('status', 'completed').order('scheduled_date', { ascending: false }).limit(PAST_GAMES)),
          read(games().in('status', ['draft','scheduled','confirmed']).lte('scheduled_date', utcToday)
            .order('scheduled_date', { ascending: false }).limit(PAST_GAMES + 10)),
        ]);
        const past = [...finished, ...unstarted.filter(event => !isUpcomingHomeGame(event))]
          .sort((a, b) => byStart(b, a)).slice(0, PAST_GAMES);
        data = [...data, ...past];
      }
    } else {
      let query = games();
      if (upcoming === 'true') query = ahead(query.in('status', ['scheduled','confirmed','in_progress']));
      data = await read(query.order('scheduled_date', { ascending: true }).limit(50));
      if (upcoming === 'true') data = data.filter(isUpcomingHomeGame);
    }
    // The host's draft cannot enter another member's calendar or counts.
    const managedGroups = new Set(memberships.filter(m => ['owner', 'admin'].includes(m.role)).map(m => m.group_id));
    data = data.filter(row => row.status !== 'draft' || row.host_id === user.id || managedGroups.has(row.group_id));
    const total = data.length;
    const requested = Number.parseInt(safeP(req.query.limit), 10);
    if (requested > 0) data = data.slice(0, requested);

    // Only the host sees private arrival details. Only the caller's own reply is sent.
    const events = data.map(event => {
      const myRsvp = event.commander_home_rsvps?.find(r => r.user_id === user.id);
      const { commander_home_rsvps: _rsvps, ...rest } = event;
      return {
        ...homeGameForViewer(rest, user.id),
        // A group read carries the caller's whole reply, so the page can show
        // and re-send it. The all-groups list keeps the plain answer its
        // reader (the World Hub My Schedule) compares with 'yes'.
        my_rsvp: group_id ? ownReply(myRsvp) : (myRsvp?.response || null),
        my_confirmed: myRsvp?.response === 'yes' && myRsvp.is_confirmed === true,
      };
    });

    await noteHomeGameAddressViews(getSupabase(), { viewerId: user.id, games: events, source: 'event' });

    return res.status(200).json({ events, total });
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
      .select('default_game_type, default_stakes, max_players, timezone, state, is_active')
      .eq('id', group_id)
      .maybeSingle();

    if (groupErr) throw groupErr;
    if (!group || group.is_active === false) {
      return res.status(409).json({ error: 'This Group Is Not Scheduling Games' });
    }
    const capacity = Number(max_players ?? group.max_players ?? 9);
    const schedule = {
      scheduled_date,
      start_time,
      timezone: venueTimeZone(group),
      max_players: capacity,
      min_players: min_players ?? Math.min(4, capacity),
      buyin_min,
      buyin_max,
      allow_guests: allow_guests ?? false,
      guest_limit: guest_limit ?? 1,
      rsvp_closes_at: req.body.rsvp_closes_at ?? null,
    };
    const conflict = homeScheduleError(schedule);
    if (conflict) return res.status(400).json({ error: conflict, code: 'VALIDATION_ERROR' });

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
        ...schedule,
        end_time,
        address,
        address_visible_to: address_visible_to || 'rsvp',
        location_notes,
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

    if (!event?.id) return res.status(502).json({ error: 'Unable To Confirm Game. Reload The Schedule Before Retrying.' });
    // The game has already committed. A failed host seat must never prompt
    // a second event creation or claim the host is confirmed.
    const seat = noteWrite(await Promise.resolve(getSupabase()
      .from('commander_home_rsvps')
      .insert({
        game_id: event.id,
        user_id: user.id,
        response: 'yes',
        is_confirmed: true
      })
      .select('response, is_confirmed')
      .maybeSingle())
      .catch(error => ({ error })), 'home-games/events/index:commander_home_rsvps.insert');

    await noteHomeGameAddressViews(getSupabase(), { viewerId: user.id, games: event, source: 'event' });

    return res.status(201).json({
      event,
      host_seat_confirmed: seat?.data?.response === 'yes' && seat.data.is_confirmed === true,
    });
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
