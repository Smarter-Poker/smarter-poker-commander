/**
 * Shared owner & staff display-name resolution + integer venue ID validation
 * for Commander login and club-switcher routes (my-commander-accounts, check-subscription).
 */

function firstNonEmpty(candidates) {
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate.trim();
    }
  }
  return null;
}

function nameFromProfile(profile) {
  if (!profile || typeof profile !== 'object') return null;
  const combinedName = [profile.first_name, profile.last_name]
    .map((part) => (typeof part === 'string' ? part.trim() : ''))
    .filter(Boolean)
    .join(' ');
  return firstNonEmpty([
    profile.display_name,
    profile.full_name,
    combinedName,
    profile.username,
  ]);
}

async function fetchProfileRow(supabase, userId, logTag) {
  if (!supabase || !userId) return null;
  try {
    const { data, error } = await supabase
      .from('profiles')
      .select('display_name, full_name, first_name, last_name, username')
      .eq('id', userId)
      .maybeSingle();
    if (!error && data) return data;
    if (error) {
      console.warn(`[${logTag}] profile lookup warning:`, error.message || error);
    }
  } catch (err) {
    console.warn(`[${logTag}] profile lookup exception:`, err?.message || err);
  }
  return null;
}

/**
 * Parse a positive integer venue ID (accepts positive safe integers or digit strings).
 * Returns the parsed integer or null if invalid.
 */
export function parseVenueIdInt(raw) {
  if (typeof raw === 'number') {
    return Number.isSafeInteger(raw) && raw > 0 ? raw : null;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!/^\d{1,12}$/.test(trimmed)) return null;
    const n = Number(trimmed);
    return Number.isSafeInteger(n) && n > 0 ? n : null;
  }
  return null;
}

/**
 * Resolve a clean display name for a Commander venue owner without leaking raw email addresses.
 * Priority: profiles (display_name, full_name, first+last, username) -> optional
 * commander_staff.display_name for venueId -> user_metadata (full_name, display_name) -> 'Owner'.
 */
export async function resolveOwnerDisplayName(supabase, user, venueId = null) {
  const profile = await fetchProfileRow(supabase, user?.id, 'ownerDisplayName');
  const fromProfile = nameFromProfile(profile);
  if (fromProfile) return fromProfile;

  if (supabase && user?.id && venueId !== null && venueId !== undefined) {
    try {
      const { data: staffRow, error: staffErr } = await supabase
        .from('commander_staff')
        .select('display_name')
        .or(`user_id.eq.${user.id},linked_user_id.eq.${user.id}`)
        .eq('venue_id', venueId)
        .eq('is_active', true)
        .limit(1)
        .maybeSingle();
      if (!staffErr && typeof staffRow?.display_name === 'string' && staffRow.display_name.trim()) {
        return staffRow.display_name.trim();
      }
    } catch (err) {
      console.warn('[ownerDisplayName] staff fallback lookup exception:', err?.message || err);
    }
  }

  return firstNonEmpty([
    user?.user_metadata?.full_name,
    user?.user_metadata?.display_name,
  ]) || 'Owner';
}

/**
 * Resolve a display name for a Commander staff session with profiles fallback
 * when commander_staff.display_name is unset.
 */
export async function resolveStaffDisplayName(supabase, user, staffRow) {
  const direct = firstNonEmpty([
    staffRow?.profiles?.display_name,
    staffRow?.display_name,
  ]);
  if (direct) return direct;

  const profile = await fetchProfileRow(supabase, user?.id, 'staffDisplayName');
  const fromProfile = nameFromProfile(profile);
  if (fromProfile) return fromProfile;

  const fromMeta = firstNonEmpty([
    user?.user_metadata?.full_name,
    user?.user_metadata?.display_name,
  ]);
  if (fromMeta) return fromMeta;

  const role = typeof staffRow?.role === 'string' && staffRow.role.trim()
    ? staffRow.role.trim()
    : 'staff';
  return role.charAt(0).toUpperCase() + role.slice(1);
}

export default {
  parseVenueIdInt,
  resolveOwnerDisplayName,
  resolveStaffDisplayName,
};
