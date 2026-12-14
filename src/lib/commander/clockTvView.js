/**
 * PER-TV CLOCK LAYOUTS AND PORTRAIT SCREENS (Clock Builder, 2026-12-14)
 *
 * A paired TV can carry its own clock choice in its device settings
 * (`commander_table_displays.config.clock_view`, jsonb, no migration):
 *   { preset_id?: uuid, screen_id?: screen id, portrait?: 'always' | 'never' }
 * Absent keys mean: the event's preset by the usual order, the screen the
 * preset's own triggers pick, and the portrait screen when the TV is mounted
 * portrait. Precedence for the preset: this TV's choice, then the existing
 * order (event preset, room schedule, tournament type, room default, built-in).
 * For the screen: a screen staff forced from the clock controls, then this
 * TV's screen, then the preset's triggers.
 *
 * Every screen of a preset also has a Portrait version for 9:16 TVs. Unless
 * the room edits it, it is generated from the landscape layout: the timer
 * across the top, the blinds under it, the rail tiles stacked below in two
 * columns and the bottom strip beside the QR code on the last row, all on the
 * snap grid. An edited portrait layout is stored in
 * `display_options.portraits` = { version: 1, layouts: { <screen id>: layout } }
 * and validated by cleanClockPortraits (clockLayout.js).
 */
import {
  CLOCK_SCREEN_MAIN_ID, cleanClockPortraits, clockTile, clockTileWeight, effectiveClockLayout, normalizeClockLayout,
} from './clockLayout';
import { clockScreenList, clockScreenView, resolveClockScreen } from './clockScreens';

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const SCREEN_ID = /^[a-z0-9_-]{1,24}$/;
export const TV_CLOCK_PORTRAIT_MODES = Object.freeze([
  Object.freeze({ id: 'auto', label: 'Automatic' }),
  Object.freeze({ id: 'always', label: 'Always Portrait' }),
  Object.freeze({ id: 'never', label: 'Always Landscape' }),
]);

/** The stored per-TV choice, or null when the TV follows the room (nothing to store). */
export function cleanTvClockView(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const clean = {};
  if (typeof raw.preset_id === 'string' && UUID.test(raw.preset_id)) clean.preset_id = raw.preset_id.toLowerCase();
  if (typeof raw.screen_id === 'string' && SCREEN_ID.test(raw.screen_id)) clean.screen_id = raw.screen_id;
  if (raw.portrait === 'always' || raw.portrait === 'never') clean.portrait = raw.portrait;
  return Object.keys(clean).length ? clean : null;
}

/** This TV's choice from its device settings (null for a preview, a staff screen or an unpaired TV). */
export const tvClockView = deviceConfig => cleanTvClockView(deviceConfig?.config?.clock_view);

/**
 * The screen a TV shows: staff forcing first, then this TV's own screen when
 * the preset has it, then the preset's triggers. Same result shape as
 * resolveClockScreen, with source 'tv' for this TV's own choice.
 */
export function resolveTvClockScreen(displayOptions, facts, { forcedId = null, tvScreenId = null, nowMs = null } = {}) {
  if (!forcedId && tvScreenId) {
    const own = clockScreenList(displayOptions).find(item => item.id === tvScreenId);
    if (own) return { screen: own, source: 'tv', trigger: own.trigger };
  }
  return resolveClockScreen(displayOptions, facts, { forcedId, nowMs });
}

/** Does this TV draw the portrait version? `orientation` is the TV's resolved mounting. */
export function tvClockIsPortrait(view, orientation) {
  if (view?.portrait === 'always') return true;
  if (view?.portrait === 'never') return false;
  return orientation === 'portrait';
}

// Portrait slots on the 12 by 8 snap grid: the timer across the top, the blinds
// under it, four wide slots in two columns below, two narrow slots beside the
// blinds when more tiles are placed, and the last row (strip or tile) beside the QR code.
const PORTRAIT = Object.freeze({
  timer: [0, 0, 12, 3],
  blindsWide: [0, 3, 12, 2],
  blindsNarrow: [0, 3, 8, 2],
  wide: [[0, 5, 6, 1], [6, 5, 6, 1], [0, 6, 6, 1], [6, 6, 6, 1]],
  side: [[8, 3, 4, 1], [8, 4, 4, 1]],
  last: [0, 7, 9, 1],
  qr: [9, 7, 3, 1],
});
const isStrip = id => ['leaders', 'ticker'].includes(clockTile(id)?.form);

