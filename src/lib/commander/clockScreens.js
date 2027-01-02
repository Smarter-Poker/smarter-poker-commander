/**
 * TOURNAMENT CLOCK SCREENS (Clock Builder Phase 4, 2026-12-13)
 *
 * A preset can hold several screens (stored shape and validator: clockLayout.js,
 * `cleanClockScreens`). This module owns everything else about them, pure and
 * client-safe, so the TV, the editor preview and the tests share one set of rules:
 *  - views: the display options one screen is drawn and edited with;
 *  - choosing: which screen a clock shows (resolveClockScreen);
 *  - editing: add, rename, reorder, duplicate, delete and set a trigger;
 *  - the starting layout of each built-in screen kind.
 *
 * WHICH SCREEN SHOWS (owner rule, 2027-01-02: a tournament clock never changes page by itself):
 * the Main Clock, always, unless a TV is set to one of the other screens in its own
 * settings (clockTvView.js). A saved screen keeps its `trigger` and `seconds`; nothing switches on them.
 * A preset without screens is one Main Clock.
 */
import {
  CLOCK_SCREEN_KINDS, CLOCK_SCREEN_MAIN_ID, CLOCK_SCREEN_MAX, CLOCK_SCREEN_NAME_MAX, CLOCK_SCREEN_SECONDS_DEFAULT,
  CLOCK_TILES, CLOCK_ZONES, cleanClockScreens, clockScreenKind, effectiveClockLayout,
  factoryClockLayout, normalizeClockLayout, sanitizeClockText,
} from './clockLayout';

const MAIN = Object.freeze({ id: CLOCK_SCREEN_MAIN_ID, kind: 'main', name: 'Main Clock', trigger: 'rotation', seconds: CLOCK_SCREEN_SECONDS_DEFAULT });

/** The preset's screens, in order. Always at least the Main Clock. */
export function clockScreenList(displayOptions) {
  return cleanClockScreens(displayOptions?.screens)?.list || [{ ...MAIN }];
}

/** Does this preset have more than its Main Clock? */
export const hasClockScreens = displayOptions => Boolean(cleanClockScreens(displayOptions?.screens));

const FLAGGED = CLOCK_TILES.filter(tile => tile.flag);

/**
 * The display options one screen is drawn and edited with. The Main Clock is
 * the preset itself. Another screen uses its own layout, and the four tiles that
 * also have a Display Options switch follow that screen's own placement, so a
 * screen shows exactly the tiles it places whatever the Main Clock switched off.
 */
export function clockScreenView(displayOptions, screenId) {
  const options = displayOptions || {};
  const screen = clockScreenList(options).find(item => item.id === screenId);
  if (!screen || screen.kind === 'main') return options;
  const layout = screen.layout || null;
  const placed = new Set(CLOCK_ZONES.flatMap(zone => (layout || factoryClockLayout()).zones[zone.id]));
  const view = { ...options };
  delete view.layout;
  if (layout) view.layout = layout;
  for (const tile of FLAGGED) view[tile.flag] = placed.has(tile.id);
  return view;
}

function storeScreens(displayOptions, list) {
  const { screens: _old, ...rest } = displayOptions || {};
  const screens = cleanClockScreens({ version: 1, list });
  return screens ? { ...rest, screens } : rest;
}

/**
 * Write an edited screen view back. The Main Clock's view is the preset itself.
 * For another screen only its layout is kept: the switches in the view are that
 * screen's own placement and never change the Main Clock's.
 */
export function applyClockScreenView(displayOptions, screenId, view) {
  const list = clockScreenList(displayOptions);
  const index = list.findIndex(item => item.id === screenId);
  if (index < 0 || list[index].kind === 'main') return view;
  // A view saved as "switches only" still means a layout for this screen: read it back through its switches.
  const layout = normalizeClockLayout(view?.layout || effectiveClockLayout(view || {}));
  const next = list.map((item, i) => {
    if (i !== index) return item;
    const { layout: _old, ...rest } = item;
    return layout ? { ...rest, layout } : rest;
  });
  return storeScreens(displayOptions, next);
}

// The zones of a starting layout; every other zone is empty.
const zones = ({ left = [], center = ['next_level'], right = [], bottom = [] }) => ({ left, center, right, bottom });
const zoneLayout = (spec, options = null) => {
  const layout = { version: 1, zones: zones(spec) };
  if (options) layout.options = options;
  return normalizeClockLayout(layout);
};

