/**
 * Commander Venues API - GET /api/commander/venues
 * Lists venues with live game counts, waitlist data, and filter support
 * Reference: API_REFERENCE.md - Venues section
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { publicVenueRow } from '../../../src/lib/commander/publicVenue';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { readAllPages } from '../../../src/lib/commander/pagedRead';

let _supabase = null;
function getSupabase() {
    if (!_supabase) {
        const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
        const key = requireServiceRoleKey('venues/index');
        _supabase = createClient(url, key);
    }
    return _supabase;
}
/** Escape SQL LIKE wildcards */
function escapeIlike(s) { return (s || '').replace(/[%_\\]/g, c => '\\' + c); }

// Haversine formula for distance calculation (km)
function calculateDistance(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

// Auth: PUBLIC - Public venue directory with live game and waitlist counts.
export default async function handler(req, res) {
  try {
    res.setHeader('Cache-Control', 'public, s-maxage=15, stale-while-revalidate=30');
    if (!applyRateLimit(req, res, LIMITS.read)) return;

    if (req.method !== 'GET') {
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' }
      });
    }

    try {
      const {
        filter,
        commander_enabled,
        state,
        city,
        lat,
        lng,
        radius = 100,
        limit = 50
      } = req.query;

      let query = getSupabase()
        .from('poker_venues')
        .select('*')
        .eq('is_active', true)
        .or('is_suppressed.is.null,is_suppressed.eq.false')
        .is('canonical_venue_id', null)
        .order('trust_score', { ascending: false })
        .limit(Math.min(parseInt(limit) || 50, 500));

      // Only filter by commander_enabled if explicitly set to 'true'
      if (commander_enabled === 'true') {
        query = query.eq('commander_enabled', true);
      }

      if (state) {
        query = query.eq('state', state.toUpperCase());
      }

      if (city) {
        query = query.ilike('city', `%${escapeIlike(city)}%`);
      }

      const { data, error } = await query;

      if (error) {
        console.warn('Commander venues query error:', error);
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Fetch Venues' }
        });
      }

      let venues = data || [];
      const venueIds = venues.map((v) => v.id).filter((id) => id != null);
      const liveFreshCutoffIso = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

      // Fetch active games for matched venues via paged read so >1,000 rows never truncate venues
      let activeGames = [];
      if (venueIds.length > 0) {
        try {
          const { rows: gamesData } = await readAllPages(
            () => getSupabase()
              .from('commander_games')
              .select('id, venue_id, game_type, stakes, status')
              .in('venue_id', venueIds)
              .in('status', ['running', 'waiting'])
              .gte('created_at', liveFreshCutoffIso),
            { maxRows: 50000 }
          );
          activeGames = gamesData || [];
        } catch (activeGamesErr) {
          console.error('[venues] active games lookup error:', activeGamesErr?.message || activeGamesErr);
        }
      }

      // Fetch waitlist counts for matched venues via paged read so >1,000 rows never truncate venues
      let waitlistEntries = [];
      if (venueIds.length > 0) {
        try {
          const { rows: wlData } = await readAllPages(
            () => getSupabase()
              .from('commander_waitlist')
              .select('id, venue_id')
              .in('venue_id', venueIds)
              .in('status', ['waiting', 'called'])
              .gte('created_at', liveFreshCutoffIso),
            { maxRows: 50000 }
          );
          waitlistEntries = wlData || [];
        } catch (waitlistErr) {
          console.error('[venues] waitlist lookup error:', waitlistErr?.message || waitlistErr);
        }
      }

      // Build lookup maps
      const gamesByVenue = {};
      (activeGames || []).forEach(game => {
        const vid = game.venue_id;
        if (!gamesByVenue[vid]) gamesByVenue[vid] = [];
        gamesByVenue[vid].push(game);
      });

      const waitlistByVenue = {};
      (waitlistEntries || []).forEach(entry => {
        waitlistByVenue[entry.venue_id] = (waitlistByVenue[entry.venue_id] || 0) + 1;
      });

      // Enrich venues with computed fields
      let enrichedVenues = venues.map(venue => {
        const venueGames = gamesByVenue[venue.id] || [];
        const runningGames = venueGames.filter(g => g.status === 'running');
        const stakes = [...new Set(venueGames.map(g => g.stakes).filter(Boolean))];

        return {
          // 2026-12-08: the public projection, not the whole row (see
          // src/lib/commander/publicVenue.js). `select('*')` shipped the
          // owner's account id and the room's internal settings to anyone.
          ...publicVenueRow(venue),
          active_games: runningGames.length,
          waitlist_count: waitlistByVenue[venue.id] || 0,
          stakes_spread: stakes,
          rating: venue.trust_score ? parseFloat(venue.trust_score) : null
        };
      });

      // Apply filter param
      if (filter === 'live') {
        enrichedVenues = enrichedVenues.filter(v => v.active_games > 0);
      }

      // GPS-based distance calculation and filtering
      if (lat && lng) {
        const userLat = parseFloat(lat);
        const userLng = parseFloat(lng);
        const maxRadius = parseFloat(radius);

        // Skip geo-filtering if coordinates are invalid
        if (isNaN(userLat) || isNaN(userLng)) {
          // Continue without geo-filtering
        } else {
        enrichedVenues = enrichedVenues.map(venue => {
          const vLat = venue.latitude || venue.lat;
          const vLng = venue.longitude || venue.lng;
          if (vLat && vLng) {
            const distance = calculateDistance(userLat, userLng, parseFloat(vLat), parseFloat(vLng));
            return {
              ...venue,
              distance_km: Math.round(distance * 10) / 10,
              distance_mi: Math.round(distance * 0.621371 * 10) / 10
            };
          }
          return venue;
        });

        // Filter by radius
        enrichedVenues = enrichedVenues.filter(v => !v.distance_km || v.distance_km <= (isNaN(maxRadius) ? 100 : maxRadius));
        }
      }

      // Sort nearby by distance
      if (filter === 'nearby' || (lat && lng)) {
        enrichedVenues.sort((a, b) => (a.distance_km || 999) - (b.distance_km || 999));
      }

      return res.status(200).json({
        success: true,
        data: {
          venues: enrichedVenues,
          total: enrichedVenues.length
        }
      });
    } catch (error) {
      console.warn('Commander venues API error:', error);
      return res.status(500).json({
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' }
      });
    }

  } catch (err) {
      try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[App] Handled exception:', _loggingErr?.message || _loggingErr); }
    console.warn('[API Error]', err);
    if (!res.headersSent) return res.status(500).json({ success: false, error: 'Internal Server Error' });
  }
}
