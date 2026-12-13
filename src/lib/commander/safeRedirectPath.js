/**
 * Strict same-origin redirect validation for Club Commander auth & navigation.
 *
 * Prevents open-redirect phishing via `?next=`, `?redirect=`, `?returnTo=`,
 * `commander_return_url`, or SSO bridge targets by refusing:
 *   - non-string / array / empty inputs (parameter pollution)
 *   - external origins (`https://evil.com`, `http://evil.com`)
 *   - protocol-relative URLs (`//evil.com`, `///evil.com`)
 *   - backslash-prefixed/containing URLs (`/\evil.com`, `/foo\bar`)
 *   - non-HTTP schemes (`javascript:`, `data:`, `vbscript:`, `blob:`)
 *   - control characters, CR/LF, NUL, or encoded backslash/control smuggling
 *   - credentials/userinfo (`/@` is fine as a path, `https://user@host` is blocked)
 *
 * Pure ES module with zero Node-only dependencies so it runs identically in
 * Next.js Edge middleware, browser pages, and Node tests.
 */

export const ALLOWED_SMARTER_POKER_ORIGINS = Object.freeze([
  'https://commander.smarter.poker',
  'https://smarter.poker',
  'https://www.smarter.poker',
]);

const SENTINEL_ORIGIN = 'https://commander.invalid';
const MAX_REDIRECT_LENGTH = 2048;
const CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;
const ENCODED_SMUGGLE_RE = /%(?:00|0a|0d|5c)/i;

function matchesPathPrefix(pathname, prefix) {
  if (!prefix || typeof prefix !== 'string') return false;
  const clean = prefix.endsWith('/') && prefix.length > 1 ? prefix.slice(0, -1) : prefix;
  return pathname === clean || pathname.startsWith(`${clean}/`);
}

function parseRelativePath(raw, options = {}) {
  if (typeof raw !== 'string') return null;
  if (raw.length === 0 || raw.length > MAX_REDIRECT_LENGTH) return null;
  if (raw !== raw.trim()) return null;
  if (CONTROL_CHAR_RE.test(raw) || raw.includes('\\') || ENCODED_SMUGGLE_RE.test(raw)) return null;
  if (!raw.startsWith('/') || raw.startsWith('//')) return null;

  let parsed;
  try {
    parsed = new URL(raw, SENTINEL_ORIGIN);
  } catch {
    return null;
  }

  if (parsed.origin !== SENTINEL_ORIGIN) return null;
  if (parsed.protocol !== 'https:' || parsed.host !== 'commander.invalid') return null;
  if (parsed.username !== '' || parsed.password !== '') return null;
  if (!parsed.pathname.startsWith('/') || parsed.pathname.startsWith('//')) return null;

  const { allowedPrefixes, disallowPrefixes } = options || {};
  if (Array.isArray(allowedPrefixes) && allowedPrefixes.length > 0) {
    if (!allowedPrefixes.some((p) => matchesPathPrefix(parsed.pathname, p))) {
      return null;
    }
  }
  if (Array.isArray(disallowPrefixes) && disallowPrefixes.length > 0) {
    if (disallowPrefixes.some((p) => matchesPathPrefix(parsed.pathname, p))) {
      return null;
    }
  }

  return `${parsed.pathname}${parsed.search}${parsed.hash}`;
}

/** Returns true iff `raw` is a strictly validated same-origin relative path. */
export function isSafeRedirectPath(raw, options = {}) {
  return parseRelativePath(raw, options) !== null;
}

/**
 * Returns the normalized relative path when `raw` is strictly same-origin,
 * otherwise returns `fallback`.
 */
export function safeRedirectPath(raw, fallback = '/commander/dashboard', options = {}) {
  const normalized = parseRelativePath(raw, options);
  return normalized !== null ? normalized : fallback;
}

/**
 * Extracts and validates a redirect parameter (`next`, `redirect`, `returnTo`,
 * or `return_to`) from a Next.js router query object or URLSearchParams.
 */
export function extractSafeRedirectParam(query, fallback = '/commander/dashboard', options = {}) {
  if (!query || typeof query !== 'object') return fallback;
  const read = (key) => (typeof query.get === 'function' ? query.get(key) : query[key]);
  const keys = ['next', 'redirect', 'returnTo', 'return_to'];
  for (const key of keys) {
    const candidate = read(key);
    if (candidate === undefined || candidate === null || candidate === '') continue;
    // Reject array parameter pollution (?next=/commander/admin&next=https://evil.com)
    if (typeof candidate !== 'string') return fallback;
    return safeRedirectPath(candidate, fallback, options);
  }
  return fallback;
}

/**
 * Validates an absolute URL (such as the cross-origin Smarter.Poker SSO bridge
 * URL) against an explicit allowlist of trusted origins. Rejects credentials,
 * control chars, non-HTTP(S) schemes, and untrusted origins.
 */
export function safeAllowedOriginUrl(raw, extraOrigins = [], fallback = null) {
  if (typeof raw !== 'string') return fallback;
  if (raw.length === 0 || raw.length > MAX_REDIRECT_LENGTH) return fallback;
  if (raw !== raw.trim() || CONTROL_CHAR_RE.test(raw) || raw.includes('\\')) return fallback;

  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    return fallback;
  }

  if (parsed.username !== '' || parsed.password !== '') return fallback;
  const allowed = new Set([...ALLOWED_SMARTER_POKER_ORIGINS, ...(Array.isArray(extraOrigins) ? extraOrigins : [])]);
  if (!allowed.has(parsed.origin)) return fallback;
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && (extraOrigins || []).includes(parsed.origin))) {
    return fallback;
  }
  return parsed.href;
}

const PLAYER_RETURN_PATHS = new Set(['/commander/my-promos']);

/**
 * Resolves a validated relative player destination when signing in from a
 * player companion route (e.g. `?mode=player` or `?redirect=/commander/my-promos`).
 * Player logins skip staff subscription/venue minting and redirect straight back
 * to the validated player route after Supabase Auth succeeds.
 */
export function resolvePlayerLoginTarget(query = {}) {
  const explicitReturn = extractSafeRedirectParam(query, null, {
    allowedPrefixes: ['/commander'],
    disallowPrefixes: ['/commander/login'],
  });
  const modeIsPlayer = String(query?.mode || '').trim().toLowerCase() === 'player';
  const returnPathOnly = explicitReturn ? explicitReturn.split('?')[0].split('#')[0] : null;
  if (modeIsPlayer) {
    return explicitReturn || '/commander/my-promos';
  }
  if (returnPathOnly && PLAYER_RETURN_PATHS.has(returnPathOnly)) {
    return explicitReturn;
  }
  return null;
}

export default safeRedirectPath;
