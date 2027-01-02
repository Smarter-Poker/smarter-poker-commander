import { isPublicTournamentRow, isPublicVenueRow, isClubJaqkSampleVenueId } from '../../../src/lib/commander/publicVisibility';
import { venueDisplayBrand, venueLogoUrl } from '../../../src/lib/commander/venueDisplayBrand';
/**
 * Auto-Following Live Tournament Clock Resolver API
 *
 * GET /api/commander/displays/live-clock?venue_id=<id>
 *
 * Returns the venue's currently active tournament (priority: final_table >
 * running > paused > registration) plus upcoming scheduled events so a wall TV
 * set to "Live Tournament Clock (Auto-Follow)" automatically displays whatever
 * tournament is live without staff ever changing a TV URL.
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { resolveFloorCaller } from '../../../src/lib/commander/deviceCredential';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';

const OVERDUE_START_MS = 3 * 60 * 60 * 1000;
export const LIVE_CLOCK_ACTIVE_STATUSES = Object.freeze([
  'final_table',
  'running',
  'paused',
  'registration',
]);
const STATUS_PRIORITY = {
  final_table: 0,
  running: 1,
  paused: 2,
  registration: 3,
  scheduled: 4,
};

function hasAuthenticatedCallerHeaders(req) {
  const h = req?.headers || {};
  return Boolean(
    h['x-staff-session']
    || h['x-device-credential']
    || h.authorization
    || h.Authorization
  );
}

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('displays/live-clock');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

const MAX_LIVE_CLOCK_INFLIGHT = 256;
const _liveClockInFlight = new Map();

function cloneLiveClockOutcome(val) {
  if (!val || typeof val !== 'object') return val;
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(val);
    } catch {
      // Fall through to JSON clone
    }
  }
  return JSON.parse(JSON.stringify(val));
}

async function coalesceLiveClockRead(key, loader) {
  const existing = _liveClockInFlight.get(key);
  if (existing) {
    return cloneLiveClockOutcome(await existing);
  }
  if (_liveClockInFlight.size >= MAX_LIVE_CLOCK_INFLIGHT) {
    const oldestKey = _liveClockInFlight.keys().next().value;
    if (oldestKey !== undefined) _liveClockInFlight.delete(oldestKey);
  }
  const promise = (async () => {
    try {
      return await loader();
    } finally {
      if (_liveClockInFlight.get(key) === promise) {
        _liveClockInFlight.delete(key);
      }
    }
  })();
  _liveClockInFlight.set(key, promise);
  return cloneLiveClockOutcome(await promise);
}

export function pickActiveLiveTournament(rows = []) {
  if (!Array.isArray(rows) || rows.length === 0) return null;
  const active = rows.filter((t) => LIVE_CLOCK_ACTIVE_STATUSES.includes(String(t?.status || '').toLowerCase()));
  if (active.length === 0) return null;
  return [...active].sort((a, b) => {
    const pa = STATUS_PRIORITY[String(a?.status || '').toLowerCase()] ?? 99;
    const pb = STATUS_PRIORITY[String(b?.status || '').toLowerCase()] ?? 99;
    if (pa !== pb) return pa - pb;
    const ta = Date.parse(a?.scheduled_start || '') || 0;
    const tb = Date.parse(b?.scheduled_start || '') || 0;
    return ta - tb || String(a.id).localeCompare(String(b.id));
  })[0];
}

// Auth: PUBLIC_READ - non-sensitive public tournament schedule for room wall TVs
export default async function handler(req, res) {
  try {
    // Fail-closed default: every error response and every authenticated
    // header-derived response MUST remain private and non-cacheable.
    res.setHeader('Cache-Control', 'private, no-store');

    if (req.method !== 'GET') {
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }
    if (!applyRateLimit(req, res, LIMITS.read)) return;
    res.setHeader('X-RateLimit-Policy', `${LIMITS.read.max};w=${Math.round((LIMITS.read.windowMs || 60000) / 1000)}`);

    const rawQueryVenue = req.query.venue_id || req.query.venue || '';
    const hasExplicitQueryVenue = Boolean(String(rawQueryVenue || '').trim());
    let venueId = rawQueryVenue;
    let callerScope = 'public_query';
    if (!hasExplicitQueryVenue) {
      const caller = await resolveFloorCaller(req, getSupabase);
      if (caller.kind === 'error') {
        return res.status(caller.error.status).json({
          success: false,
          error: caller.error,
        });
      }
      if (caller.kind === 'staff' || caller.kind === 'device') {
        venueId = caller.venue_id;
        callerScope = caller.kind === 'device' ? `device:${String(caller.device?.kind || 'tv')}` : 'staff';
      }
    }
    venueId = String(venueId || '').trim();
    if (!venueId) {
      return res.status(400).json({
        success: false,
        error: { code: 'MISSING_VENUE', message: 'Venue ID Is Required' },
      });
    }

    const outcome = await coalesceLiveClockRead(`${venueId}:${callerScope}`, async () => {
      // Never apply a mixed schedule limit before choosing the active clock.
      // Old scheduled rows could otherwise hide every running event in the room.
      const isJaqkVenueScopedRead = isClubJaqkSampleVenueId(venueId);
      const roomEvents = () => {
        let q = getSupabase()
          .from('commander_tournaments')
          .select('id, venue_id, name, status, tournament_type, buyin_amount, buyin_fee, starting_chips, guaranteed_pool, scheduled_start, current_level, broadcast_to_smarter, settings')
          .eq('venue_id', venueId)
          .is('settings->>test_batch', null)
          .or('settings->>is_test_data.is.null,settings->>is_test_data.eq.false');
        if (!isJaqkVenueScopedRead) {
          q = q.or('broadcast_to_smarter.is.null,broadcast_to_smarter.eq.true');
        }
        return q;
      };
      const [{ data: tournaments, error: tErr }, { data: schedule, error: scheduleErr }, { data: venue, error: venueErr }, { data: roomSettings, error: settingsErr }] = await Promise.all([
        roomEvents().in('status', LIVE_CLOCK_ACTIVE_STATUSES).order('scheduled_start', { ascending: true }),
        // An event past its start time stays up, holding at 0:00, until staff start it.
        roomEvents().eq('status', 'scheduled').gte('scheduled_start', new Date(Date.now() - OVERDUE_START_MS).toISOString())
          .order('scheduled_start', { ascending: true }).limit(6),
        getSupabase()
          .from('poker_venues')
          .select('id, name, logo_url, is_active, is_suppressed, canonical_venue_id')
          .eq('id', venueId)
          .maybeSingle(),
        getSupabase().from('commander_venue_settings').select('club_logo_url, desk_logo_url:desk_customization->>logoUrl').eq('venue_id', venueId).maybeSingle(),
      ]);

      if (tErr) throw tErr;
      if (scheduleErr) throw scheduleErr;
      if (venueErr) throw venueErr;
      if (!isPublicVenueRow(venue) && !(Number(venue?.id) === 1996 && venue?.canonical_venue_id == null)) {
        return {
          status: 404,
          payload: { success: false, error: { code: 'NOT_FOUND', message: 'Venue Not Found' } },
        };
      }
      if (settingsErr) console.warn('[displays/live-clock] Venue branding fallback read warning:', settingsErr.message || settingsErr);

      // The selector hands off to the public clock. Apply its visibility rule
      // before ranking, and never put control fields in a cached response.
      const visible = rows => (rows || [])
        .filter((row) => isPublicTournamentRow(row, { allowClubJaqkSampleVenue: isJaqkVenueScopedRead }))
        .map(({ settings, broadcast_to_smarter, ...event }) => event);
      const list = visible(tournaments);
      const activeTournament = pickActiveLiveTournament(list);
      const activeIds = new Set(list.map(event => event.id));
      const upcomingTournaments = visible(schedule).filter(event => !activeIds.has(event.id));

      return {
        status: 200,
        payload: {
          success: true,
          data: {
            venue_id: venueId,
            venue_name: venueDisplayBrand(venue, venueId).name,
            venue_logo_url: venueDisplayBrand({ ...venue, club_logo_url: roomSettings?.club_logo_url }, venueId).logo_url,
            venue_custom_logo_url: venueLogoUrl(
              roomSettings?.desk_logo_url ?? roomSettings?.desk_customization?.logoUrl
            ),
            active_tournament: activeTournament,
            upcoming_tournaments: upcomingTournaments,
            server_now_ms: Date.now(),
          },
        },
      };
    });

    if (outcome.status !== 200) {
      return res.status(outcome.status).json(outcome.payload);
    }

    // Only cache publicly when the response is 200 OK, venue_id came strictly
    // from the URL query parameter, AND no authenticated staff/device headers are present.
    if (hasExplicitQueryVenue && !hasAuthenticatedCallerHeaders(req)) {
      res.setHeader('Cache-Control', 'public, max-age=5, stale-while-revalidate=10');
    } else {
      res.setHeader('Cache-Control', 'private, no-store');
    }

    return res.status(200).json(outcome.payload);
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[displays/live-clock] Error:', err);
    if (!res.headersSent) {
      return res.status(500).json({
        success: false,
        error: { code: 'SERVER_ERROR', message: 'Failed To Resolve Live Tournament Clock' },
      });
    }
  }
}
