/**
 * Tournament auto-break (shim over the vendored commander-shared module).
 *
 * 2026-12-09 (security wave 5): the vendored module builds its client with
 * `SUPABASE_SERVICE_ROLE_KEY || NEXT_PUBLIC_SUPABASE_ANON_KEY`. With the
 * service key missing the check now logs the refusal and returns null ("no
 * break occurred", the vendored contract for any failed check) instead of
 * reading and writing tournament rows as the anon role.
 * Upstream fix:
 * docs/upstream-patches/2026-12-09-commander-shared-no-anon-fallback.patch.
 */
import { checkAndExecuteAutoBreak as sharedCheckAndExecuteAutoBreak } from '@smarter-poker/commander-shared/lib/commander/tournamentAutoBreak';
import { isWithinConfiguredRegistrationWindow } from '../parseBlindStructure';
import { requireServiceRoleKey } from './serviceRoleKey';

export * from '@smarter-poker/commander-shared/lib/commander/tournamentAutoBreak';

export async function checkAndExecuteAutoBreak(tournamentId, tournament) {
  try {
    requireServiceRoleKey('tournamentAutoBreak');
  } catch {
    return null;
  }
  // The shared module's rebuy rule uses the clock index. The configured
  // registration cutoff is expressed in playing levels, so enforce it here
  // before either a clock advance or a bust can consolidate tables.
  if (isWithinConfiguredRegistrationWindow(tournament)) return null;
  return sharedCheckAndExecuteAutoBreak(tournamentId, tournament);
}
