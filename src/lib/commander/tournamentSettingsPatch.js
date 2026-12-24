/**
 * Change named keys inside commander_tournaments.settings without erasing
 * anything else (2026-12-14).
 *
 * Screens used to PUT the whole settings object they had loaded, so a director
 * saving one setting erased another change saved a moment earlier (another
 * screen, another director, or the live clock). This reads the row, merges only
 * the keys that were sent, and writes ONLY if updated_at is still the value it
 * read. commander_clock_write and every generic save stamp updated_at, so any
 * change in between makes the write miss; the merge then runs again on the
 * fresh row. settings.clock_state is never accepted here.
 */

import { tournamentShotClockSettingsPatch, tournamentShotClockTransitionError, validateTournamentShotClockSettings } from './tournamentShotClock';
import { normalizeChestTheme } from './mysteryChestThemes';

export const SETTINGS_PATCH_MAX_KEYS = 10;
export const SETTINGS_PATCH_MAX_ATTEMPTS = 4;
const KEY_RE = /^[a-z][a-z0-9_]{0,63}$/;
const RESERVED_KEYS = new Set(['clock_state']);

/** Validate a client patch. Returns { patch } or { error }. A null value removes the key. */
export function validateSettingsPatch(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'Settings Patch Must Be An Object' };
  const keys = Object.keys(raw);
  if (keys.length === 0) return { error: 'Settings Patch Is Empty' };
  if (keys.length > SETTINGS_PATCH_MAX_KEYS) return { error: `Settings Patch Can Change At Most ${SETTINGS_PATCH_MAX_KEYS} Keys` };
  for (const k of keys) {
    if (!KEY_RE.test(k) || k === '__proto__' || k === 'constructor' || k === 'prototype') return { error: 'Invalid Settings Key' };
    if (RESERVED_KEYS.has(k)) return { error: 'The Clock State Cannot Be Changed Here' };
  }
  const size = JSON.stringify(raw).length;
  if (size > 64 * 1024) return { error: 'Settings Patch Is Too Large' };
  const shotClockError = validateTournamentShotClockSettings(raw, { allowRemoval: true });
  if (shotClockError) return { error: shotClockError };
  if (raw.mystery_chest_theme != null && normalizeChestTheme(raw.mystery_chest_theme) !== raw.mystery_chest_theme) {
    return { error: 'Invalid Mystery Bounty Theme' };
  }
  return { patch: { ...raw } };
}

/** Pure merge: keys with null are removed, others replaced. */
export function mergeSettingsPatch(settings, patch) {
  const base = settings && typeof settings === 'object' && !Array.isArray(settings) ? { ...settings } : {};
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete base[k];
    else base[k] = v;
  }
  return base;
}

/**
 * Apply the patch (or computePatch(freshSettings)) with compare-and-set on updated_at.
 * Answers { ok: true, settings, updated_at } | { conflict: true } | { notFound: true } | { error }.
 */
export async function applyTournamentSettingsPatch(supabase, { tournamentId, venueId, patch, computePatch }) {
  for (let attempt = 0; attempt < SETTINGS_PATCH_MAX_ATTEMPTS; attempt += 1) {
    const { data: row, error: readErr } = await supabase
      .from('commander_tournaments')
      .select('id, settings, status, actual_start, updated_at')
      .eq('id', tournamentId)
      .eq('venue_id', venueId)
      .maybeSingle();
    if (readErr) return { error: readErr };
    if (!row) return { notFound: true };

    // computePatch(freshSettings) lets a caller derive the change from the row it
    // is about to write (append to a list, set one table's flag) so a retry after
    // someone else's save re-derives it instead of replaying a stale value.
    let thisPatch = patch;
    if (typeof computePatch === 'function') {
      const fresh = row.settings && typeof row.settings === 'object' && !Array.isArray(row.settings) ? row.settings : {};
      let computed;
      try { computed = computePatch(fresh); } catch (error) { return { error }; }
      const checked = validateSettingsPatch(computed);
      if (checked.error) return { error: new Error(checked.error) };
      thisPatch = checked.patch;
    }
    const shotClockError = tournamentShotClockTransitionError(row, thisPatch);
    if (shotClockError) return { error: shotClockError };
    const next = mergeSettingsPatch(row.settings, tournamentShotClockSettingsPatch(row.settings, thisPatch));
    // Belt and braces: the stored clock state always survives.
    if (row.settings && typeof row.settings === 'object' && row.settings.clock_state !== undefined) {
      next.clock_state = row.settings.clock_state;
    }
    // Always later than the stamp just read. Two saves in the same millisecond
    // would otherwise carry one stamp, and the second would erase the first.
    const stamp = new Date(Math.max(Date.now(), (Date.parse(row.updated_at) || 0) + 1)).toISOString();
    let q = supabase
      .from('commander_tournaments')
      .update({ settings: next, updated_at: stamp })
      .eq('id', tournamentId)
      .eq('venue_id', venueId);
    q = row.updated_at == null ? q.is('updated_at', null) : q.eq('updated_at', row.updated_at);
    const { data: written, error: writeErr } = await q.select('id, settings, updated_at').maybeSingle();
    if (writeErr) return { error: writeErr };
    if (written) return { ok: true, settings: written.settings, updated_at: written.updated_at };
    // Someone saved in between: read again and re-merge.
  }
  return { conflict: true };
}
