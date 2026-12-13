/**
 * Smarter.Poker Club Account Auto-Linking, Avatar Normalization & Privacy-Safe Birth Month/Year Formatting
 *
 * Connects a Smarter.Poker user account to a Club Commander venue across all
 * World Hub surfaces (commander_venue_followers, page_followers,
 * poker_near_me_favorites, and the venue's linked social_pages row in
 * social_page_followers), normalizes Hub avatar URLs so relative `/avatars/...`
 * paths never 404 on Commander's origin, prevents default Hub placeholders from
 * overwriting scanned ID photos, and safely formats Birth Month + Year without
 * ever exposing the day of birth.
 */

export const HUB_BASE_URL = (process.env.NEXT_PUBLIC_HUB_URL || 'https://smarter.poker').replace(/\/+$/, '');

const SHORT_MONTHS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];
const RASTER_DATA_URL_RE = /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/;
const MAX_PHOTO_DATA_URL_LEN = 1_500_000;
const MAX_HTTPS_URL_LEN = 2048;

function escapeIlike(val) {
  return String(val || '').replace(/[\\%_]/g, '\\$&');
}

/**
 * Validate a member `photo_url` value against Commander's safe allowlist:
 * empty/null (clears photo), HTTPS URL (<= 2048 chars), or base64 JPEG/PNG/WebP
 * data URI (<= 1.5MB). Rejects `javascript:`, `http:`, `data:image/svg+xml`, etc.
 */
export function validateMemberPhotoUrl(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return { ok: true, value: null };
  }
  if (typeof raw !== 'string') return { ok: false, value: null };
  const trimmed = raw.trim();
  if (RASTER_DATA_URL_RE.test(trimmed)) {
    return trimmed.length <= MAX_PHOTO_DATA_URL_LEN
      ? { ok: true, value: trimmed }
      : { ok: false, value: null };
  }
  if (trimmed.length <= MAX_HTTPS_URL_LEN) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'https:') {
        return { ok: true, value: trimmed };
      }
    } catch {
      return { ok: false, value: null };
    }
  }
  return { ok: false, value: null };
}

/**
 * Normalize a Smarter.Poker Hub avatar URL so relative `/avatars/...` paths
 * resolve to the World Hub origin (`https://smarter.poker/avatars/...`) instead
 * of 404ing on `commander.smarter.poker`. Rejects unsafe schemes (`javascript:`,
 * `http:`, `data:image/svg+xml` legacy monograms, protocol-relative `//`, etc.).
 */
