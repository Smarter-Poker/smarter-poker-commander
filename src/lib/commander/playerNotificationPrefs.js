/**
 * Effective Player Notification Preferences Loader
 *
 * Centralizes resolution of `commander_player_preferences` across every
 * Commander outbound channel (`notifications/send`, `ai/churn-winback`,
 * `promotionCompliance` Big-Win room alerts, and `notifications/deliverability`).
 *
 * A player may have a venue-specific row (`venue_id = <venueId>`) and/or a
 * global fallback row (`venue_id IS NULL`) created from "All Rooms" on
 * `/commander/my-promos`. Venue-specific keys take precedence over global
 * keys, while unspecified keys fall back to the global row so a global opt-out
 * (`sms: false`, `push: false`, `big_wins: false`, `promotions: false`) applies
 * unless that room explicitly overrides the same key.
 */

const CANONICAL_KEYS = Object.freeze([
  'promotions',
  'big_wins',
  'high_hands',
  'sms',
  'email',
  'push',
  'in_app',
]);

const CHUNK_SIZE = 200;
const LOOKUP_UNAVAILABLE = Symbol('player-notification-preferences-unavailable');

export function playerNotificationPrefsAvailable(prefs) {
  return !prefs?.[LOOKUP_UNAVAILABLE];
}

export function normalizePreferenceObject(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = { ...raw };
  for (const key of CANONICAL_KEYS) {
    const legacyKey = `${key}_enabled`;
    if (raw[key] === false || raw[legacyKey] === false || (key === 'promotions' && raw.promotional === false)) {
      out[key] = false;
    } else if (typeof raw[key] === 'boolean') {
      out[key] = raw[key];
    } else if (typeof raw[legacyKey] === 'boolean') {
      out[key] = raw[legacyKey];
    }
    if (key === 'promotions' && typeof out.promotions !== 'boolean' && typeof raw.promotional === 'boolean') {
      out.promotions = raw.promotional;
    }
    if (Object.prototype.hasOwnProperty.call(out, legacyKey)) {
      delete out[legacyKey];
    }
  }
  delete out.promotional;
  return out;
}

export function mergeEffectivePlayerPrefs(globalRaw, venueRaw) {
  const globalNorm = normalizePreferenceObject(globalRaw);
  const venueNorm = normalizePreferenceObject(venueRaw);
  if (!globalNorm && !venueNorm) return null;
  return {
    ...(globalNorm || {}),
    ...(venueNorm || {}),
  };
}

export function isChannelNotificationOptedOut(prefs, channel, notificationType) {
  if (channel === 'sms' && !playerNotificationPrefsAvailable(prefs)) return true;
  const norm = normalizePreferenceObject(prefs);
  if (!norm) return false;
  if (norm[channel] === false) return true;
  if (notificationType === 'promotion' && norm.promotions === false) {
    return true;
  }
  return false;
}

export function isBigWinNotificationOptedIn(prefs) {
  const norm = normalizePreferenceObject(prefs);
  if (!norm) return false;
  const hasExplicitOptIn =
    norm.big_wins === true || norm.high_hands === true || norm.promotions === true;
  if (!hasExplicitOptIn) return false;
  return (
    norm.promotions !== false &&
    norm.big_wins !== false &&
    norm.high_hands !== false
  );
}

export function isPushNotificationAllowed(prefs) {
  const norm = normalizePreferenceObject(prefs);
  if (!norm) return true;
  return norm.push !== false;
}

