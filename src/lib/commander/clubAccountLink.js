/**
 * Smarter.Poker Club Account Auto-Linking & Privacy-Safe Birth Month/Year Formatting
 *
 * Connects a Smarter.Poker user account to a Club Commander venue across all
 * World Hub surfaces (commander_venue_followers, page_followers, and the
 * venue's linked social_pages row in social_page_followers), and safely
 * formats Birth Month + Year without ever exposing the day of birth.
 */

const SHORT_MONTHS = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

function escapeIlike(val) {
  return String(val || '').replace(/[\\%_]/g, '\\$&');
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

/**
 * Look up an existing Smarter.Poker profile by exact case-insensitive email.
 */
export async function findExistingSmarterPokerUserByEmail(supabase, email) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(cleanEmail)) {
    return { profile: null, error: null };
  }

  const { data, error } = await supabase
    .from('profiles')
    .select('id, username, display_name, full_name, first_name, last_name, avatar_url, email, birthday, birth_year')
    .ilike('email', escapeIlike(cleanEmail))
    .limit(5);

  if (error) {
    console.warn('[clubAccountLink] email profile lookup warning:', error.message || error);
    return { profile: null, error };
  }

  const exact = (data || []).find((row) => String(row?.email || '').trim().toLowerCase() === cleanEmail);
  return { profile: exact || null, error: null };
}

/**
 * Auto-connect an existing Smarter.Poker user account to a Club Commander venue
 * across all World Hub surfaces (commander_venue_followers, page_followers,
 * and social_page_followers for the venue's linked social page), and optionally
 * backfill missing birth_year / birthday on profiles from verified ID DOB.
 */
export async function connectUserToClub(supabase, { userId, venueId, dateOfBirth = null } = {}) {
  const result = {
    venueFollower: false,
    pageFollower: false,
    socialPageFollower: false,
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

  const socialPageRes = await supabase
    .from('social_pages')
    .select('id, slug')
    .or(`linked_venue_id.eq.${venueNum},and(linked_entity_type.eq.venue,linked_entity_id.eq.${venueNum})`)
    .limit(1)
    .maybeSingle();

  if (socialPageRes.error) {
    console.warn('[clubAccountLink] social_pages lookup warning:', socialPageRes.error.message || socialPageRes.error);
    result.warnings.push('social_pages');
  } else if (socialPageRes.data?.id) {
    result.socialPageSlug = socialPageRes.data.slug || null;
    const spFollowRes = await supabase
      .from('social_page_followers')
      .upsert(
        {
          page_id: socialPageRes.data.id,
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

  if (dateOfBirth && /^\d{4}-\d{2}-\d{2}$/.test(String(dateOfBirth).trim())) {
    const cleanDob = String(dateOfBirth).trim();
    const dobYear = Number(cleanDob.slice(0, 4));
    if (dobYear >= 1900 && dobYear <= 2100) {
      const profRes = await supabase
        .from('profiles')
        .select('id, birthday, birth_year')
        .eq('id', userId)
        .maybeSingle();
      if (profRes.error) {
        console.warn('[clubAccountLink] profile dob check warning:', profRes.error.message || profRes.error);
      } else if (profRes.data && (!profRes.data.birthday || !profRes.data.birth_year)) {
        const patch = {};
        if (!profRes.data.birthday) patch.birthday = cleanDob;
        if (!profRes.data.birth_year) patch.birth_year = dobYear;
        const patchRes = await supabase
          .from('profiles')
          .update(patch)
          .eq('id', userId);
        if (patchRes.error) {
          console.warn('[clubAccountLink] profile dob backfill warning:', patchRes.error.message || patchRes.error);
        }
      }
    }
  }

  return result;
}
