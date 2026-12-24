/**
 * Club Commander Offline PA Audio Cache
 *
 * Uses the browser Cache Storage API to pre-fetch and serve announcer voice
 * packs offline so room PA playback continues smoothly even if venue Wi-Fi
 * drops mid-tournament. Safe no-op in SSR / Node environments.
 */

export const PA_AUDIO_CACHE_NAME = 'commander-pa-audio-v2';

function normalizeClipUrls(clipUrls) {
  if (!Array.isArray(clipUrls)) return [];
  const seen = new Set();
  const urls = [];
  for (const raw of clipUrls) {
    if (typeof raw !== 'string') continue;
    const clean = raw.trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    urls.push(clean);
  }
  return urls;
}

function getCacheStorage() {
  if (typeof window === 'undefined') return null;
  if (!window.caches || typeof window.caches.open !== 'function') return null;
  return window.caches;
}

/**
 * Pre-fetch and store all clip URLs for a voice pack in Cache Storage,
 * skipping entries that are already cached.
 */
export async function precacheVoicePack(voiceId, clipUrls) {
  const urls = normalizeClipUrls(clipUrls);
  const storage = getCacheStorage();
  if (!storage) {
    return {
      voiceId: String(voiceId || ''),
      cachedCount: 0,
      totalCount: urls.length,
      supported: false,
    };
  }

  let cache;
  try {
    cache = await storage.open(PA_AUDIO_CACHE_NAME);
  } catch {
    return {
      voiceId: String(voiceId || ''),
      cachedCount: 0,
      totalCount: urls.length,
      supported: false,
    };
  }

  let cachedCount = 0;
  await Promise.allSettled(
    urls.map(async (url) => {
      try {
        const existing = await cache.match(url);
        if (existing && existing.ok !== false) {
          cachedCount += 1;
          return;
        }
        if (typeof fetch !== 'function') return;
        const response = await fetch(url, { cache: 'force-cache' });
        if (!response || !response.ok) return;
        await cache.put(url, response.clone());
        cachedCount += 1;
      } catch {
        // Non-fatal offline cache error; leave entry uncached for later retry
      }
    })
  );

  return {
    voiceId: String(voiceId || ''),
    cachedCount,
    totalCount: urls.length,
    supported: true,
  };
}

/**
 * Resolve an audio URL through Cache Storage. When a cached entry exists,
 * returns an Object URL with a `revoke()` cleanup callback; otherwise returns
 * the original URL with a no-op cleanup.
 */
export async function resolveCachedAudioUrl(url) {
  const cleanUrl = typeof url === 'string' ? url.trim() : '';
  const fallback = { url: cleanUrl, fromCache: false, revoke: () => {} };
  if (!cleanUrl) return fallback;

  const storage = getCacheStorage();
  if (!storage || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return fallback;
  }

  try {
    const cache = await storage.open(PA_AUDIO_CACHE_NAME);
    const match = await cache.match(cleanUrl);
    if (!match || match.ok === false || typeof match.blob !== 'function') {
      return fallback;
    }
    const blob = await match.blob();
    if (!blob || blob.size === 0) {
      return fallback;
    }
    const objectUrl = URL.createObjectURL(blob);
    let revoked = false;
    return {
      url: objectUrl,
      fromCache: true,
      revoke: () => {
        if (revoked) return;
        revoked = true;
        if (typeof URL.revokeObjectURL === 'function') {
          try { URL.revokeObjectURL(objectUrl); } catch { /* ignore */ }
        }
      },
    };
  } catch {
    return fallback;
  }
}

/**
 * Check how many clips in a voice pack are currently stored in Cache Storage.
 */
export async function getVoicePackCacheStatus(voiceId, clipUrls) {
  const urls = normalizeClipUrls(clipUrls);
  const storage = getCacheStorage();
  if (!storage) {
    return {
      voiceId: String(voiceId || ''),
      cachedCount: 0,
      totalCount: urls.length,
      complete: false,
    };
  }

  let cache;
  try {
    cache = await storage.open(PA_AUDIO_CACHE_NAME);
  } catch {
    return {
      voiceId: String(voiceId || ''),
      cachedCount: 0,
      totalCount: urls.length,
      complete: false,
    };
  }

  let cachedCount = 0;
  await Promise.allSettled(
    urls.map(async (url) => {
      try {
        const match = await cache.match(url);
        if (match && match.ok !== false) {
          cachedCount += 1;
        }
      } catch {
        // ignore individual match errors
      }
    })
  );

  return {
    voiceId: String(voiceId || ''),
    cachedCount,
    totalCount: urls.length,
    complete: urls.length > 0 && cachedCount >= urls.length,
  };
}

const offlineAudioCache = {
  PA_AUDIO_CACHE_NAME,
  precacheVoicePack,
  resolveCachedAudioUrl,
  getVoicePackCacheStatus,
};

export default offlineAudioCache;