function chunkArray(items, size = CHUNK_SIZE) {
  const chunks = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

/**
 * Loads effective merged notification preferences for `playerIds` at `venueId`,
 * layering each player's venue-specific row on top of their `venue_id IS NULL`
 * global row.
 *
 * Returns Map<string, object>.
 */
export async function loadEffectivePlayerNotificationPrefs(
  supabase,
  venueId,
  playerIds = [],
  { venueRows = null } = {}
) {
  const effectiveByPlayer = new Map();
  const unavailable = new Set();

  const idSet = new Set();
  for (const pid of Array.isArray(playerIds) ? playerIds : []) {
    if (pid !== null && pid !== undefined && String(pid).trim()) {
      idSet.add(String(pid).trim());
    }
  }
  if (Array.isArray(venueRows)) {
    for (const row of venueRows) {
      if (row?.player_id) idSet.add(String(row.player_id));
    }
  }

  const uniqueIds = Array.from(idSet);
  if (uniqueIds.length === 0) return effectiveByPlayer;
  if (!supabase) {
    for (const pid of uniqueIds) effectiveByPlayer.set(pid, Object.defineProperty({}, LOOKUP_UNAVAILABLE, { value: true }));
    return effectiveByPlayer;
  }

  const venueByPlayer = new Map();
  const globalByPlayer = new Map();

  if (Array.isArray(venueRows)) {
    for (const row of venueRows) {
      if (row?.player_id && row.notification_preferences && typeof row.notification_preferences === 'object') {
        venueByPlayer.set(String(row.player_id), row.notification_preferences);
      }
    }
  }

  const chunks = chunkArray(uniqueIds, CHUNK_SIZE);
  const numericVenueId = venueId !== null && venueId !== undefined && venueId !== ''
    ? Number(venueId)
    : null;
  const hasVenueId = numericVenueId !== null && Number.isFinite(numericVenueId);

  for (const batch of chunks) {
    const tasks = [];

    if (!Array.isArray(venueRows) && hasVenueId) {
      tasks.push(
        Promise.resolve().then(() =>
          supabase
            .from('commander_player_preferences')
            .select('player_id, venue_id, notification_preferences')
            .eq('venue_id', numericVenueId)
            .in('player_id', batch)
        )
          .then(({ data, error }) => {
            if (error) {
              batch.forEach(pid => unavailable.add(pid));
              console.warn('[playerNotificationPrefs] venue prefs lookup warning:', error.message || error);
              return;
            }
            for (const row of data || []) {
              if (row?.player_id && row.notification_preferences && typeof row.notification_preferences === 'object') {
                venueByPlayer.set(String(row.player_id), row.notification_preferences);
              }
            }
          })
          .catch((err) => {
            batch.forEach(pid => unavailable.add(pid));
            console.warn('[playerNotificationPrefs] venue prefs lookup exception:', err?.message || err);
          })
      );
    }

    tasks.push(
      Promise.resolve()
        .then(() => {
          const query = supabase
            .from('commander_player_preferences')
            .select('player_id, venue_id, notification_preferences');
          if (typeof query?.is !== 'function' || typeof query?.in !== 'function') {
            return { data: null, error: new Error('Global Preferences Lookup Unavailable') };
          }
          return query.is('venue_id', null).in('player_id', batch);
        })
        .then(({ data, error }) => {
          if (error) {
            batch.forEach(pid => unavailable.add(pid));
            console.warn('[playerNotificationPrefs] global prefs lookup warning:', error.message || error);
            return;
          }
          for (const row of data || []) {
            if (row?.player_id && row.notification_preferences && typeof row.notification_preferences === 'object') {
              globalByPlayer.set(String(row.player_id), row.notification_preferences);
            }
          }
        })
        .catch((err) => {
          batch.forEach(pid => unavailable.add(pid));
          console.warn('[playerNotificationPrefs] global prefs lookup exception:', err?.message || err);
        })
    );

    await Promise.all(tasks);
  }

  for (const pid of uniqueIds) {
    const merged = mergeEffectivePlayerPrefs(globalByPlayer.get(pid), venueByPlayer.get(pid));
    if (merged || unavailable.has(pid)) {
      const prefs = merged || {};
      if (unavailable.has(pid)) Object.defineProperty(prefs, LOOKUP_UNAVAILABLE, { value: true });
      effectiveByPlayer.set(pid, prefs);
    }
  }

  return effectiveByPlayer;
}

export default {
  normalizePreferenceObject,
  mergeEffectivePlayerPrefs,
  isChannelNotificationOptedOut,
  isBigWinNotificationOptedIn,
  isPushNotificationAllowed,
  loadEffectivePlayerNotificationPrefs,
};
