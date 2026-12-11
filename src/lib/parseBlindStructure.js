/**
 * Re-export shim for the shared blind/payout structure parsers.
 *
 * The shared module is CommonJS (module.exports = { parseBlindStructure,
 * parsePayoutStructure }). `export *` does NOT forward those keys through
 * Next/webpack's CJS interop, so a named `import { parseBlindStructure }`
 * resolved to undefined at runtime ("parseBlindStructure is not a function",
 * 500 in tournaments/[id]/clock.js). Bind the names explicitly, tolerating
 * both the CJS-default and native-named interop shapes.
 */
import * as _mod from '@smarter-poker/commander-shared/lib/parseBlindStructure';

const _shared = (_mod && _mod.default) ? _mod.default : _mod;

export const parseBlindStructure = _shared.parseBlindStructure;
export const parsePayoutStructure = _shared.parsePayoutStructure;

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

export default _shared;