export function normalizeHubAvatarUrl(url, hubBaseUrl = HUB_BASE_URL) {
  if (typeof url !== 'string') return null;
  const trimmed = url.trim();
  if (!trimmed || trimmed.length > MAX_HTTPS_URL_LEN) return null;
  if (/[\r\n\0\\]/.test(trimmed)) return null;
  if (/^data:image\/svg\+xml/i.test(trimmed)) return null;

  if (trimmed.startsWith('/')) {
    if (trimmed.startsWith('//')) return null;
    if (/\/(?:\.\.|\.)(?:\/|$)/.test(trimmed)) return null;
    const base = String(hubBaseUrl || HUB_BASE_URL).replace(/\/+$/, '');
    try {
      const resolved = new URL(trimmed, `${base}/`);
      if (resolved.protocol !== 'https:') return null;
      return resolved.toString();
    } catch {
      return null;
    }
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:') {
      return trimmed;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Return true when a Hub avatar URL is empty or a stock default placeholder
 * (Shadow Ninja `/avatars/table/free_ninja`, `/default-avatar`, or legacy
 * `data:image/svg+xml` letter monograms) that must NOT overwrite a member's
 * real scanned ID headshot.
 */
export function isDefaultHubAvatar(url) {
  if (typeof url !== 'string') return true;
  const trimmed = url.trim();
  if (!trimmed) return true;
  if (/^data:image\/svg\+xml/i.test(trimmed)) return true;
  const lower = trimmed.toLowerCase();
  if (lower.includes('/avatars/table/free_ninja')) return true;
  if (lower.includes('/default-avatar')) return true;
  return false;
}

/**
 * Resolve the effective member photo displayed in Club Commander:
 *   1. If the linked Smarter.Poker account has a real custom photo
 *      (`!isDefaultHubAvatar`), use the normalized Hub photo so profile updates
 *      sync automatically.
 *   2. Otherwise preserve the member's real club/scanned ID photo (`memberPhotoUrl`).
 *   3. Otherwise fall back to the normalized Hub default avatar or null.
 */
export function resolveEffectiveMemberPhoto(linkedAvatarUrl, memberPhotoUrl, hubBaseUrl = HUB_BASE_URL) {
  const normalizedLinked = normalizeHubAvatarUrl(linkedAvatarUrl, hubBaseUrl);
  if (normalizedLinked && !isDefaultHubAvatar(normalizedLinked)) {
    return normalizedLinked;
  }

  const rawMember = typeof memberPhotoUrl === 'string' ? memberPhotoUrl.trim() : '';
  if (rawMember) {
    if (RASTER_DATA_URL_RE.test(rawMember) && rawMember.length <= MAX_PHOTO_DATA_URL_LEN) {
      return rawMember;
    }
    const normalizedMember = normalizeHubAvatarUrl(rawMember, hubBaseUrl);
    if (normalizedMember) {
      return normalizedMember;
    }
  }

  return normalizedLinked || null;
}

/**
 * Format ONLY month and year of birth (e.g. "Feb 1983" or "1983").
 * Never returns the day of the month.
 */
export function formatBirthMonthYear(birthday, birthYear) {
  if (birthday) {
    const m = String(birthday).trim().match(/^(\d{4})-(\d{2})(?:-\d{2})?/);
    if (m) {
      const year = Number(m[1]);
      const monthIdx = Number(m[2]) - 1;
      if (year >= 1900 && year <= 2100 && monthIdx >= 0 && monthIdx <= 11) {
        return `${SHORT_MONTHS[monthIdx]} ${year}`;
      }
    }
  }
  const yr = Number(birthYear);
  if (Number.isInteger(yr) && yr >= 1900 && yr <= 2100) {
    return String(yr);
  }
  return null;
}

/**
 * Clean human display name for a Smarter.Poker profile (preferring real full name).
 */
export function resolveProfileFullName(profile) {
  if (!profile || typeof profile !== 'object') return 'Smarter.Poker Player';
  const full = String(profile.full_name || '').trim();
  if (full) return full;
  const firstLast = [profile.first_name, profile.last_name]
    .map((v) => String(v || '').trim())
    .filter(Boolean)
    .join(' ');
  if (firstLast) return firstLast;
  const display = String(profile.display_name || '').trim();
  if (display) return display;
  const username = String(profile.username || '').trim();
  if (username) return username;
  return 'Smarter.Poker Player';
}

function parseValidCalendarDob(raw) {
  if (!raw) return null;
  const cleanDob = String(raw).trim();
  const m = cleanDob.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const currentYear = new Date().getUTCFullYear();
  if (year < 1900 || year > currentYear) return null;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) {
    return null;
  }
  return { iso: cleanDob, year };
}

/**
 * Look up an existing real Smarter.Poker profile by exact case-insensitive email.
 * Uses the `commander_find_profile_by_email` RPC first (which searches both
 * `public.profiles.email` AND `auth.users.email` while excluding `is_horse = true`).
 * Gracefully falls back to querying `profiles` (excluding `is_horse = true`) if
 * the RPC is unavailable or returns null in mock test harnesses.
 */
export async function findExistingSmarterPokerUserByEmail(supabase, email) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(cleanEmail)) {
    return { profile: null, error: null };
  }

  if (typeof supabase?.rpc === 'function') {
    const rpcRes = await supabase.rpc('commander_find_profile_by_email', { p_email: cleanEmail });
    if (!rpcRes?.error) {
      if (Array.isArray(rpcRes.data)) {
        const hit = rpcRes.data.find((row) => row?.id && row?.is_horse !== true) || null;
        return {
          profile: hit ? { ...hit, avatar_url: normalizeHubAvatarUrl(hit.avatar_url) } : null,
          error: null,
        };
      }
      if (rpcRes.data && typeof rpcRes.data === 'object' && rpcRes.data.id) {
        if (rpcRes.data.is_horse === true) {
          return { profile: null, error: null };
        }
        return {
          profile: { ...rpcRes.data, avatar_url: normalizeHubAvatarUrl(rpcRes.data.avatar_url) },
          error: null,
        };
      }
    } else {
      console.warn('[clubAccountLink] commander_find_profile_by_email RPC fallback:', rpcRes.error.message || rpcRes.error);
    }
  }

  const { data, error } = await supabase
    .from('profiles')
    .select('id, username, display_name, full_name, first_name, last_name, avatar_url, email, birthday, birth_year, is_horse')
    .ilike('email', escapeIlike(cleanEmail))
    .or('is_horse.is.null,is_horse.eq.false')
    .limit(5);

  if (error) {
    console.warn('[clubAccountLink] email profile lookup warning:', error.message || error);
    return { profile: null, error };
  }

  const exact = (data || []).find(
    (row) => row?.is_horse !== true && String(row?.email || '').trim().toLowerCase() === cleanEmail,
  );
  return {
    profile: exact ? { ...exact, avatar_url: normalizeHubAvatarUrl(exact.avatar_url) } : null,
    error: null,
  };
}

