/**
 * The preset a tournament clock screen shows, read on the server for the
 * public clock feed and the staff floor view (2026-12-13, Scheduled Layouts).
 * Precedence: a paired TV's own preset choice (2026-12-14, `tvPresetId`, a
 * preset of the same room; see clockTvView.js), then the tournament's own preset, then the room schedule in the
 * venue's time zone, then the preset for the tournament's type (Clock Builder
 * Phase 4), then the room default (clockPresetSchedule.js).
 *
 * Returns { row, rule }:
 *   row  undefined: the preset store could not be read, keep the last preset.
 *        null: no preset applies, draw the built-in board.
 *        object: the preset row (`columns`).
 *   rule { source, preset_id, next_change_ms }: next_change_ms lets a screen
 *        switch exactly when a schedule window starts or ends.
 */
import { resolveClockPresetChoice } from './clockPresetSchedule';
import { fetchVenueBusinessContext } from './venueTimeZone';

const NO_RULE = Object.freeze({ source: 'none', preset_id: null, next_change_ms: null });

export async function loadScreenClockPreset(db, tournament, options = {}) {
  try {
    return await readScreenClockPreset(db, tournament, options);
  } catch (err) {
    console.warn('[clock] Could not resolve screen preset:', err?.message || err);
    return { row: undefined, rule: NO_RULE };
  }
}

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

async function readScreenClockPreset(db, tournament, { nowMs = Date.now(), columns = 'id,name,theme,display_options,is_default', tvPresetId = null } = {}) {
  const venueId = tournament?.venue_id;
  if (!venueId) return { row: null, rule: NO_RULE };
  // A paired TV's own choice comes first. A preset of another room, a removed
  // preset or an unreadable store falls through to the room's usual order.
  if (typeof tvPresetId === 'string' && UUID.test(tvPresetId)) {
    const { data, error } = await db.from('commander_clock_presets')
      .select(columns).eq('venue_id', venueId).eq('id', tvPresetId.toLowerCase()).maybeSingle();
    if (error) console.warn('[clock] Could not load this TV\'s preset:', error.message);
    else if (data) return { row: data, rule: { source: 'tv', preset_id: data.id, next_change_ms: null } };
  }
  const overrideId = tournament.settings?.clock_preset_id || null;
  if (overrideId) {
    const { data, error } = await db.from('commander_clock_presets')
      .select(columns).eq('venue_id', venueId).eq('id', overrideId).maybeSingle();
    if (error) {
      console.warn('[clock] Could not load screen preset:', error.message);
      return { row: undefined, rule: NO_RULE };
    }
    if (data) return { row: data, rule: { source: 'tournament', preset_id: data.id, next_change_ms: null } };
    // A removed tournament preset falls through to the schedule and the room default.
  }
  // is_default picks the room default; the name breaks a tie between presets for one tournament type.
  const wanted = columns.split(',');
  const select = [...wanted, ...['is_default', 'name'].filter(column => !wanted.includes(column))].join(',');
  const [{ data: rows, error }, { timeZone }] = await Promise.all([
    db.from('commander_clock_presets').select(select).eq('venue_id', venueId).limit(50),
    fetchVenueBusinessContext(db, venueId),
  ]);
  if (error) {
    console.warn('[clock] Could not load room presets:', error.message);
    return { row: undefined, rule: NO_RULE };
  }
  const choice = resolveClockPresetChoice({ presets: rows || [], nowMs, timeZone, tournament });
  return {
    row: choice.preset || null,
    rule: { source: choice.source, preset_id: choice.preset?.id || null, next_change_ms: choice.nextChangeMs },
  };
}
