/**
 * The service-role key, or a loud error (2026-12-08, F3.11).
 *
 * Server helpers used to build their database client with
 * `SUPABASE_SERVICE_ROLE_KEY || NEXT_PUBLIC_SUPABASE_ANON_KEY`. With the
 * service key missing, every server query silently ran as the public anon
 * role: reads came back empty or row-filtered, writes were refused, and the
 * route reported that as "not found" or "invalid" instead of a server fault.
 *
 * The key is read at CALL time, never at module load: the CI build and the
 * `next start` it probes run with no secrets, and importing a route must not
 * throw there.
 */
import secretKeyModule from '../supabaseSecretKey.cjs';

const { resolveSupabaseSecretKey } = secretKeyModule;

export class ServiceRoleKeyMissingError extends Error {
  /** @param {string} [label] */
  constructor(label = 'commander') {
    super(`[${label}] SUPABASE_SERVICE_ROLE_KEY is not configured. Refusing to fall back to the anon key.`);
    this.name = 'ServiceRoleKeyMissingError';
    this.code = 'SERVICE_ROLE_KEY_MISSING';
  }
}

export function requireServiceRoleKey(label = 'commander') {
  // This app's own named secret key (SUPABASE_SECRET_KEY, sb_secret_) is
  // preferred over the shared legacy key (2026-12-11, src/lib/supabaseSecretKey.cjs).
  const { key } = resolveSupabaseSecretKey(process.env);
  if (!key) {
    const err = new ServiceRoleKeyMissingError(label);
    console.error(err.message);
    throw err;
  }
  return key;
}
