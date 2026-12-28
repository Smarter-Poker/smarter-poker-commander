/**
 * Seat Preferences API
 * GET  /api/commander/seat-preferences?player_id=X[&venue_id=Y] - Get patron seat preferences
 * POST /api/commander/seat-preferences                          - Save/update patron seat preferences
 *
 * Dual Authentication Contract (P5-07):
 *  1. Staff Session (`x-staff-session` / Commander API key):
 *     - Enforces `guardStaff` + `roomIdOf(staff)` + `playerIsAtVenue(player_id, staff)`.
 *     - Reads venue-specific `(player_id, venue_id)` row with fallback to global `venue_id IS NULL`.
 *     - Saves onto the caller's `roomIdOf(staff)` row via `ON CONFLICT (player_id, venue_id)`.
 *  2. Player Self-Service (`Authorization: Bearer <player_jwt>` when no staff session is presented):
 *     - Authenticates via `guardUser(req, res)` and enforces strict self-only access:
 *       `player_id` defaults to `user.id`, and any mismatched `player_id` fails closed with `403 FORBIDDEN`.
 *     - Supports optional positive integer `venue_id` (room-specific row) or omitted/`null` `venue_id`
 *       (global default preference row, updating existing `venue_id IS NULL` row by `id` so zero
 *       Postgres NULL-distinct duplicate rows ever accumulate).
 */
import { createClient } from '../../src/lib/supabaseServerClient';
import { guardStaff, guardUser, extractCommanderApiKey } from '../../src/lib/commander/auth';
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

const DEFAULT_PREFERENCES = Object.freeze({
  preferred_seats: [],
  left_handed: false,
  near_tv: null,
  away_from_tv: null,
  notes: null,
});

// 2026-12-10 route audit (CMD-I): commander_seat_preferences.venue_id is an integer.
function roomIdOf(staff) {
  const v = staff && staff !== true ? Number(staff.venue_id) : NaN;
  return Number.isInteger(v) && v > 0 ? v : null;
}

function parseOptionalPositiveVenueId(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return { ok: true, venueId: null };
  }
  if (typeof raw === 'string' && !/^\d+$/.test(raw.trim())) {
    return { ok: false, venueId: null };
  }
  const num = Number(raw);
  if (!Number.isInteger(num) || num <= 0) {
    return { ok: false, venueId: null };
  }
  return { ok: true, venueId: num };
}

function normalizePreferredSeats(preferredSeats) {
  if (!Array.isArray(preferredSeats)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of preferredSeats) {
    const n = Number.parseInt(raw, 10);
    if (Number.isInteger(n) && n >= 1 && n <= 12 && !seen.has(n)) {
      seen.add(n);
      out.push(n);
    }
    if (out.length >= 12) break;
  }
  return out;
}

function mergePlayerNotes(incomingNotes, tablePosition, existingNotes = null) {
  const posClean = typeof tablePosition === 'string'
    ? tablePosition.trim().replace(/[^\w\s-]/g, '').slice(0, 40)
    : '';
  let base = incomingNotes !== undefined
    ? (typeof incomingNotes === 'string' ? incomingNotes.trim() : '')
    : (typeof existingNotes === 'string' ? existingNotes.trim() : '');
  if (posClean) {
    base = base.replace(/\s*\[POSITION:[^\]]*\]/gi, '').trim();
    base = [base, `[POSITION:${posClean}]`].filter(Boolean).join(' ');
  }
  const bounded = base.trim().slice(0, 500);
  return bounded || null;
}

function hasStaffCredentialHeader(req) {
  const rawStaff = req?.headers?.['x-staff-session'];
  if (typeof rawStaff === 'string' && rawStaff.trim()) return true;
  if (Array.isArray(rawStaff) && rawStaff.some((v) => typeof v === 'string' && v.trim())) return true;
  if (typeof extractCommanderApiKey === 'function' && extractCommanderApiKey(req)) return true;
  return false;
}

function hasBearerAuthHeader(req) {
  const rawAuth = req?.headers?.authorization || req?.headers?.Authorization || '';
  const val = Array.isArray(rawAuth) ? rawAuth[0] : rawAuth;
  return typeof val === 'string' && /^Bearer\s+\S+/i.test(val.trim());
}

