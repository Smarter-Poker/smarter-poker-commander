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
import {
  parseBlindStructure,
  displayPlayLevelNumber,
  isWithinConfiguredRegistrationWindow,
} from '../parseBlindStructure';
import { requireServiceRoleKey } from './serviceRoleKey';

export * from '@smarter-poker/commander-shared/lib/commander/tournamentAutoBreak';

export function isWithinConfiguredRebuyWindow(tournament) {
  if (!tournament || tournament.rebuy_end_level == null) return false;
  const endLevel = Number(tournament.rebuy_end_level);
  if (!Number.isFinite(endLevel) || endLevel <= 0) return false;
  const currentLevel = Number(tournament.current_level) || 0;
  const blindRows = parseBlindStructure(tournament.blind_structure);
  const playLevel =
    blindRows.length > 0 && currentLevel >= blindRows.length
      ? displayPlayLevelNumber(blindRows, blindRows.length - 1) + (currentLevel - (blindRows.length - 1))
      : displayPlayLevelNumber(tournament.blind_structure, currentLevel);
  return playLevel <= endLevel;
}

export async function checkAndExecuteAutoBreak(tournamentId, tournament) {
  try {
    requireServiceRoleKey('tournamentAutoBreak');
  } catch {
    return null;
  }
  if (!tournament) return null;
  // The shared module's rebuy/late-reg rule uses the raw clock index (which counts
  // interleaved break rows). Both late_registration_levels and rebuy_end_level
  // are expressed in playing levels, so enforce both break-aware cutoffs here
  // before either a clock advance or a bust can consolidate tables.
  if (isWithinConfiguredRegistrationWindow(tournament)) return null;
  if (isWithinConfiguredRebuyWindow(tournament)) return null;
  return sharedCheckAndExecuteAutoBreak(tournamentId, tournament);
}
