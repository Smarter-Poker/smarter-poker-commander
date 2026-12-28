/**
 * ONE PLACE THIS APP'S SUPABASE SERVER KEY COMES FROM (2026-12-11, security lane X1)
 *
 * Supabase issues named secret API keys (sb_secret_...) alongside the legacy
 * service_role JWT. Each app should hold its own named key so that one leaked
 * key is revoked without touching every other service, and the shared legacy
 * key can then be disabled.
 *
 * This app prefers SUPABASE_SECRET_KEY (its own named sb_secret_ key) and
 * falls back to the legacy SUPABASE_SERVICE_ROLE_KEY. Many files
 * read process.env.SUPABASE_SERVICE_ROLE_KEY directly (including the vendored
 * commander-shared client), so the preferred key is installed under that name
 * once per process: in next.config.js for the build and in
 * instrumentation.js before the first request. Every reader then sees the
 * app's own key without a per-file change.
 *
 * Only a value shaped like a Supabase secret key is accepted as
 * SUPABASE_SECRET_KEY. A publishable key (sb_publishable_), which carries no
 * server authority, or anything else is refused and the legacy key stays in
 * use, so a mistyped variable cannot silently downgrade or break the server.
 *
 * supabase-js sends the key on the apikey header, which is where Supabase
 * accepts secret keys. A secret key is not a JWT: do not decode it, and do not
 * send it as the bearer to an Edge Function (none of this app's code does).
 */
const SECRET_KEY_RE = /^sb_secret_[A-Za-z0-9_-]{16,}$/;

/** @param {unknown} value */
function clean(value) {
    return typeof value === 'string' ? value.trim() : '';
}

/**
 * True for a value shaped like a Supabase secret API key.
 * @param {unknown} value
 */
function isSupabaseSecretKey(value) {
    return SECRET_KEY_RE.test(clean(value));
}

/**
 * The server key this app should use, and where it came from.
 * @returns {{ key: string, source: 'secret' | 'legacy' | 'none', refused?: string }}
 */
function resolveSupabaseSecretKey(env = process.env) {
    const preferred = clean(env.SUPABASE_SECRET_KEY);
    const legacy = clean(env.SUPABASE_SERVICE_ROLE_KEY);
    if (preferred && isSupabaseSecretKey(preferred)) return { key: preferred, source: 'secret' };
    const refused = preferred
        ? (preferred.startsWith('sb_publishable_') ? 'publishable key in SUPABASE_SECRET_KEY' : 'SUPABASE_SECRET_KEY is not an sb_secret_ key')
        : undefined;
    if (legacy) return { key: legacy, source: 'legacy', ...(refused ? { refused } : {}) };
    return { key: '', source: 'none', ...(refused ? { refused } : {}) };
}

/**
 * Install the preferred key under SUPABASE_SERVICE_ROLE_KEY for this process.
 * Never prints a key. Returns the source that is now in use.
 */
function installSupabaseSecretKey(env = process.env, log = console) {
    const resolved = resolveSupabaseSecretKey(env);
    if (resolved.refused && log && typeof log.error === 'function') {
        log.error(`[supabaseSecretKey] ${resolved.refused}; keeping the legacy service key`);
    }
    if (resolved.source === 'secret') env.SUPABASE_SERVICE_ROLE_KEY = resolved.key;
    return resolved.source;
}

module.exports = { isSupabaseSecretKey, resolveSupabaseSecretKey, installSupabaseSecretKey };
