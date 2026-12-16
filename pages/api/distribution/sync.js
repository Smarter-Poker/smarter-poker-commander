/**
 * Atomic Venue & Social Page Distribution Sync API
 * POST /api/commander/distribution/sync
 *
 * Atomically ensures `poker_venues.commander_enabled = true` and provisions or
 * updates a canonical `social_pages` row with a clean URL-safe slug if missing
 * (never overwriting an existing custom slug unless `force_slug_update: true`).
 *
 * Auth: MANAGER (`guardManager` + venue scoping)
 */
import { createClient } from '../../../src/lib/supabaseServerClient';
import { guardManager } from '../../../src/lib/commander/auth';
import { denyCrossVenue } from '../../../src/lib/commander/venueScope';
import { applyRateLimit, LIMITS } from '../../../src/lib/apiRateLimit';
import { reportApiError } from '../../../src/lib/apiErrorHandler';
import { logAction } from '../../../src/lib/commander/audit';
import { createServerTimer } from '../../../src/lib/commander/concurrencyAndSchema';
import { requireServiceRoleKey } from '../../../src/lib/commander/serviceRoleKey';
import { isPublicTournamentRow } from '../../../src/lib/commander/publicVisibility';
import {
  ensureVenueSocialPage,
  isReservedOrUnsafeSocialSlug,
  buildCanonicalSocialPagePath,
} from '../../../src/lib/commander/clubAccountLink';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://kuklfnapbkmacvwxktbh.supabase.co';
    const key = requireServiceRoleKey('distribution/sync');
    _supabase = createClient(url, key);
  }
  return _supabase;
}

/**
 * Generate a clean, URL-safe canonical slug for a poker room.
 */
export function generateCanonicalSlug(venueName, venueId = null) {
  const base = String(venueName || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);

  if (base) return base;
  if (venueId !== null && venueId !== undefined && String(venueId).trim()) {
    return `poker-club-${String(venueId).replace(/[^a-z0-9]/gi, '').toLowerCase()}`;
  }
  return 'poker-club';
}