export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    } else if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    }

    // Path A: Staff Session (or unauthenticated request with no Bearer player token)
    if (hasStaffCredentialHeader(req) || !hasBearerAuthHeader(req)) {
      const _staff = await guardStaff(req, res);
      if (!_staff) return;

      // M-14: Fail closed when staff venue_id is null or invalid on both GET and POST.
      if (roomIdOf(_staff) === null) {
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'A Valid Room Session Is Required' },
        });
      }

      const _playerId = req.method === 'GET' ? req.query?.player_id : req.body?.player_id;
      if (!(await playerIsAtVenue(_playerId, _staff))) {
        return res.status(403).json({
          success: false,
          error: { code: 'FORBIDDEN', message: 'That Player Has No Record At This Venue' },
        });
      }

      if (req.method === 'GET') return getPreferences(req, res, _staff);
      if (req.method === 'POST') return savePreferences(req, res, _staff);
      return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED' } });
    }

    // Path B: Authenticated Smarter.Poker Player Self-Service (Bearer JWT)
    const user = await guardUser(req, res);
    if (!user) return;

    if (req.method !== 'GET' && req.method !== 'POST') {
      return res.status(405).json({ success: false, error: { code: 'METHOD_NOT_ALLOWED' } });
    }

    const rawPlayerId = req.method === 'GET' ? req.query?.player_id : req.body?.player_id;
    if (
      rawPlayerId !== undefined
      && rawPlayerId !== null
      && String(rawPlayerId).trim() !== ''
      && String(rawPlayerId).trim() !== String(user.id)
    ) {
      return res.status(403).json({
        success: false,
        error: {
          code: 'FORBIDDEN',
          message: 'Players May Only Access Their Own Seat Preferences',
        },
      });
    }

    const rawVenueId = req.method === 'GET' ? req.query?.venue_id : req.body?.venue_id;
    const parsedVenue = parseOptionalPositiveVenueId(rawVenueId);
    if (!parsedVenue.ok) {
      return res.status(400).json({
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Venue ID Must Be A Positive Integer When Provided',
        },
      });
    }

    if (req.method === 'GET') {
      return getPlayerSelfPreferences(req, res, String(user.id), parsedVenue.venueId);
    }
    return savePlayerSelfPreferences(req, res, String(user.id), parsedVenue.venueId);
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

// True when the player has been seen or enrolled at the caller's venue.
async function playerIsAtVenue(playerId, staff) {
  const venueId = roomIdOf(staff);
  if (venueId === null) return false;
  if (!playerId) return true; // handlers below return their own 400

  const [sessionsRes, waitlistRes, membersRes] = await Promise.all([
    getSupabase()
      .from('commander_player_sessions')
      .select('id', { count: 'exact', head: true })
      .eq('venue_id', venueId)
      .eq('player_id', playerId),
    getSupabase()
      .from('commander_waitlist')
      .select('id', { count: 'exact', head: true })
      .eq('venue_id', venueId)
      .eq('player_id', playerId),
    getSupabase()
      .from('commander_members')
      .select('id', { count: 'exact', head: true })
      .eq('venue_id', venueId)
      .eq('user_id', playerId),
  ]);

  return (
    (sessionsRes?.count || 0) > 0
    || (waitlistRes?.count || 0) > 0
    || (membersRes?.count || 0) > 0
  );
}

async function readPreferencesForScope(playerId, roomId) {
  let prefs = null;
  if (roomId !== null) {
    const { data, error } = await getSupabase()
      .from('commander_seat_preferences')
      .select('*')
      .eq('player_id', playerId)
      .eq('venue_id', roomId)
      .limit(1);
    if (error) throw error;
    prefs = Array.isArray(data) ? data[0] || null : null;
  }
  if (!prefs) {
    const { data, error } = await getSupabase()
      .from('commander_seat_preferences')
      .select('*')
      .eq('player_id', playerId)
      .is('venue_id', null)
      .order('updated_at', { ascending: false })
      .limit(1);
    if (error) throw error;
    prefs = Array.isArray(data) ? data[0] || null : null;
  }
  return prefs;
}

