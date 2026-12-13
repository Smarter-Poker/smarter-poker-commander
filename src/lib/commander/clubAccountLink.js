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
 * Resolve a venue's linked World Hub social_pages row deterministically:
 *   1. `poker_venues.social_hub_page_id`
 *   2. `social_pages.linked_venue_id = venueStr`
 *   3. `social_pages.linked_entity_type IN ('venue', 'poker_venue') AND linked_entity_id = venueStr`
 *   4. `social_pages.metadata->>linked_venue_id = venueStr`
 */
async function resolveVenueSocialPage(supabase, venueNum, venueStr, warnings) {
  const venueRes = await supabase
    .from('poker_venues')
    .select('social_hub_page_id')
    .eq('id', venueNum)
    .maybeSingle();

  if (venueRes.error) {
    console.warn('[clubAccountLink] poker_venues social_hub_page_id lookup warning:', venueRes.error.message || venueRes.error);
  } else if (venueRes.data?.social_hub_page_id) {
    const directRes = await supabase
      .from('social_pages')
      .select('id, slug, created_at')
      .eq('id', venueRes.data.social_hub_page_id)
      .maybeSingle();
    if (directRes.error) {
      console.warn('[clubAccountLink] social_pages direct lookup warning:', directRes.error.message || directRes.error);
      warnings.push('social_pages');
    } else if (directRes.data?.id) {
      return directRes.data;
    }
  }

  const byLinkedVenue = await supabase
    .from('social_pages')
    .select('id, slug, created_at')
    .eq('linked_venue_id', venueStr)
    .order('created_at', { ascending: true })
    .limit(1);
  if (byLinkedVenue.error) {
    console.warn('[clubAccountLink] social_pages linked_venue_id lookup warning:', byLinkedVenue.error.message || byLinkedVenue.error);
    warnings.push('social_pages');
  } else if (Array.isArray(byLinkedVenue.data) && byLinkedVenue.data[0]?.id) {
    return byLinkedVenue.data[0];
  }

  const byEntity = await supabase
    .from('social_pages')
    .select('id, slug, created_at')
    .in('linked_entity_type', ['venue', 'poker_venue'])
    .eq('linked_entity_id', venueStr)
    .order('created_at', { ascending: true })
    .limit(1);
  if (byEntity.error) {
    console.warn('[clubAccountLink] social_pages linked_entity lookup warning:', byEntity.error.message || byEntity.error);
    warnings.push('social_pages');
  } else if (Array.isArray(byEntity.data) && byEntity.data[0]?.id) {
    return byEntity.data[0];
  }

  const byMetadata = await supabase
    .from('social_pages')
    .select('id, slug, created_at')
    .eq('metadata->>linked_venue_id', venueStr)
    .order('created_at', { ascending: true })
    .limit(1);
  if (byMetadata.error) {
    console.warn('[clubAccountLink] social_pages metadata lookup warning:', byMetadata.error.message || byMetadata.error);
    warnings.push('social_pages');
  } else if (Array.isArray(byMetadata.data) && byMetadata.data[0]?.id) {
    return byMetadata.data[0];
  }

  return null;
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

  const socialPage = await resolveVenueSocialPage(supabase, venueNum, venueStr, result.warnings);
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
