/**
 * Pure non-React club branding helpers shared between React hooks and bare-Node law tests.
 */

export const PLACEHOLDER_CLUB_NAME = 'Poker Room';

export function sanitizeLogoUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return trimmed;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export function resolveClubName(settingsData, cachedVenue) {
  const fromSettings = settingsData && settingsData.venue_profile && settingsData.venue_profile.name;
  const fromVenue = cachedVenue && cachedVenue.name;
  const name = String(fromSettings || fromVenue || '').trim();
  return name || null;
}