async function getPreferences(req, res, staff) {
  const { player_id } = req.query || {};

  if (!player_id) {
    return res.status(400).json({ success: false, error: { code: 'MISSING_FIELDS', message: 'player_id required' } });
  }

  try {
    const roomId = roomIdOf(staff);
    const prefs = await readPreferencesForScope(player_id, roomId);

    return res.status(200).json({
      success: true,
      data: { preferences: prefs || { ...DEFAULT_PREFERENCES } },
    });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.error('[seat-preferences] Get preferences error:', error);
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}

async function getPlayerSelfPreferences(req, res, playerId, venueId) {
  try {
    const prefs = await readPreferencesForScope(playerId, venueId);
    return res.status(200).json({
      success: true,
      data: { preferences: prefs || { ...DEFAULT_PREFERENCES } },
    });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.error('[seat-preferences] Player self get error:', error);
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}

async function savePreferences(req, res, staff) {
  const { player_id, preferred_seats, left_handed, near_tv, away_from_tv, notes, table_position } = req.body || {};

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
      preferred_seats: normalizePreferredSeats(preferred_seats),
      left_handed: Boolean(left_handed),
      near_tv: near_tv ?? null,
      away_from_tv: away_from_tv ?? null,
      notes: mergePlayerNotes(notes !== undefined ? notes : '', table_position, null),
      updated_at: new Date().toISOString(),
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

async function savePlayerSelfPreferences(req, res, playerId, venueId) {
  const { preferred_seats, left_handed, near_tv, away_from_tv, notes, table_position } = req.body || {};
  const nowIso = new Date().toISOString();

  try {
    if (venueId !== null) {
      let existingNotes = null;
      if (notes === undefined) {
        const { data: existingRows, error: exErr } = await getSupabase()
          .from('commander_seat_preferences')
          .select('notes')
          .eq('player_id', playerId)
          .eq('venue_id', venueId)
          .limit(1);
        if (exErr) throw exErr;
        existingNotes = Array.isArray(existingRows) ? existingRows[0]?.notes || null : null;
      }

      const payload = {
        player_id: playerId,
        venue_id: venueId,
        preferred_seats: normalizePreferredSeats(preferred_seats),
        left_handed: Boolean(left_handed),
        near_tv: near_tv ?? null,
        away_from_tv: away_from_tv ?? null,
        notes: mergePlayerNotes(notes, table_position, existingNotes),
        updated_at: nowIso,
      };

      const { data: pref, error } = await getSupabase()
        .from('commander_seat_preferences')
        .upsert(payload, { onConflict: 'player_id,venue_id' })
        .select()
        .maybeSingle();

      if (error) throw error;
      if (!pref) throw new Error('Failed to upsert player venue preferences');
      return res.status(200).json({ success: true, data: { preferences: pref } });
    }

    // Global preference row (venue_id IS NULL):
    // In PostgreSQL UNIQUE (player_id, venue_id) treats NULL as distinct, so check
    // for an existing NULL row first and update in place (removing any legacy duplicates)
    // instead of inserting duplicate NULL rows.
    const { data: existingNullRows, error: findErr } = await getSupabase()
      .from('commander_seat_preferences')
      .select('*')
      .eq('player_id', playerId)
      .is('venue_id', null)
      .order('updated_at', { ascending: false })
      .limit(10);
    if (findErr) throw findErr;

    const existingList = Array.isArray(existingNullRows) ? existingNullRows : [];
    const primary = existingList[0] || null;

    const payload = {
      player_id: playerId,
      venue_id: null,
      preferred_seats: preferred_seats !== undefined
        ? normalizePreferredSeats(preferred_seats)
        : normalizePreferredSeats(primary?.preferred_seats),
      left_handed: left_handed !== undefined ? Boolean(left_handed) : Boolean(primary?.left_handed),
      near_tv: near_tv !== undefined ? (near_tv ?? null) : (primary?.near_tv ?? null),
      away_from_tv: away_from_tv !== undefined ? (away_from_tv ?? null) : (primary?.away_from_tv ?? null),
      notes: mergePlayerNotes(notes, table_position, primary?.notes ?? null),
      updated_at: nowIso,
    };

    let savedPref = null;
    if (primary) {
      let updateQuery = getSupabase()
        .from('commander_seat_preferences')
        .update(payload)
        .eq('player_id', playerId);
      if (primary.id !== undefined && primary.id !== null) {
        updateQuery = updateQuery.eq('id', primary.id);
      } else {
        updateQuery = updateQuery.is('venue_id', null);
      }
      const { data: updated, error: updErr } = await updateQuery.select().maybeSingle();
      if (updErr) throw updErr;
      savedPref = updated || { ...primary, ...payload };

      const duplicateIds = existingList
        .slice(1)
        .map((r) => r?.id)
        .filter((idVal) => idVal !== undefined && idVal !== null);
      if (duplicateIds.length > 0) {
        const { error: delDupErr } = await getSupabase()
          .from('commander_seat_preferences')
          .delete()
          .eq('player_id', playerId)
          .in('id', duplicateIds);
        if (delDupErr) {
          console.warn('[seat-preferences] Duplicate global preference cleanup failed:', delDupErr.message || delDupErr);
        }
      }
    } else {
      const { data: inserted, error: insErr } = await getSupabase()
        .from('commander_seat_preferences')
        .insert(payload)
        .select()
        .maybeSingle();
      if (insErr) throw insErr;
      savedPref = inserted || payload;
    }

    return res.status(200).json({ success: true, data: { preferences: savedPref } });
  } catch (error) {
    try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.error('[seat-preferences] Player self save error:', error);
    return res.status(500).json({ success: false, error: { code: 'SERVER_ERROR', message: 'Internal Server Error' } });
  }
}
