/**
 * Self-Serve Distribution & Visibility Health API
 * GET /api/commander/distribution/health
 *
 * Inspects a venue's live `poker_venues` record, linked `social_pages` Club Page,
 * active live floor snapshot, and builds canonical Poker Near Me + Club Page
 * links plus ready-to-copy embed widget HTML.
 *
 * Auth: STAFF (`guardStaff` + venue scoping)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardStaff } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { createServerTimer } from '../../../src/lib/commander/concurrencyAndSchema';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import {
  isPublicTournamentRow,
  liveFreshCutoffIso as computeLiveFreshCutoffIso,
} from '../../../src/lib/commander/publicVisibility';
import {
  buildPnmVenueUrl,
  buildPnmWaitlistUrl,
  buildPnmCalendarFeedUrl,
} from '../../../src/lib/commander/publicEmbedUrls';
import { businessDateKey, venueTimeZone } from '../../../src/lib/commander/businessDate';

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('distribution/health');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

export function buildEmbedWidgetHtml(slug, venueName = 'Poker Room') {
  const safeSlug = String(slug || '').replace(/[^a-z0-9-]/gi, '').toLowerCase();
  const safeTitle = String(venueName || 'Poker Room').replace(/["<>]/g, '');
  if (!safeSlug) return '';
  return `<iframe src="https://smarter.poker/embed/club/${safeSlug}" title="${safeTitle} Live Floor & Waitlist" width="100%" height="640" style="border:0;border-radius:16px;overflow:hidden;" loading="lazy"></iframe>`;
}

export function evaluateDistributionHealth({ venue, socialPage, activeGamesCount = 0, waitlistCount = 0 }) {
  const lat = Number(venue?.latitude ?? venue?.lat);
  const lng = Number(venue?.longitude ?? venue?.lng);
  const hasCoordinates = Number.isFinite(lat) && Number.isFinite(lng) && (lat !== 0 || lng !== 0);
  const commanderEnabled = Boolean(venue?.commander_enabled);
  const hasSocialPage = Boolean(socialPage?.id);
  const socialSlug = String(socialPage?.slug || venue?.slug || '').trim();
  const hasCanonicalSlug = Boolean(socialSlug);
  const socialPagePublic = Boolean(socialPage?.is_public);
  const hasActiveFloor = activeGamesCount > 0 || waitlistCount > 0;

  const checks = [
    { key: 'commander_enabled', label: 'Commander Enabled On Poker Near Me', passed: commanderEnabled, weight: 30, action_url: '/commander/settings#room-profile', action_label: 'Review Settings' },
    { key: 'has_coordinates', label: 'GPS Coordinates Verified', passed: hasCoordinates, weight: 20, action_url: '/commander/settings#room-profile', action_label: 'Add Address' },
    { key: 'has_social_page', label: 'Club Social Page Provisioned', passed: hasSocialPage, weight: 25, action_url: null, action_label: 'Sync Now' },
    { key: 'social_page_public', label: 'Club Social Page Public', passed: hasSocialPage && socialPagePublic, weight: 15, action_url: null, action_label: 'Sync Now' },
    { key: 'has_canonical_slug', label: 'Canonical Club Page URL Slug', passed: hasCanonicalSlug, weight: 10, action_url: null, action_label: 'Sync Now' },
  ];

  const hasHours = Boolean(
    (typeof venue?.hours === 'string' && venue.hours.trim())
    || (typeof venue?.hours_weekday === 'string' && venue.hours_weekday.trim())
    || (typeof venue?.hours_weekend === 'string' && venue.hours_weekend.trim())
  );
  const hasAbout = Boolean(
    (typeof venue?.about === 'string' && venue.about.trim())
    || (typeof venue?.tagline === 'string' && venue.tagline.trim())
  );
  const hasGamesOrStakes = Boolean(
    (Array.isArray(venue?.games_offered) && venue.games_offered.length > 0)
    || (Array.isArray(venue?.stakes_cash) && venue.stakes_cash.length > 0)
  );
  const completenessItems = [
    { key: 'logo', label: 'Room Logo', filled: Boolean(venue?.logo_url), action_url: '/commander/settings#room-profile' },
    { key: 'hours', label: 'Operating Hours', filled: hasHours, action_url: '/commander/settings#room-profile' },
    { key: 'about', label: 'Room Bio / Tagline', filled: hasAbout, action_url: '/commander/settings#room-profile' },
    { key: 'phone', label: 'Room Phone', filled: Boolean(typeof venue?.phone === 'string' && venue.phone.trim()), action_url: '/commander/settings#room-profile' },
    { key: 'website', label: 'Room Website', filled: Boolean(typeof venue?.website === 'string' && venue.website.trim()), action_url: '/commander/settings#room-profile' },
    { key: 'games', label: 'Games & Stakes', filled: hasGamesOrStakes, action_url: '/commander/settings#room-profile' },
  ];
  const filledCount = completenessItems.filter((item) => item.filled).length;
  const directoryCompleteness = {
    score: Math.round((filledCount / completenessItems.length) * 100),
    filled: filledCount,
    total: completenessItems.length,
    items: completenessItems,
  };

  const score = checks.reduce((sum, c) => sum + (c.passed ? c.weight : 0), 0);
  const status = score >= 90 ? 'healthy' : score >= 50 ? 'needs_attention' : 'not_synced';

  return {
    score,
    status,
    checks,
    directory_completeness: directoryCompleteness,
    has_coordinates: hasCoordinates,
    has_active_floor: hasActiveFloor,
    canonical_slug: socialSlug || null,
    poker_near_me_url: venue?.id ? `/hub/venues/${venue.id}` : null,
    social_page_url: socialSlug ? `/hub/social-pages/${socialSlug}` : null,
    embed_url: socialSlug ? `https://smarter.poker/embed/club/${socialSlug}` : null,
    embed_html: socialSlug ? buildEmbedWidgetHtml(socialSlug, venue?.name) : '',
  };
}

// Auth: STAFF - requires valid staff session
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  const timer = createServerTimer(res);

  try {
    if (req.method !== 'GET') {
      res.setHeader('Allow', ['GET']);
      timer.flush();
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.read)) return;

    const staff = await guardStaff(req, res);
    if (!staff) return;

    const requestedVenueId = req.query?.venue_id ?? staff.venue_id;
    const venueId = Number(requestedVenueId);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      timer.flush();
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Venue Context Is Required' },
      });
    }

    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

    const supabase = getSupabase();

    const liveFreshCutoffIso = computeLiveFreshCutoffIso();
    const [venueRes, socialRes, gamesRes, tablesRes, waitlistRes, tournamentsRes, promosRes, highHandsRes, templatesRes] = await timer.time('db', () =>
      Promise.all([
        supabase
          .from('poker_venues')
          .select('id, name, city, state, timezone, venue_type, commander_enabled, lat, latitude, lng, longitude, slug, logo_url, hours, hours_weekday, hours_weekend, about, tagline, phone, website, games_offered, stakes_cash, poker_tables, has_tournaments, follower_count, social_hub_page_id, social_hub_page_url')
          .eq('id', venueId)
          .maybeSingle(),
        supabase
          .from('social_pages')
          .select('id, name, slug, is_public, is_verified, follower_count, post_count, linked_venue_id, updated_at')
          .eq('linked_venue_id', String(venueId))
          .limit(1),
        supabase
          .from('commander_games')
          .select('id, game_type, stakes, current_players, max_players, status')
          .eq('venue_id', venueId)
          .in('status', ['running', 'waiting'])
          .gte('created_at', liveFreshCutoffIso)
          .limit(100),
        supabase
          .from('commander_tables')
          .select('id, table_number, status')
          .eq('venue_id', venueId)
          .limit(200),
        supabase
          .from('commander_waitlist')
          .select('id, status')
          .eq('venue_id', venueId)
          .in('status', ['waiting', 'called'])
          .gte('created_at', liveFreshCutoffIso)
          .limit(500),
        supabase
          .from('commander_tournaments')
          .select('id, status, scheduled_start, settings')
          .eq('venue_id', venueId)
          .or('broadcast_to_smarter.is.null,broadcast_to_smarter.eq.true')
          .is('settings->>test_batch', null)
          .in('status', ['scheduled', 'registration', 'running', 'paused', 'final_table'])
          .limit(200),
        supabase
          .from('commander_promotions')
          .select('id, status, start_date, end_date')
          .eq('venue_id', venueId)
          .eq('is_active', true)
          .limit(100),
        supabase
          .from('commander_high_hands')
          .select('id, status')
          .eq('venue_id', venueId)
          .in('status', ['pending', 'verified'])
          .limit(50),
        supabase
          .from('commander_tournament_templates')
          .select('id')
          .eq('venue_id', venueId)
          .limit(100),
      ])
    );

    if (venueRes.error) {
      console.error('[distribution/health] Venue lookup error:', venueRes.error.message || venueRes.error);
      timer.flush();
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Load Venue Record' },
      });
    }

    if (!venueRes.data) {
      timer.flush();
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Venue Not Found' },
      });
    }

    if (socialRes.error) console.warn('[distribution/health] Social page lookup warning:', socialRes.error.message || socialRes.error);
    if (gamesRes.error) console.warn('[distribution/health] Games lookup warning:', gamesRes.error.message || gamesRes.error);
    if (tablesRes.error) console.warn('[distribution/health] Tables lookup warning:', tablesRes.error.message || tablesRes.error);
    if (waitlistRes.error) console.warn('[distribution/health] Waitlist lookup warning:', waitlistRes.error.message || waitlistRes.error);
    if (tournamentsRes.error) console.warn('[distribution/health] Tournaments lookup warning:', tournamentsRes.error.message || tournamentsRes.error);
    if (promosRes.error) console.warn('[distribution/health] Promotions lookup warning:', promosRes.error.message || promosRes.error);
    if (highHandsRes?.error) console.warn('[distribution/health] High hands lookup warning:', highHandsRes.error.message || highHandsRes.error);
    if (templatesRes?.error) console.warn('[distribution/health] Tournament templates lookup warning:', templatesRes.error.message || templatesRes.error);

    const venue = venueRes.data;
    const socialPage = Array.isArray(socialRes.data) ? (socialRes.data[0] || null) : null;
    const activeGames = Array.isArray(gamesRes.data) ? gamesRes.data : [];
    const tables = Array.isArray(tablesRes.data) ? tablesRes.data : [];
    const activeWaitlist = Array.isArray(waitlistRes.data) ? waitlistRes.data : [];
    const staleCutoffMs = Date.parse(liveFreshCutoffIso);
    const broadcastTournaments = (Array.isArray(tournamentsRes?.data) ? tournamentsRes.data : []).filter((t) => {
      if (!isPublicTournamentRow(t)) return false;
      if (t.status === 'running' || t.status === 'paused' || t.status === 'final_table') return true;
      if (!t.scheduled_start) return true;
      const ms = Date.parse(t.scheduled_start);
      return !Number.isFinite(ms) || ms >= staleCutoffMs;
    });
    const venueToday = businessDateKey(new Date(), venueTimeZone(venue));
    const activePromotions = (Array.isArray(promosRes?.data) ? promosRes.data : []).filter((p) => {
      if (p.status && p.status !== 'active') return false;
      if (p.start_date && String(p.start_date).slice(0, 10) > venueToday) return false;
      if (p.end_date && String(p.end_date).slice(0, 10) < venueToday) return false;
      return true;
    });

    const health = evaluateDistributionHealth({
      venue,
      socialPage,
      activeGamesCount: activeGames.length,
      waitlistCount: activeWaitlist.length,
    });

    const activeHighHands = Array.isArray(highHandsRes?.data) ? highHandsRes.data : [];
    const tournamentTemplates = Array.isArray(templatesRes?.data) ? templatesRes.data : [];
    const pnmWidgetSlug = health.canonical_slug || String(venue.id);
    const pnmWidgetUrl = `https://smarter.poker/embed/poker-venue/${encodeURIComponent(pnmWidgetSlug)}`;
    const safeVenueTitle = String(venue.name || 'Poker Room').replace(/["<>]/g, '');
    const pnmWidgetHtml = `<iframe src="${pnmWidgetUrl}?theme=dark&view=both&limit=6" title="${safeVenueTitle} Live Games & Tournaments" width="100%" height="520" style="border:0;border-radius:12px;" loading="lazy"></iframe>`;

    timer.flush();
    return res.status(200).json({
      success: true,
      data: {
        venue: {
          id: venue.id,
          name: venue.name,
          city: venue.city,
          state: venue.state,
          venue_type: venue.venue_type,
          commander_enabled: Boolean(venue.commander_enabled),
          latitude: venue.latitude ?? venue.lat ?? null,
          longitude: venue.longitude ?? venue.lng ?? null,
          slug: venue.slug || null,
          logo_synced: Boolean(venue.logo_url),
          hours_synced: Boolean(
            (typeof venue.hours === 'string' && venue.hours.trim())
            || (typeof venue.hours_weekday === 'string' && venue.hours_weekday.trim())
            || (typeof venue.hours_weekend === 'string' && venue.hours_weekend.trim())
          ),
          poker_near_me_url: health.poker_near_me_url,
        },
        social_page: socialPage
          ? {
              id: socialPage.id,
              name: socialPage.name,
              slug: socialPage.slug,
              is_public: Boolean(socialPage.is_public),
              is_verified: Boolean(socialPage.is_verified),
              follower_count: Number(socialPage.follower_count) || 0,
              post_count: Number(socialPage.post_count) || 0,
              url: health.social_page_url,
            }
          : null,
        floor: {
          total_tables: tables.length,
          active_tables: tables.filter((t) => t.status === 'in_use').length,
          active_games: activeGames.length,
          waitlist_count: activeWaitlist.length,
          tournaments_broadcast_count: broadcastTournaments.length,
          active_promotions_count: activePromotions.length,
          active_high_hands_count: activeHighHands.length,
          tournament_templates_count: tournamentTemplates.length,
          live: health.has_active_floor,
        },
        health: {
          score: health.score,
          status: health.status,
          checks: health.checks,
          directory_completeness: health.directory_completeness,
        },
        embed: {
          slug: health.canonical_slug,
          url: health.embed_url,
          html: health.embed_html,
          pnm_widget_url: pnmWidgetUrl,
          pnm_widget_html: pnmWidgetHtml,
          pnm_public_url: buildPnmVenueUrl(venue.id, { ref: 'commander_qr' }),
          waitlist_qr_url: buildPnmWaitlistUrl(venue.id, { ref: 'commander_qr' }),
          calendar_feed_url: buildPnmCalendarFeedUrl(venue.id, { webcal: true }),
        },
      },
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[distribution/health] Error reporting failed:', _loggingErr?.message || _loggingErr); }
    timer.flush();
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
    });
  }
}
