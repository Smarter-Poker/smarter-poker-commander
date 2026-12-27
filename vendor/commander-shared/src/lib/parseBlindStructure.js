/**
 * Parse blind_structure and payout_structure from Supabase REST response.
 *
 * Supabase returns JSONB columns as JSON strings or parsed arrays depending on
 * transport. Also computes playing-level numbers skipping interleaved breaks.
 */

export function parseBlindStructure(raw) {
  if (Array.isArray(raw) && raw.length > 0) return raw;

  if (typeof raw === 'string' && raw.length > 0) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    } catch {
      /* not JSON - fall through */
    }
  }

  return [];
}

export function parsePayoutStructure(raw) {
  if (Array.isArray(raw) && raw.length > 0) return raw;

  if (typeof raw === 'string' && raw.length > 0) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    } catch {
      /* not JSON */
    }
  }

  return [];
}

// Registration counts playing levels and skips interleaved breaks.
export function displayPlayLevelNumber(blindStructure, currentLevelIdx) {
  const rows = parseBlindStructure(blindStructure);
  const idx = Number(currentLevelIdx) || 0;
  if (rows.length === 0) return idx + 1;
  let playLevel = 0;
  for (let i = 0; i <= idx && i < rows.length; i++) {
    if (!rows[i]?.is_break) playLevel += 1;
  }
  return playLevel;
}

// Automatic seating and table consolidation share the configured registration
// cutoff. A missing cutoff has no automatic promotion window.
export function isWithinConfiguredRegistrationWindow(tournament) {
  return Boolean(
    tournament &&
      tournament.late_registration_levels != null &&
      displayPlayLevelNumber(tournament.blind_structure, tournament.current_level) <=
        Number(tournament.late_registration_levels),
  );
}

export default {
  parseBlindStructure,
  parsePayoutStructure,
  displayPlayLevelNumber,
  isWithinConfiguredRegistrationWindow,
};
