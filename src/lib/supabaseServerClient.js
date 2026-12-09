/**
 * Server Supabase client (shim over the vendored commander-shared module).
 *
 * 2026-12-09 (security wave 5): the vendored createClient resolves a missing
 * key as `SUPABASE_SERVICE_ROLE_KEY || NEXT_PUBLIC_SUPABASE_ANON_KEY`, so a
 * caller that passed no key silently ran as the public anon role. This shim
 * refuses that: no key means the service-role key, or a loud
 * ServiceRoleKeyMissingError. A caller that names a key (including the three
 * routes that build an anon client on purpose to check a caller's own token)
 * is passed through unchanged. The vendored file is fixed upstream by
 * docs/upstream-patches/2026-12-09-commander-shared-no-anon-fallback.patch;
 * see CLAUDE.md 3.5.
 */
import { createClient as sharedCreateClient } from '@smarter-poker/commander-shared/lib/supabaseServerClient';
import { requireServiceRoleKey } from './commander/serviceRoleKey';

export * from '@smarter-poker/commander-shared/lib/supabaseServerClient';

export function createClient(url, key, options) {
  return sharedCreateClient(url, key || requireServiceRoleKey('supabaseServerClient'), options);
}
