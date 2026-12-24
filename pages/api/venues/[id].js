/**
 * Commander Venue Details API - GET/PATCH /api/commander/venues/:id
 * Get venue details or update venue settings
 * Reference: API_REFERENCE.md - Venues section
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardManager } from '../../../src/lib/commander/auth';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { publicVenueRow, publicGameRow } from '../../../src/lib/commander/publicVenue';
import { lookupOutcome, sendLookupFailure } from '../../../src/lib/commander/publicLookup';
import { businessDayStartISO, businessDateKey, venueTimeZone } from '../../../src/lib/commander/businessDate';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { canVenueUseHardStop, maskHardStopFields } from '../../../src/lib/commander/hardStopAccess';
import { validateVenueProfileHours } from '../../../vendor/commander-shared/src/lib/commander/pokerVenuesSchema';
import { mirrorVenueProfileToSocialPage } from '../../../src/lib/commander/clubAccountLink';
import { isPublicVenueRow, isPublicTournamentRow, stripTournamentInternalFields, liveFreshCutoffIso as buildLiveFreshCutoffIso } from '../../../src/lib/commander/publicVisibility';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('venues/[id]');
        _supabase = createClient(url, key);
    }
    return _supabase;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  try {
    if (['POST','PUT','PATCH','DELETE'].includes(req.method)) {
      if (!applyRateLimit(req, res, LIMITS.write)) return;
    } else if (req.method === 'GET') {
      if (!applyRateLimit(req, res, LIMITS.read)) return;
    }

    const { id } = req.query;

    if (!id) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Venue ID Required' }
      });
    }

    // GET is PUBLIC - venue details, current games, waitlist summary, settings,
    // today's tournaments and active promotions are all player-facing data
    // rendered on the public venue page. Write methods below stay manager-gated
    // (and were already rate-limited above).
    if (req.method === 'GET') {
      return handleGet(req, res, id);
    }

    // Auth guard: all non-GET methods require manager auth.
    const _staff = await guardManager(req, res);
    if (!_staff) return;

    if (req.method === 'PATCH') {
      // 2026-07-25 audit fix: pass the guardManager staff object through instead
      // of re-authenticating inside handlePatch.
      return handlePatch(req, res, id, _staff);
    } else {
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' }
      });
    }

  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}

async function handleGet(req, res, venueId) {
  try {
    // ONE ROUND TRIP, NOT SIX (2026-09-22).
    //
    // These six reads ran one after another, each waiting for the last,
    // though only the venue decides whether the rest are shown and none of
    // them needs another's result. Measured from outside: 1.0-2.0s for one
    // request and 2.4-3.1s with a dozen in flight. The World Hub renders
    // /hub/commander/venues/[id] from this response on the server with a 4s
    // budget, so a crawler reading the venue directory - 50 venue links in a
    // burst, which is exactly what Googlebot does - pushed one page in five
    // over the budget and got a 503 (10 of 50 in the 2026-09-22 crawl).
    //
    // All six now go out together. A missing venue still costs five small
    // reads that are thrown away; that is rare, and cheaper than making every
    // real venue wait for the slowest chain.
    const supabase = getSupabase();
    // "Today" begins at the VENUE's midnight. Its zone is on the venue row,
    // which is read in this same batch, so the query takes a coarse bound a
    // day early and the exact cut happens below (it was the server's
    // midnight: UTC on Vercel, 6 PM the previous evening in Central).
    const coarseStart = new Date(Date.now() - 36 * 60 * 60 * 1000);

    const liveFreshCutoffIso = buildLiveFreshCutoffIso();
    const [venueRead, gamesRead, waitlistRead, settingsRead, tournamentsRead, promotionsRead] = await Promise.all([
      supabase
        .from('poker_venues')
        .select('*')
        .eq('id', venueId)
        .maybeSingle(),
      // Current running games
      supabase
        .from('commander_games')
        .select('*')
        .eq('venue_id', venueId)
        .in('status', ['waiting', 'running'])
        .gte('created_at', liveFreshCutoffIso)
        .order('created_at', { ascending: false })
        .limit(100),
      // Waitlist entries, summarised by game type and stakes below
      supabase
        .from('commander_waitlist')
        .select('game_type, stakes, id, created_at')
        .eq('venue_id', venueId)
        .in('status', ['waiting', 'called'])
        .gte('created_at', liveFreshCutoffIso)
        .order('created_at', { ascending: false })
        .limit(1000),
      // Public venue settings (comp rate, room open, house rules, display prefs).
      // commander_venue_settings SELECT is public.
      supabase
        .from('commander_venue_settings')
        .select('venue_id, auto_comp_rate, room_open, venue_type, show_player_names_on_display, house_rules, default_game_type, default_stakes, max_tables, hard_stop_enabled, hard_stop_time, club_logo_url')
        .eq('venue_id', venueId)
        .maybeSingle(),
      // Today's + upcoming tournaments (sanitized public fields only).
      supabase
        .from('commander_tournaments')
        .select('id, name, description, tournament_type, variant, buyin_amount, buyin_fee, starting_chips, scheduled_start, registration_opens, late_registration_levels, guaranteed_pool, max_entries, current_entries, players_remaining, status, settings')
        .eq('venue_id', venueId)
        .or('broadcast_to_smarter.is.null,broadcast_to_smarter.eq.true')
        .is('settings->>test_batch', null)
        .in('status', ['scheduled', 'registration', 'running', 'paused', 'final_table'])
        .gte('scheduled_start', coarseStart.toISOString())
        .order('scheduled_start', { ascending: true })
        .limit(50),
      // Active promotions (sanitized public fields only).
      supabase
        .from('commander_promotions')
        .select('id, name, description, promotion_type, prize_type, prize_value, prize_description, start_date, end_date, days_of_week, start_time, end_time, is_recurring, image_url, is_featured, status, is_active')
        .eq('venue_id', venueId)
        .eq('status', 'active')
        .order('is_featured', { ascending: false })
        .limit(50),
    ]);

    // A failed lookup is not a missing venue. The World Hub renders
    // /hub/commander/venues/[id] from this response on the server, so a 404
    // here asks Google to drop a real poker room from the index. Only a clean
    // read that found nothing gets to say 404; a broken read says 503 and
    // names when to come back. See src/lib/commander/publicLookup.js.
    const venue = venueRead.data;
    const outcome = lookupOutcome({ error: venueRead.error, record: venue, noun: 'Venue' });
    if (sendLookupFailure(res, outcome)) return;
    if (!isPublicVenueRow(venue)) {
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Venue Not Found' }
      });
    }

    const freshCutoffMs = Date.now() - 24 * 60 * 60 * 1000;
    const currentGames = (gamesRead.data || []).filter((g) => {
      if (!g?.created_at) return true;
      const ms = Date.parse(g.created_at);
      return !Number.isFinite(ms) || ms >= freshCutoffMs;
    });
    const waitlists = (waitlistRead.data || []).filter((w) => {
      if (!w?.created_at) return true;
      const ms = Date.parse(w.created_at);
      return !Number.isFinite(ms) || ms >= freshCutoffMs;
    });
    const rawSettings = settingsRead.data;
    const hardStopAllowed = canVenueUseHardStop(venue?.commander_tier);
    const settings = rawSettings
      ? (hardStopAllowed ? rawSettings : maskHardStopFields(rawSettings))
      : null;
    const tz = venueTimeZone(venue);
    const nowDate = new Date();
    const venueDayStart = Date.parse(businessDayStartISO(nowDate, tz));
    const venueTodayKey = businessDateKey(nowDate, tz);
    const todaysTournaments = (tournamentsRead.data || [])
      .filter((t) => (
        isPublicTournamentRow(t)
        && (!t.scheduled_start || Date.parse(t.scheduled_start) >= venueDayStart)
      ))
      .map(stripTournamentInternalFields);
    const activePromotions = (promotionsRead.data || []).filter((p) => {
      if (p.is_active === false) return false;
      if (p.start_date && String(p.start_date).slice(0, 10) > venueTodayKey) return false;
      if (p.end_date && String(p.end_date).slice(0, 10) < venueTodayKey) return false;
      return true;
    });

    // Group waitlists by game type and stakes
    const waitlistSummary = {};
    (waitlists || []).forEach(entry => {
      const key = `${entry.game_type}-${entry.stakes}`;
      if (!waitlistSummary[key]) {
        waitlistSummary[key] = {
          game_type: entry.game_type,
          stakes: entry.stakes,
          count: 0
        };
      }
      waitlistSummary[key].count++;
    });

    return res.status(200).json({
      success: true,
      data: {
        // 2026-12-08: public projections, not whole rows. The venue row held
        // the owner's account id; a game row held the dealer's staff id.
        venue: publicVenueRow(venue),
        settings: settings || null,
        currentGames: (currentGames || []).map(publicGameRow),
        waitlists: Object.values(waitlistSummary || {}),
        todaysTournaments: todaysTournaments || [],
        activePromotions: activePromotions || []
      }
    });
  } catch (error) {
    console.warn('Commander venue GET error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' }
    });
  }
}

async function handlePatch(req, res, venueId, staff) {
  try {
    // 2026-07-25 audit fix: staff comes from guardManager in the handler - the
    // old re-auth looked up commander_staff by sessionData.id, which is
    // undefined for owner sessions.
    if (!staff) {
      return res.status(401).json({
        success: false,
        error: { code: 'AUTH_REQUIRED', message: 'Staff Authentication Required' }
      });
    }

    // Verify staff belongs to this venue and has manager role
    if (String(staff.venue_id) !== String(venueId)) {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'Not Authorized For This Venue' }
      });
    }

    if (!['owner', 'manager'].includes(staff.role)) {
      return res.status(403).json({
        success: false,
        error: { code: 'FORBIDDEN', message: 'Manager Role Required' }
      });
    }

    const allowedFields = [
      'waitlist_settings',
      'tournament_settings',
      'auto_text_enabled',
      'staff_pin_required',
      'hours',
      'hours_weekday',
      'hours_weekend',
      'about',
      'tagline',
      'phone',
      'website',
      'games_offered',
      'stakes_cash',
      'poker_tables',
    ];

    const hoursErr = validateVenueProfileHours(req.body);
    if (hoursErr) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: hoursErr }
      });
    }

    const updates = {};
    for (const field of allowedFields) {
      if (req.body[field] === undefined) continue;
      const val = req.body[field];
      if (field === 'poker_tables') {
        if (val === null || val === '') {
          updates[field] = null;
        } else {
          const parsed = parseInt(String(val), 10);
          if (!Number.isInteger(parsed) || parsed < 0 || parsed > 500) {
            return res.status(400).json({
              success: false,
              error: { code: 'VALIDATION_ERROR', message: 'Poker Tables Must Be Between 0 And 500' }
            });
          }
          updates[field] = parsed;
        }
      } else if (field === 'games_offered' || field === 'stakes_cash') {
        if (Array.isArray(val)) {
          updates[field] = val.map((item) => String(item || '').trim()).filter(Boolean).slice(0, 30);
        } else if (typeof val === 'string') {
          updates[field] = val.split(',').map((item) => item.trim()).filter(Boolean).slice(0, 30);
        } else if (val === null) {
          updates[field] = [];
        }
      } else if (field === 'tagline') {
        updates[field] = typeof val === 'string' ? (val.trim().slice(0, 160) || null) : null;
      } else if (field === 'about') {
        updates[field] = typeof val === 'string' ? (val.trim().slice(0, 2000) || null) : null;
      } else if (field === 'website') {
        if (val === null || val === '') {
          updates.website = '';
        } else if (typeof val === 'string') {
          const trimmedUrl = val.trim();
          if (trimmedUrl && !/^https?:\/\//i.test(trimmedUrl)) {
            return res.status(400).json({
              success: false,
              error: { code: 'VALIDATION_ERROR', message: 'Website Must Start With http:// Or https://' }
            });
          }
          updates.website = trimmedUrl;
        }
      } else if (typeof val === 'string' && ['hours', 'hours_weekday', 'hours_weekend', 'phone'].includes(field)) {
        updates[field] = val.trim();
      } else {
        updates[field] = val;
      }
    }

    if (Object.keys(updates || {}).length === 0) {
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'No Valid Fields To Update' }
      });
    }

    const { data, error } = await getSupabase()
      .from('poker_venues')
      .update(updates)
      .eq('id', venueId)
      .select()
      .maybeSingle();

    if (error) {
      console.warn('Commander venue PATCH error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Update Venue' }
      });
    }

    await mirrorVenueProfileToSocialPage(getSupabase(), venueId, {
      ...updates,
      ...(updates.about !== undefined || updates.tagline !== undefined
        ? { about: data?.about ?? null, tagline: data?.tagline ?? null }
        : {}),
    }).catch(() => {});

    return res.status(200).json({
      success: true,
      data: { venue: data }
    });
  } catch (error) {
      try { reportApiError(error, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('Commander venue PATCH error:', error);
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' }
    });
  }
}