/** The starting layout of a built-in screen kind (null: the default board). */
export function clockScreenKindLayout(kind) {
  switch (kind) {
    case 'pre_start': return zoneLayout({
      left: ['starts_in', 'start_time', 'buy_in'], right: ['prize_pool', 'total_entries', 'starting_stack', 'late_registration'], bottom: ['custom_text'],
    }, { starts_in: { size: 'large', finish: 'cobalt' }, custom_text: { text: 'Welcome · {total_entries} Players Registered · Good Luck' } });
    case 'break': return zoneLayout({
      left: ['color_up_notice', 'players_remaining', 'average_stack'], right: ['sponsor_logos', 'chip_counts'], bottom: ['chip_leaders'],
    }, { color_up_notice: { size: 'large', finish: 'teal_edge' } });
    case 'final_table': return zoneLayout({
      left: ['seat_map'], right: ['players_remaining', 'payouts', 'next_payout'], bottom: ['chip_leaders'],
    }, { seat_map: { finish: 'cobalt' } });
    case 'payouts': return zoneLayout({
      left: ['prize_pool', 'places_paid', 'first_place', 'players_to_money'], right: ['payouts'], bottom: ['chip_leaders'],
    }, { payouts: { size: 'large' } });
    case 'seating': return zoneLayout({
      left: ['tables_remaining', 'players_remaining', 'average_stack'], right: ['seat_map', 'seating'], bottom: ['chip_leaders'],
    });
    // The schedule takes a tall column of its own on the snap grid, beside the clock.
    case 'schedule': return normalizeClockLayout({
      version: 3, zones: zones({ left: ['next_break', 'elapsed_time'], right: ['blind_schedule'] }),
      options: { blind_schedule: { size: 'large', finish: 'cobalt' } },
      grid: { cols: 12, rows: 8, cells: { timer: [0, 0, 7, 4], blinds: [0, 4, 7, 2], next_break: [0, 6, 3, 2], elapsed_time: [3, 6, 4, 2], blind_schedule: [7, 0, 5, 6], qr: [7, 6, 5, 2] } },
    });
    default: return null;
  }
}

const newId = (list, kind) => {
  const used = new Set(list.map(item => item.id));
  const base = kind.replace(/[^a-z0-9_-]/g, '').slice(0, 18) || 'screen';
  for (let n = 1; n < 100; n++) { const id = `${base}-${n}`; if (!used.has(id)) return id; }
  return `screen-${Date.now().toString(36).slice(-8)}`;
};

/** Add a built-in screen kind at the end. Returns { displayOptions, id } or null when the preset is full. */
export function addClockScreen(displayOptions, kindId) {
  const kind = clockScreenKind(kindId);
  const list = clockScreenList(displayOptions);
  if (!kind || kind.id === 'main' || list.length >= CLOCK_SCREEN_MAX) return null;
  const id = newId(list, kind.id);
  const layout = clockScreenKindLayout(kind.id);
  const screen = { id, kind: kind.id, name: kind.label, trigger: kind.trigger, ...(kind.trigger === 'rotation' ? { seconds: CLOCK_SCREEN_SECONDS_DEFAULT } : null), ...(layout ? { layout } : null) };
  return { displayOptions: storeScreens(displayOptions, [...list, screen]), id };
}

/** Change one screen's name, trigger or seconds. Unknown values fall back to the validator's defaults. */
export function updateClockScreen(displayOptions, screenId, patch) {
  const list = clockScreenList(displayOptions).map(item => {
    if (item.id !== screenId) return item;
    const next = { ...item, ...patch };
    if (typeof patch?.name === 'string') next.name = sanitizeClockText(patch.name).slice(0, CLOCK_SCREEN_NAME_MAX).trim() || clockScreenKind(item.kind).label;
    if (next.trigger === 'rotation' && !Number.isFinite(Number(next.seconds))) next.seconds = CLOCK_SCREEN_SECONDS_DEFAULT;
    return next;
  });
  return storeScreens(displayOptions, list);
}

/** Move a screen one place earlier (-1) or later (+1). */
export function moveClockScreen(displayOptions, screenId, step) {
  const list = [...clockScreenList(displayOptions)];
  const index = list.findIndex(item => item.id === screenId);
  const to = index + step;
  if (index < 0 || to < 0 || to >= list.length) return displayOptions;
  [list[index], list[to]] = [list[to], list[index]];
  return storeScreens(displayOptions, list);
}

/**
 * Duplicate a screen just after itself. The Main Clock's copy is a Custom
 * screen with the Main Clock's layout. Returns { displayOptions, id } or null.
 */
export function duplicateClockScreen(displayOptions, screenId) {
  const list = clockScreenList(displayOptions);
  const index = list.findIndex(item => item.id === screenId);
  if (index < 0 || list.length >= CLOCK_SCREEN_MAX) return null;
  const source = list[index];
  const kind = source.kind === 'main' ? 'custom' : source.kind;
  const id = newId(list, kind);
  const layout = source.kind === 'main' ? normalizeClockLayout(effectiveClockLayout(displayOptions || {})) : source.layout || null;
  const name = `${source.name.slice(0, CLOCK_SCREEN_NAME_MAX - 7)} (Copy)`;
  const { layout: _old, ...rest } = source;
  const copy = { ...rest, id, kind, name, ...(layout ? { layout } : null) };
  const next = [...list.slice(0, index + 1), copy, ...list.slice(index + 1)];
  return { displayOptions: storeScreens(displayOptions, next), id };
}

/** Delete a screen. The Main Clock cannot be deleted. */
export function deleteClockScreen(displayOptions, screenId) {
  if (screenId === CLOCK_SCREEN_MAIN_ID) return displayOptions;
  return storeScreens(displayOptions, clockScreenList(displayOptions).filter(item => item.id !== screenId));
}

/** The screen a clock shows: the one asked for (`screenId`) when the preset has it, else the Main Clock. */
export function resolveClockScreen(displayOptions, screenId = null) {
  const list = clockScreenList(displayOptions);
  return (screenId && list.find(item => item.id === screenId)) || list.find(item => item.kind === 'main') || list[0];
}

export { CLOCK_SCREEN_KINDS };