/**
 * Generate a clean, URL-safe canonical slug for a poker venue's Smarter.Poker
 * Social Page.
 */
export function generateVenueSocialSlug(venueName, venueId = null) {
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

const SOCIAL_PAGE_SELECT = 'id, owner_id, name, slug, is_public, linked_venue_id, follower_count, created_at';

// Slugs permanently redirected by World Hub next.config.js (e.g. legacy
// /hub/social-pages/club-jaqk -> /hub/social-pages/the-felt-society).
// Never mint a new social_pages row with one of these slugs or club visitors
// would be redirected to a different club's page.
export const RESERVED_SOCIAL_PAGE_SLUGS = new Set(['club-jaqk', 'clubjaqk']);

/**
 * Resolve a venue's linked World Hub social_pages row deterministically:
 *   1. `poker_venues.social_hub_page_id`
 *   2. `social_pages.linked_venue_id = venueStr`
 *   3. `social_pages.linked_entity_type IN ('venue', 'poker_venue') AND linked_entity_id = venueStr`
 *   4. `social_pages.metadata->>linked_venue_id = venueStr`
 *
 * Returns `{ socialPage, error }` so strict callers can handle lookup errors
 * while best-effort callers can continue gracefully.
 */
export async function findLinkedSocialPage(supabase, venueId, prefetchedVenue = null) {
  if (!supabase) return { socialPage: null, error: null };
  const venueNum = Number(venueId);
  if (!Number.isInteger(venueNum) || venueNum <= 0) {
    return { socialPage: null, error: null };
  }
  const venueStr = String(venueNum);

  let hubPageId = prefetchedVenue?.social_hub_page_id || null;
  if (!prefetchedVenue) {
    const { data: venueData, error: venueErr } = await supabase
      .from('poker_venues')
      .select('social_hub_page_id')
      .eq('id', venueNum)
      .maybeSingle();
    if (venueErr) {
      return { socialPage: null, error: venueErr };
    }
    hubPageId = venueData?.social_hub_page_id || null;
  }

  if (hubPageId) {
    const { data: directPage, error: directErr } = await supabase
      .from('social_pages')
      .select(SOCIAL_PAGE_SELECT)
      .eq('id', hubPageId)
      .maybeSingle();
    if (directErr) {
      return { socialPage: null, error: directErr };
    }
    if (directPage?.id) {
      return { socialPage: directPage, error: null };
    }
  }

  const { data: byLinkedVenue, error: linkedVenueErr } = await supabase
    .from('social_pages')
    .select(SOCIAL_PAGE_SELECT)
    .eq('linked_venue_id', venueStr)
    .order('created_at', { ascending: true })
    .limit(1);
  if (linkedVenueErr) {
    return { socialPage: null, error: linkedVenueErr };
  }
  if (Array.isArray(byLinkedVenue) && byLinkedVenue[0]?.id) {
    return { socialPage: byLinkedVenue[0], error: null };
  }

  const { data: byEntity, error: entityErr } = await supabase
    .from('social_pages')
    .select(SOCIAL_PAGE_SELECT)
    .in('linked_entity_type', ['venue', 'poker_venue'])
    .eq('linked_entity_id', venueStr)
    .order('created_at', { ascending: true })
    .limit(1);
  if (entityErr) {
    return { socialPage: null, error: entityErr };
  }
  if (Array.isArray(byEntity) && byEntity[0]?.id) {
    return { socialPage: byEntity[0], error: null };
  }

  const { data: byMetadata, error: metadataErr } = await supabase
    .from('social_pages')
    .select(SOCIAL_PAGE_SELECT)
    .eq('metadata->>linked_venue_id', venueStr)
    .order('created_at', { ascending: true })
    .limit(1);
  if (metadataErr) {
    return { socialPage: null, error: metadataErr };
  }
  if (Array.isArray(byMetadata) && byMetadata[0]?.id) {
    return { socialPage: byMetadata[0], error: null };
  }

  return { socialPage: null, error: null };
}

async function resolveVenueSocialPage(supabase, venueNum, warnings) {
  const { socialPage, error } = await findLinkedSocialPage(supabase, venueNum);
  if (error) {
    console.warn('[clubAccountLink] social_pages lookup warning:', error.message || error);
    warnings.push('social_pages');
    return null;
  }
  return socialPage;
}

/**
 * Idempotently ensure a poker venue has an active canonical Smarter.Poker
 * Social Page (`social_pages` row linked back to `poker_venues`).
 *
 * Never overwrites an existing linked Social Page's slug.
 */
export async function ensureVenueSocialPage(supabase, {
  venueId,
  venueName = null,
  ownerUserId = null,
  city = null,
  state = null,
  country = 'US',
  phone = null,
  website = null,
  logoUrl = null,
  coverUrl = null,
  about = null,
} = {}) {
  const venueNum = Number(venueId);
  if (!supabase || !Number.isInteger(venueNum) || venueNum <= 0) {
    return {
      ok: false,
      action: 'invalid_input',
      socialPage: null,
      error: new Error('Valid Venue ID Is Required'),
    };
  }
  const venueStr = String(venueNum);

  const { data: venueRow, error: venueErr } = await supabase
    .from('poker_venues')
    .select('id, name, city, state, country, phone, website, logo_url, cover_photo_url, about, slug, claimed_by, social_hub_page_id, social_hub_page_url')
    .eq('id', venueNum)
    .maybeSingle();

  if (venueErr) {
    return { ok: false, action: 'error', socialPage: null, error: venueErr };
  }

  const { socialPage: existingPage, error: existingErr } = await findLinkedSocialPage(supabase, venueNum, venueRow || {});
  if (existingErr) {
    return { ok: false, action: 'error', socialPage: null, error: existingErr };
  }

  if (existingPage?.id) {
    const existingSlug = existingPage.slug || null;
    const expectedUrl = existingSlug ? `/hub/social-pages/${existingSlug}` : null;
    if (venueRow) {
      const venuePatch = {};
      if (String(venueRow.social_hub_page_id || '') !== String(existingPage.id)) {
        venuePatch.social_hub_page_id = existingPage.id;
      }
      if (!venueRow.social_hub_page_url && expectedUrl) {
        venuePatch.social_hub_page_url = expectedUrl;
      }
      if (!venueRow.slug && existingSlug) {
        venuePatch.slug = existingSlug;
      }
      if (Object.keys(venuePatch).length > 0) {
        const { error: backfillErr } = await supabase
          .from('poker_venues')
          .update(venuePatch)
          .eq('id', venueNum);
        if (backfillErr) {
          return { ok: false, action: 'error', socialPage: existingPage, error: backfillErr };
        }
      }
    }
    return {
      ok: true,
      action: 'unchanged',
      socialPage: existingPage,
      socialHubUrl: expectedUrl || venueRow?.social_hub_page_url || null,
    };
  }

  const resolvedName = String(venueName || venueRow?.name || `Poker Club ${venueStr}`).trim();
  const rawVenueSlug = String(venueRow?.slug || '').trim().toLowerCase();
  let candidateSlug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(rawVenueSlug)
    ? rawVenueSlug
    : generateVenueSocialSlug(resolvedName, venueNum);

  if (RESERVED_SOCIAL_PAGE_SLUGS.has(candidateSlug)) {
    candidateSlug = `${candidateSlug}-${venueStr}`;
  }

  const { data: conflictPage, error: conflictErr } = await supabase
    .from('social_pages')
    .select('id, linked_venue_id')
    .eq('slug', candidateSlug)
    .maybeSingle();
  if (conflictErr) {
    return { ok: false, action: 'error', socialPage: null, error: conflictErr };
  }
  if (conflictPage && String(conflictPage.linked_venue_id || '') !== venueStr) {
    candidateSlug = `${candidateSlug}-${venueStr}`;
  }

  const nowIso = new Date().toISOString();
  const resolvedOwner = ownerUserId || venueRow?.claimed_by || null;
  const resolvedCity = city ?? venueRow?.city ?? null;
  const resolvedState = state ?? venueRow?.state ?? null;
  const resolvedCountry = country || venueRow?.country || 'US';

  const { data: createdPage, error: createErr } = await supabase
    .from('social_pages')
    .insert({
      owner_id: resolvedOwner,
      name: resolvedName,
      slug: candidateSlug,
      description: about || venueRow?.about || `Official Live Poker Room Page For ${resolvedName}.`,
      category: 'poker_room',
      page_type: 'venue',
      is_public: true,
      linked_venue_id: venueStr,
      linked_entity_type: 'poker_venue',
      linked_entity_id: venueStr,
      location_city: resolvedCity,
      location_state: resolvedState,
      location_country: resolvedCountry,
      website: website ?? venueRow?.website ?? null,
      phone: phone ?? venueRow?.phone ?? null,
      avatar_url: logoUrl ?? venueRow?.logo_url ?? null,
      cover_url: coverUrl ?? venueRow?.cover_photo_url ?? null,
      metadata: {
        provisioned_by: 'commander_ensure_venue_social_page',
        provisioned_at: nowIso,
      },
    })
    .select(SOCIAL_PAGE_SELECT)
    .maybeSingle();

  if (createErr || !createdPage) {
    return {
      ok: false,
      action: 'error',
      socialPage: null,
      error: createErr || new Error('Failed To Create Venue Social Page'),
    };
  }

  const finalSlug = createdPage.slug || candidateSlug;
  const socialHubUrl = `/hub/social-pages/${finalSlug}`;
  if (venueRow) {
    const venueUpdates = {
      social_hub_page_id: createdPage.id,
      social_hub_page_url: socialHubUrl,
      ...(!venueRow.slug ? { slug: finalSlug } : {}),
    };
    const { error: venueUpdateErr } = await supabase
      .from('poker_venues')
      .update(venueUpdates)
      .eq('id', venueNum);
    if (venueUpdateErr) {
      return { ok: false, action: 'error', socialPage: createdPage, error: venueUpdateErr };
    }
  }

  return {
    ok: true,
    action: 'created',
    socialPage: createdPage,
    socialHubUrl,
  };
}

/**
 * Auto-connect an existing Smarter.Poker user account to a Club Commander venue
 * across all World Hub surfaces (commander_venue_followers, page_followers,
 * poker_near_me_favorites, and social_page_followers for the venue's linked
 * social page), and atomically backfill missing birth_year / birthday on
 * profiles from verified ID DOB.
 */
export async function connectUserToClub(supabase, { userId, venueId, venueName = null, dateOfBirth = null } = {}) {
  const result = {
    venueFollower: false,
    pageFollower: false,
    socialPageFollower: false,
    nearMeFavorite: false,
    socialPageSlug: null,
    warnings: [],
  };

  if (!supabase || !userId || !venueId) return result;
  const venueNum = Number(venueId);
  if (!Number.isInteger(venueNum) || venueNum <= 0) return result;
  const venueStr = String(venueNum);

  const venueFollowRes = await supabase
    .from('commander_venue_followers')
    .upsert(
      { venue_id: venueNum, user_id: userId },
      { onConflict: 'venue_id,user_id', ignoreDuplicates: true }
    );
  if (venueFollowRes.error) {
    console.warn('[clubAccountLink] commander_venue_followers upsert warning:', venueFollowRes.error.message || venueFollowRes.error);
    result.warnings.push('commander_venue_followers');
  } else {
    result.venueFollower = true;
  }

  const pageFollowRes = await supabase
    .from('page_followers')
    .upsert(
      { user_id: userId, page_type: 'venue', page_id: venueStr },
      { onConflict: 'user_id,page_type,page_id', ignoreDuplicates: true }
    );
  if (pageFollowRes.error) {
    console.warn('[clubAccountLink] page_followers upsert warning:', pageFollowRes.error.message || pageFollowRes.error);
    result.warnings.push('page_followers');
  } else {
    result.pageFollower = true;
  }

  const favRes = await supabase
    .from('poker_near_me_favorites')
    .upsert(
      {
        user_id: userId,
        venue_id: venueStr,
        venue_name: venueName || null,
        venue_type: 'poker_club',
      },
      { onConflict: 'user_id,venue_id', ignoreDuplicates: true }
    );
  if (favRes.error) {
    console.warn('[clubAccountLink] poker_near_me_favorites upsert warning:', favRes.error.message || favRes.error);
    result.warnings.push('poker_near_me_favorites');
  } else {
    result.nearMeFavorite = true;
  }

  const socialPage = await resolveVenueSocialPage(supabase, venueNum, result.warnings);
  if (socialPage?.id) {
    result.socialPageSlug = socialPage.slug || null;
    const existingFollowRes = await supabase
      .from('social_page_followers')
      .select('id, status')
      .eq('page_id', socialPage.id)
      .eq('user_id', userId)
      .maybeSingle();

    if (existingFollowRes.error) {
      console.warn('[clubAccountLink] social_page_followers check warning:', existingFollowRes.error.message || existingFollowRes.error);
      result.warnings.push('social_page_followers');
    } else if (existingFollowRes.data) {
      const currentStatus = String(existingFollowRes.data.status || '').trim().toLowerCase();
      if (currentStatus === 'rejected') {
        result.socialPageFollower = false;
      } else if (currentStatus === 'pending') {
        const promoteRes = await supabase
          .from('social_page_followers')
          .update({ status: 'approved' })
          .eq('page_id', socialPage.id)
          .eq('user_id', userId)
          .eq('status', 'pending');
        if (promoteRes.error) {
          console.warn('[clubAccountLink] social_page_followers promote warning:', promoteRes.error.message || promoteRes.error);
          result.warnings.push('social_page_followers');
        } else {
          result.socialPageFollower = true;
        }
      } else {
        result.socialPageFollower = true;
      }
    } else {
      const spFollowRes = await supabase
        .from('social_page_followers')
        .upsert(
          {
            page_id: socialPage.id,
            user_id: userId,
            role: 'follower',
            status: 'approved',
          },
          { onConflict: 'page_id,user_id', ignoreDuplicates: true }
        );
      if (spFollowRes.error) {
        console.warn('[clubAccountLink] social_page_followers upsert warning:', spFollowRes.error.message || spFollowRes.error);
        result.warnings.push('social_page_followers');
      } else {
        result.socialPageFollower = true;
      }
    }
  }

  const parsedDob = parseValidCalendarDob(dateOfBirth);
  if (parsedDob) {
    const bdayRes = await supabase
      .from('profiles')
      .update({ birthday: parsedDob.iso })
      .eq('id', userId)
      .is('birthday', null);
    if (bdayRes.error) {
      console.warn('[clubAccountLink] profile birthday backfill warning:', bdayRes.error.message || bdayRes.error);
    }

    const byearRes = await supabase
      .from('profiles')
      .update({ birth_year: parsedDob.year })
      .eq('id', userId)
      .is('birth_year', null);
    if (byearRes.error) {
      console.warn('[clubAccountLink] profile birth_year backfill warning:', byearRes.error.message || byearRes.error);
    }
  }

  return result;
}
