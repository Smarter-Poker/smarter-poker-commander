/**
 * Seat Preferences API
 * GET /api/commander/seat-preferences?player_id=X - Get preferences
 * POST /api/commander/seat-preferences - Save/update preferences
 */
import { createClient } from '../../src/lib/supabaseServerClient';
import { guardStaff } from '../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../src/lib/apiRateLimit';
import { reportApiError } from '../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../src/lib/commander/serviceRoleKey';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('seat-preferences');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

// 2026-12-10 route audit (CMD-I): the comment that stood here said
// commander_seat_preferences.venue_id is a uuid column. It is an integer
// (information_schema, read 2026-12-10), like every room id, so the UUID test
// sent every save to the venue_id-null row: one row shared by every room the
// player visited (and, nulls being distinct under the unique key, a new one
// per save). A save now lands on the caller's own room row; a read prefers
// that row and falls back to the older shared row until the room saves one.
function roomIdOf(staff) {
  const v = staff && staff !== true ? Number(staff.venue_id) : NaN;
  return Number.isInteger(v) && v > 0 ? v : null;
}

// Auth: STAFF_WRITE - requires manager or owner role
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else if (['POST','PUT','PATCH','DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    // 2026-08-20 audit fix: the guard only ran for writes, so the GET returned
    // any player's seat preferences and staff notes for a bare player_id.
    const _staff = await guardStaff(req, res);
    if (!_staff) return;

    // M-14: Fail closed when staff venue_id is null or invalid on both GET and POST.
    if (roomIdOf(_staff) === null) {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'A Valid Room Session Is Required' }
      });
    }

    // 2026-08-20 audit fix (second pass): guardStaff alone still let staff at
    // ANY venue read and overwrite ANY player's preferences and staff notes,
    // because the row cannot be venue-scoped - commander_seat_preferences.
    // venue_id is a uuid column while app venue ids are integers, so every
    // live row has venue_id null. Scope on the PLAYER instead: they must have
    // a footprint at the caller's venue.
    const _playerId = req.method === 'GET' ? req.query.player_id : req.body?.player_id;
    if (!(await playerIsAtVenue(_playerId, _staff))) {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'That Player Has No Record At This Venue' }
      });
    }

    if (req.method === 'GET') return getPreferences(req, res, _staff);
    if (req.method === 'POST') return savePreferences(req, res, _staff);
    return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED' } });

  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

// True when the player has been seen at the caller's venue, so their seating
// notes are that venue's business. Checked against the two tables a player
// necessarily passes through: the desk waitlist and the cash session log.
// A session with no venue (which verifyStaffSession now rejects for PIN
// terminals) or a request with no player_id is left to the route's own
// validation rather than being silently allowed through.
async function playerIsAtVenue(playerId, staff) {
  const venueId = roomIdOf(staff);
  if (venueId === null) return false;
  if (!playerId) return true; // handlers below return their own 400

  const [sessionsRes, waitlistRes] = await Promise.all([
    getSupabase()
      .from('commander_player_sessions')
      .select('id', { count: 'exact', head: true })
      .eq('venue_id', venueId)
      .eq('player_id', playerId),
    getSupabase()
      .from('commander_waitlist')
      .select('id', { count: 'exact', head: true })
      .eq('venue_id', venueId)
      .eq('player_id', playerId)
  ]);

  return (sessionsRes.count || 0) > 0 || (waitlistRes.count || 0) > 0;
}

async function getPreferences(req, res, staff) {
  const { player_id } = req.query;

  if (!player_id) {
    return res.status(400).json({ success: false, error: { code: 'MISSING_FIELDS', message: 'player_id required' } });
  }

  try {
    const roomId = roomIdOf(staff);
    let prefs = null;
    if (roomId !== null) {
      const { data, error } = await getSupabase()
        .from('commander_seat_preferences')
        .select('*')
        .eq('player_id', player_id)
        .eq('venue_id', roomId)
        .limit(1);
      if (error) throw error;
      prefs = Array.isArray(data) ? data[0] || null : null;
    }
    if (!prefs) {
      const { data, error } = await getSupabase()
        .from('commander_seat_preferences')
        .select('*')
        .eq('player_id', player_id)
        .is('venue_id', null)
        .order('updated_at', { ascending: false })
        .limit(1);
      if (error) throw error;
      prefs = Array.isArray(data) ? data[0] || null : null;
    }

    return res.status(200).json({
      success: true,
      data: { preferences: prefs || { preferred_seats: [], left_handed: false, near_tv: null, away_from_tv: null, notes: null } }
    });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.error('[seat-preferences] Get preferences error:', error);
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}

async function savePreferences(req, res, staff) {
  const { player_id, preferred_seats, left_handed, near_tv, away_from_tv, notes } = req.body || {};

  if (!player_id) {
    return res.status(400).json({ success: false, error: { code: 'MISSING_FIELDS', message: 'player_id required' } });
  }

  const roomId = roomIdOf(staff);
  if (roomId === null) {
    return res.status(403).json({ success: false, error: { code: 'FORBIDDEN', message: 'A Room Session Is Required' } });
  }

  try {
    const data = {
      player_id,
      venue_id: roomId,
      preferred_seats: Array.isArray(preferred_seats)
        ? preferred_seats.map((n) => Number.parseInt(n, 10)).filter((n) => Number.isInteger(n) && n >= 1 && n <= 12).slice(0, 12)
        : [],
      left_handed: left_handed || false,
      near_tv: near_tv ?? null,
      away_from_tv: away_from_tv ?? null,
      notes: typeof notes === 'string' ? (notes.trim().slice(0, 500) || null) : null,
      updated_at: new Date().toISOString()
    };

    const { data: pref, error } = await getSupabase()
      .from('commander_seat_preferences')
      .upsert(data, { onConflict: 'player_id,venue_id' })
      .select()
      .maybeSingle();

    if (error) throw error;
    if (!pref) {
      throw new Error('Failed to upsert preferences');
    }

    return res.status(200).json({ success: true, data: { preferences: pref } });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.error('[seat-preferences] Save preferences error:', error);
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}