// Auth: MANAGER - requires owner/manager/admin staff session
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  const timer = createServerTimer(res);

  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', ['POST']);
      timer.flush();
      return res.status(405).json({
        success: false,
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Method Not Allowed' },
      });
    }

    if (!applyRateLimit(req, res, LIMITS.write)) return;

    const staff = await guardManager(req, res);
    if (!staff) return;

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const targetVenueId = body.venue_id ?? staff.venue_id;
    const venueId = Number(targetVenueId);
    if (!Number.isInteger(venueId) || venueId <= 0) {
      timer.flush();
      return res.status(400).json({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Valid Venue Context Is Required' },
      });
    }

    if (denyCrossVenue(res, staff, { venue_id: venueId }, 'Venue')) return;

    const forceSlugUpdate = body.force_slug_update === true;
    const rawCustomSlug = typeof body.custom_slug === 'string' ? body.custom_slug.trim() : '';
    let requestedSlug = null;
    if (rawCustomSlug) {
      const normalizedCustom = generateCanonicalSlug(rawCustomSlug, venueId);
      if (isReservedOrUnsafeSocialSlug(rawCustomSlug.toLowerCase()) || isReservedOrUnsafeSocialSlug(normalizedCustom)) {
        timer.flush();
        return res.status(400).json({
          success: false,
          error: {
            code: 'VALIDATION_ERROR',
            message: 'That Custom Slug Is Reserved Or Invalid. Please Choose Another Slug.',
          },
        });
      }
      requestedSlug = normalizedCustom;
    }

    const supabase = getSupabase();

    const { data: venue, error: venueErr } = await supabase
      .from('poker_venues')
      .select('id, name, city, state, country, website, phone, logo_url, cover_photo_url, about, tagline, hours, has_tournaments, slug, commander_enabled, commander_activated_at, claimed_by, social_hub_page_id, social_hub_page_url')
      .eq('id', venueId)
      .maybeSingle();

    if (venueErr) {
      console.error('[distribution/sync] Venue lookup error:', venueErr.message || venueErr);
      timer.flush();
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Load Venue Record' },
      });
    }

    if (!venue) {
      timer.flush();
      return res.status(404).json({
        success: false,
        error: { code: 'NOT_FOUND', message: 'Venue Not Found' },
      });
    }

    const nowIso = new Date().toISOString();
    let resolvedLogoUrl = venue.logo_url || null;
    if (!resolvedLogoUrl) {
      const { data: settingsLogoRow, error: settingsLogoErr } = await supabase
        .from('commander_venue_settings')
        .select('club_logo_url')
        .eq('venue_id', venueId)
        .maybeSingle();
      if (settingsLogoErr) {
        console.warn('[distribution/sync] Settings logo lookup warning:', settingsLogoErr.message || settingsLogoErr);
      } else if (settingsLogoRow?.club_logo_url) {
        resolvedLogoUrl = settingsLogoRow.club_logo_url;
      }
    }
    let hasBroadcastTournaments = Boolean(venue.has_tournaments);
    if (!hasBroadcastTournaments) {
      const { data: tourneyProbe, error: tourneyProbeErr } = await supabase
        .from('commander_tournaments')
        .select('id, settings')
        .eq('venue_id', venueId)
        .or('broadcast_to_smarter.is.null,broadcast_to_smarter.eq.true')
        .is('settings->>test_batch', null)
        .neq('status', 'cancelled')
        .limit(20);
      if (tourneyProbeErr) {
        console.warn('[distribution/sync] Tournament probe warning:', tourneyProbeErr.message || tourneyProbeErr);
      } else if (Array.isArray(tourneyProbe) && tourneyProbe.some((t) => isPublicTournamentRow(t))) {
        hasBroadcastTournaments = true;
      }
    }
    const resolvedDescription = (venue.about || venue.tagline || '').trim() || null;
    // Only ever pass a verified auth.users UUID (NEVER commander_staff.id -> FK 23503 crash)
    const candidateOwner = venue.claimed_by || staff.user_id || staff.linked_user_id || null;
    const resolvedOwnerId = candidateOwner && UUID_RE.test(String(candidateOwner).trim())
      ? String(candidateOwner).trim()
      : null;

    const ensureRes = await ensureVenueSocialPage(supabase, {
      venueId,
      venueName: venue.name || `Poker Club ${venueId}`,
      ownerUserId: resolvedOwnerId,
      preferredSlug: requestedSlug,
      city: venue.city || null,
      state: venue.state || null,
      country: venue.country || 'US',
      phone: venue.phone || null,
      website: venue.website || null,
      logoUrl: resolvedLogoUrl,
      coverUrl: venue.cover_photo_url || null,
      about: resolvedDescription,
    });

    if (!ensureRes?.ok && !ensureRes?.socialPage?.id) {
      console.error('[distribution/sync] Social page ensure error:', ensureRes?.error?.message || ensureRes?.error || ensureRes?.action);
      timer.flush();
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Provision Club Social Page' },
      });
    }

    let socialPage = ensureRes.socialPage;
    let socialAction = ensureRes.action === 'created' ? 'created' : 'unchanged';

    if (socialAction !== 'created' && socialPage?.id) {
      const pageUpdates = { updated_at: nowIso };
      let hasPageUpdate = false;
      if (!socialPage.is_public) {
        pageUpdates.is_public = true;
        hasPageUpdate = true;
      }
      if (typeof venue.name === 'string' && venue.name.trim() && venue.name.trim() !== socialPage.name) {
        pageUpdates.name = venue.name.trim();
        hasPageUpdate = true;
      }
      if (resolvedLogoUrl) { pageUpdates.avatar_url = resolvedLogoUrl; hasPageUpdate = true; }
      if (venue.cover_photo_url) { pageUpdates.cover_url = venue.cover_photo_url; hasPageUpdate = true; }
      if (resolvedDescription) { pageUpdates.description = resolvedDescription; hasPageUpdate = true; }
      if (venue.phone) { pageUpdates.phone = venue.phone; hasPageUpdate = true; }
      if (venue.website) { pageUpdates.website = venue.website; hasPageUpdate = true; }
      if (venue.city) { pageUpdates.location_city = venue.city; hasPageUpdate = true; }
      if (venue.state) { pageUpdates.location_state = venue.state; hasPageUpdate = true; }

      let nextSlug = null;
      if (forceSlugUpdate && requestedSlug && requestedSlug !== socialPage.slug) {
        nextSlug = requestedSlug;
      } else if (!socialPage.slug) {
        const fallbackSlug = requestedSlug || generateCanonicalSlug(venue.name, venueId);
        nextSlug = isReservedOrUnsafeSocialSlug(fallbackSlug) ? `${fallbackSlug}-${venueId}` : fallbackSlug;
      }

      if (nextSlug) {
        const { data: conflictPage, error: conflictErr } = await supabase
          .from('social_pages')
          .select('id, linked_venue_id')
          .eq('slug', nextSlug)
          .maybeSingle();

        if (conflictErr) {
          console.warn('[distribution/sync] Slug check warning:', conflictErr.message || conflictErr);
        } else if (conflictPage && String(conflictPage.id) !== String(socialPage.id) && String(conflictPage.linked_venue_id || '') !== String(venueId)) {
          nextSlug = `${nextSlug}-${venueId}`;
        }
        pageUpdates.slug = nextSlug;
        hasPageUpdate = true;
      }

      if (hasPageUpdate) {
        const { data: updatedPage, error: updPageErr } = await supabase
          .from('social_pages')
          .update(pageUpdates)
          .eq('id', socialPage.id)
          .select('id, name, slug, page_type, is_public, follower_count, linked_venue_id')
          .maybeSingle();

        if (updPageErr) {
          console.error('[distribution/sync] Social page update error:', updPageErr.message || updPageErr);
          timer.flush();
          return res.status(500).json({
            success: false,
            error: { code: 'DATABASE_ERROR', message: 'Failed To Update Club Social Page' },
          });
        }
        socialPage = updatedPage || { ...socialPage, ...pageUpdates };
        socialAction = 'updated';
      }
    }

    const finalSlug = socialPage?.slug || requestedSlug || generateCanonicalSlug(venue.name, venueId);
    const socialHubUrl = buildCanonicalSocialPagePath(socialPage) || `/hub/social-pages/${encodeURIComponent(finalSlug)}`;

    // Atomically ensure poker_venues.commander_enabled = true & link canonical social page
    const venueUpdates = {
      commander_enabled: true,
      social_hub_page_url: socialHubUrl,
      ...(socialPage?.id ? { social_hub_page_id: socialPage.id } : {}),
      ...(!venue.commander_activated_at ? { commander_activated_at: nowIso } : {}),
      ...((!venue.slug || isReservedOrUnsafeSocialSlug(venue.slug)) ? { slug: finalSlug } : {}),
      ...(!venue.logo_url && resolvedLogoUrl ? { logo_url: resolvedLogoUrl, profile_photo_url: resolvedLogoUrl } : {}),
      ...(!venue.has_tournaments && hasBroadcastTournaments ? { has_tournaments: true } : {}),
    };

    const { data: updatedVenue, error: venueUpdErr } = await supabase
      .from('poker_venues')
      .update(venueUpdates)
      .eq('id', venueId)
      .select('id, name, slug, commander_enabled, social_hub_page_id, social_hub_page_url')
      .maybeSingle();

    if (venueUpdErr) {
      console.error('[distribution/sync] Venue update error:', venueUpdErr.message || venueUpdErr);
      timer.flush();
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Sync Venue Distribution Status' },
      });
    }

    try {
      await logAction({ action: 'distribution_sync', category: 'settings' }, {
        venueId,
        staffId: staff.id,
        targetType: 'poker_venues',
        targetId: String(venueId),
        targetName: venue.name || `Venue ${venueId}`,
        metadata: {
          social_action: socialAction,
          slug: finalSlug,
          commander_enabled: true,
        },
        req,
      });
    } catch { /* audit non-blocking */ }

    timer.flush();
    return res.status(200).json({
      success: true,
      data: {
        venue: updatedVenue || { ...venue, ...venueUpdates },
        social_page: socialPage,
        social_action: socialAction,
        canonical_slug: finalSlug,
        poker_near_me_url: `/hub/venues/${venueId}`,
        social_page_url: socialHubUrl,
        embed_url: `https://smarter.poker/embed/club/${finalSlug}`,
      },
      message: 'Venue Distribution & Club Social Page Synced',
    });
  } catch (err) {
    try { reportApiError(err, req); } catch (_loggingErr) { console.warn('[distribution/sync] Error reporting failed:', _loggingErr?.message || _loggingErr); }
    timer.flush();
    return res.status(500).json({
      success: false,
      error: { code: 'INTERNAL_ERROR', message: 'Internal Server Error' },
    });
  }
}