/**
 * The generated Portrait version of a landscape layout (null means the
 * default board). Tiles keep their settings and the board keeps its look; a
 * rail tile that does not fit is left off the portrait version only.
 */
export function portraitClockLayout(landscape, displayOptions = {}) {
  const source = effectiveClockLayout({ ...displayOptions, layout: normalizeClockLayout(landscape) || undefined });
  const rails = [...source.zones.left, ...source.zones.right].filter(id => !isStrip(id));
  const strip = source.zones.bottom.find(isStrip) || source.zones.bottom[0] || null;
  // Lists and payouts take the wide slots first; single numbers fill the rest in their order.
  const heavy = rails.filter(id => clockTileWeight(source, id) > 1);
  const light = rails.filter(id => clockTileWeight(source, id) <= 1);
  const ordered = [...heavy, ...light];
  const useSide = ordered.length > PORTRAIT.wide.length;
  const cells = { timer: [...PORTRAIT.timer], blinds: [...(useSide ? PORTRAIT.blindsNarrow : PORTRAIT.blindsWide)], qr: [...PORTRAIT.qr] };
  const slots = [...PORTRAIT.wide, ...(useSide ? PORTRAIT.side : [])];
  const placed = [];
  ordered.slice(0, slots.length).forEach((id, n) => { cells[id] = [...slots[n]]; placed.push(id); });
  if (strip) cells[strip] = [...PORTRAIT.last];
  else if (ordered.length > slots.length) { const extra = ordered[slots.length]; cells[extra] = [...PORTRAIT.last]; placed.push(extra); }
  const keep = new Set(placed);
  const zones = {
    left: source.zones.left.filter(id => keep.has(id)),
    center: [...source.zones.center],
    right: source.zones.right.filter(id => keep.has(id)),
    bottom: strip ? [strip] : [],
  };
  const layout = { version: 3, zones, grid: { cols: 12, rows: 8, cells } };
  if (source.options) {
    const options = Object.fromEntries(Object.entries(source.options).filter(([id]) => keep.has(id) || id === strip || zones.center.includes(id)));
    if (Object.keys(options).length) layout.options = options;
  }
  if (source.look) layout.look = { ...source.look };
  return normalizeClockLayout(layout);
}

/** The stored portrait layout of a screen, or null when it follows its landscape layout. */
export function storedClockPortrait(displayOptions, screenId) {
  const portraits = cleanClockPortraits(displayOptions?.portraits, clockScreenList(displayOptions).map(s => s.id));
  return portraits?.layouts?.[screenId] || null;
}

/**
 * The display options a screen's portrait version is drawn and edited with:
 * the screen's own view with its layout replaced by the stored or generated
 * portrait layout.
 */
export function clockPortraitView(displayOptions, screenId = CLOCK_SCREEN_MAIN_ID) {
  const view = clockScreenView(displayOptions, screenId);
  const layout = storedClockPortrait(displayOptions, screenId) || portraitClockLayout(view.layout, view);
  const { layout: _landscape, ...rest } = view;
  return layout ? { ...rest, layout } : rest;
}

const storePortraits = (displayOptions, layouts) => {
  const { portraits: _old, ...rest } = displayOptions || {};
  const clean = cleanClockPortraits({ version: 1, layouts }, clockScreenList(displayOptions).map(s => s.id));
  return clean ? { ...rest, portraits: clean } : rest;
};

/** Write an edited portrait view back. Only its layout is kept; the landscape screen is untouched. */
export function applyClockPortraitView(displayOptions, screenId, view) {
  const layout = normalizeClockLayout(view?.layout);
  // Reset To Default Layout in portrait means: back to the generated portrait version.
  if (!layout) return resetClockPortrait(displayOptions, screenId);
  const current = cleanClockPortraits(displayOptions?.portraits, clockScreenList(displayOptions).map(s => s.id))?.layouts || {};
  return storePortraits(displayOptions, { ...current, [screenId]: layout });
}

/** Back to the generated portrait version of a screen. */
export function resetClockPortrait(displayOptions, screenId) {
  const current = { ...(cleanClockPortraits(displayOptions?.portraits, clockScreenList(displayOptions).map(s => s.id))?.layouts || {}) };
  delete current[screenId];
  return storePortraits(displayOptions, current);
}
