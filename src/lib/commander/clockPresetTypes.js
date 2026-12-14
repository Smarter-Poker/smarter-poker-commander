/**
 * LAYOUTS BY TOURNAMENT TYPE (Clock Builder Phase 4, 2026-12-13)
 *
 * A room can say which saved preset its clocks use for a kind of tournament:
 * each preset lists the types it is for in `display_options.tournament_types`
 * (validated by cleanClockTournamentTypes in clockLayout.js; jsonb, no migration).
 *
 * WHICH PRESET A CLOCK SHOWS (intended order, highest first):
 *  1. the tournament's own preset (its clock settings),
 *  2. the room schedule (Scheduled Layouts, when that slice is present),
 *  3. the preset mapped to the tournament's type (this module),
 *  4. the room default,
 *  5. the built-in board.
 * Until the schedule and room default steps are wired into the clock feeds,
 * the feeds apply 1, then 3, then the built-in board, exactly as before for a
 * room that maps no types.
 *
 * The types come from fields the tournament record really has: its
 * `tournament_type` (a fixed list in the database), its `bounty_amount` and
 * `allows_rebuys`. A tournament can be more than one type (a bounty rebuy);
 * its own `tournament_type` is tried first. When two presets claim the same
 * type the first by name wins, so every screen in the room agrees.
 */
import { cleanClockTournamentTypes } from './clockLayout';

const TYPE_OF = Object.freeze({
  bounty: 'bounty', pko: 'bounty', mystery_bounty: 'bounty',
  rebuy: 'rebuy', reentry: 'rebuy',
  turbo: 'turbo', hyper: 'turbo',
  deepstack: 'deepstack',
  freezeout: 'freezeout',
  satellite: 'satellite',
});

/** The clock types of a tournament, most specific first. */
export function clockTournamentTypeIds(tournament) {
  const t = tournament || {};
  const raw = typeof t.tournament_type === 'string' ? t.tournament_type.toLowerCase() : '';
  const types = [];
  const add = id => { if (id && !types.includes(id)) types.push(id); };
  add(TYPE_OF[raw]);
  if (Number(t.bounty_amount) > 0) add('bounty');
  if (t.allows_rebuys === true) add('rebuy');
  // An event that takes no rebuys is a freezeout, whatever else it is.
  if (t.allows_rebuys !== true && !['rebuy', 'reentry'].includes(raw)) add('freezeout');
  return types;
}

const byName = (a, b) => String(a?.name || '').localeCompare(String(b?.name || '')) || String(a?.id || '').localeCompare(String(b?.id || ''));

/** The room preset used for this tournament's type: { preset, type } or null when none is mapped. */
export function pickClockPresetForType(presets, tournament) {
  const list = (Array.isArray(presets) ? presets : []).filter(preset => preset?.id).sort(byName);
  for (const type of clockTournamentTypeIds(tournament)) {
    const preset = list.find(row => (cleanClockTournamentTypes(row.display_options?.tournament_types) || []).includes(type));
    if (preset) return { preset, type };
  }
  return null;
}

/**
 * Server read for the clock feeds: the room preset mapped to this tournament's
 * type. Returns { row } where row is undefined when the presets could not be
 * read (keep the last preset), null when none is mapped, or the preset row.
 */
export async function loadTypeClockPreset(db, tournament, columns = 'id,theme,display_options') {
  if (!tournament?.venue_id) return { row: null };
  try {
    const select = columns.split(',').includes('name') ? columns : `${columns},name`;
    const { data, error } = await db.from('commander_clock_presets').select(select)
      .eq('venue_id', tournament.venue_id).limit(50);
    if (error) {
      console.warn('[clock] Could not load type presets:', error.message);
      return { row: undefined };
    }
    return { row: pickClockPresetForType(data || [], tournament)?.preset || null };
  } catch (err) {
    console.warn('[clock] Could not load type presets:', err?.message || err);
    return { row: undefined };
  }
}
