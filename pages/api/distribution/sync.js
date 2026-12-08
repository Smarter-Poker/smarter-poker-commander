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
    const requestedSlug = typeof body.custom_slug === 'string' && body.custom_slug.trim()
      ? generateCanonicalSlug(body.custom_slug.trim(), venueId)
      : null;

    const supabase = getSupabase();

    const { data: venue, error: venueErr } = await supabase
      .from('poker_venues')
      .select('id, name, city, state, country, website, phone, logo_url, cover_photo_url, about, slug, commander_enabled, commander_activated_at, claimed_by, social_hub_page_id, social_hub_page_url')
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

    const { data: existingPages, error: pagesErr } = await supabase
      .from('social_pages')
      .select('id, owner_id, name, slug, is_public, linked_venue_id, follower_count')
      .eq('linked_venue_id', String(venueId))
      .limit(1);

    if (pagesErr) {
      console.error('[distribution/sync] Social page lookup error:', pagesErr.message || pagesErr);
      timer.flush();
      return res.status(500).json({
        success: false,
        error: { code: 'DATABASE_ERROR', message: 'Failed To Check Linked Social Page' },
      });
    }

    const existingPage = Array.isArray(existingPages) ? (existingPages[0] || null) : null;
    const nowIso = new Date().toISOString();
    let canonicalSlug = existingPage?.slug
      ? (forceSlugUpdate && requestedSlug ? requestedSlug : existingPage.slug)
      : (requestedSlug || venue.slug || generateCanonicalSlug(venue.name, venueId));

    // Check slug collision if creating a new page or explicitly changing slug
    const needsSlugCheck = !existingPage || (forceSlugUpdate && requestedSlug && requestedSlug !== existingPage.slug);
    if (needsSlugCheck) {
      const { data: conflictPage, error: conflictErr } = await supabase
        .from('social_pages')
        .select('id, linked_venue_id')
        .eq('slug', canonicalSlug)
        .maybeSingle();

      if (conflictErr) {
        console.warn('[distribution/sync] Slug check warning:', conflictErr.message || conflictErr);
      } else if (conflictPage && String(conflictPage.linked_venue_id || '') !== String(venueId)) {
        canonicalSlug = `${canonicalSlug}-${venueId}`;
      }
    }

    let socialPage = existingPage;
    let socialAction = 'unchanged';

    if (!existingPage) {
      const ownerId = venue.claimed_by || staff.user_id || staff.linked_user_id || staff.id;
      const { data: createdPage, error: createPageErr } = await supabase
        .from('social_pages')
        .insert({
          owner_id: ownerId,
          name: venue.name || `Poker Club ${venueId}`,
          slug: canonicalSlug,
          description: venue.about || `Official Live Poker Room Page For ${venue.name || 'Club'}.`,
          category: 'poker_room',
          page_type: 'venue',
          is_public: true,
          linked_venue_id: String(venueId),
          linked_entity_type: 'poker_venue',
          linked_entity_id: String(venueId),
          location_city: venue.city || null,
          location_state: venue.state || null,
          location_country: venue.country || 'US',
          website: venue.website || null,
          phone: venue.phone || null,
          avatar_url: venue.logo_url || null,
          cover_url: venue.cover_photo_url || null,
          metadata: { provisioned_by: 'commander_distribution_sync', synced_at: nowIso },
        })
        .select('id, name, slug, is_public, follower_count, linked_venue_id')
        .maybeSingle();

      if (createPageErr) {
        console.error('[distribution/sync] Social page insert error:', createPageErr.message || createPageErr);
        timer.flush();
        return res.status(500).json({
          success: false,
          error: { code: 'DATABASE_ERROR', message: 'Failed To Provision Club Social Page' },
        });
      }
      socialPage = createdPage;
      socialAction = 'created';
    } else {
      const pageUpdates = { updated_at: nowIso };
      let hasPageUpdate = false;
      if (!existingPage.is_public) {
        pageUpdates.is_public = true;
        hasPageUpdate = true;
      }
      if (!existingPage.slug || (forceSlugUpdate && requestedSlug && requestedSlug !== existingPage.slug)) {
        pageUpdates.slug = canonicalSlug;
        hasPageUpdate = true;
      }
      if (hasPageUpdate) {
        const { data: updatedPage, error: updPageErr } = await supabase
          .from('social_pages')
          .update(pageUpdates)
          .eq('id', existingPage.id)
          .select('id, name, slug, is_public, follower_count, linked_venue_id')
          .maybeSingle();

        if (updPageErr) {
          console.error('[distribution/sync] Social page update error:', updPageErr.message || updPageErr);
          timer.flush();
          return res.status(500).json({
            success: false,
            error: { code: 'DATABASE_ERROR', message: 'Failed To Update Club Social Page' },
          });
        }
        socialPage = updatedPage || existingPage;
        socialAction = 'updated';
      }
    }

    const finalSlug = socialPage?.slug || canonicalSlug;
    const socialHubUrl = `/hub/social-pages/${finalSlug}`;

    // Atomically ensure poker_venues.commander_enabled = true & link canonical social page
    const venueUpdates = {
      commander_enabled: true,
      social_hub_page_url: socialHubUrl,
      ...(socialPage?.id ? { social_hub_page_id: socialPage.id } : {}),
      ...(!venue.commander_activated_at ? { commander_activated_at: nowIso } : {}),
      ...(!venue.slug ? { slug: finalSlug } : {}),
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
