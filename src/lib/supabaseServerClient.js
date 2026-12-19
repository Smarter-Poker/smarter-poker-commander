/**
 * Server Supabase client (shim over the vendored commander-shared module).
 *
 * 1. Service-role safety (2026-12-09, security wave 5): no key means the
 *    service-role key, or a loud ServiceRoleKeyMissingError (never silent
 *    anon fallback).
 * 2. Bounded per-attempt HTTP timeout (2026-12-19): wraps the underlying
 *    fetch passed into commander-shared's `withPgrstRetry` via
 *    `withSupabaseFetchTimeout` (`./supabaseFetchTimeout.mjs`).
 */
import { createClient as sharedCreateClient } from '@smarter-poker/commander-shared/lib/supabaseServerClient';
import { requireServiceRoleKey } from './commander/serviceRoleKey';
import { withSupabaseFetchTimeout } from './supabaseFetchTimeout.mjs';

export * from '@smarter-poker/commander-shared/lib/supabaseServerClient';
export * from './supabaseFetchTimeout.mjs';

export function createClient(url, key, options) {
  const { timeoutMs, ...restOptions } = options || {};
  const mergedOptions = {
    ...restOptions,
    global: {
      ...(restOptions.global || {}),
      fetch: withSupabaseFetchTimeout(restOptions.global?.fetch, timeoutMs),
    },
  };
  return sharedCreateClient(
    url,
    key || requireServiceRoleKey('supabaseServerClient'),
    mergedOptions
  );
}
