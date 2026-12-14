/**
 * Clock preset locking, sharing between rooms and usage counts (2026-12-13,
 * Tournament Clock Builder). Pure and client-safe: the clock-presets API, the
 * share and usage routes, the gallery and the editor all use these rules, so
 * the server and the screen agree on who may change a locked preset and on
 * what an imported or copied preset may carry.
 *
 * Storage: two server-owned keys inside `display_options` (jsonb, no
 * migration):
 *   lock:  { locked: true, by_role, at }
 *   usage: { saves, loads, last_saved_at, last_loaded_at, tiles: { tile_id: loads } }
 * A client can never write either key directly; the API strips them from every
 * body and carries the stored values forward. Neither holds player data.
 */
import { CLOCK_SCREEN_MAIN_ID, CLOCK_TILES, cleanClockPortraits, cleanClockScreens, effectiveClockLayout, factoryClockLayout, normalizeClockLayout } from './clockLayout';
import { cleanClockMoments } from './clockMoments';
import { normalizeSdColor } from './sdPaletteRuntime';

export const CLOCK_PRESET_LOCK_ROLES = Object.freeze(['owner', 'manager', 'admin']);
export const CLOCK_PRESET_SUPERVISOR_ROLES = Object.freeze(['owner', 'manager', 'admin', 'dualrate', 'floor']);
// `schedule` (Scheduled Layouts, clockPresetSchedule.js) is written only through the API's own `schedule` field.
export const CLOCK_PRESET_SERVER_KEYS = Object.freeze(['lock', 'usage', 'schedule']);
export const CLOCK_PRESET_EXPORT_FORMAT = 'smarter-poker-clock-preset';
export const CLOCK_PRESET_EXPORT_VERSION = 1;
export const CLOCK_PRESET_IMPORT_MAX_BYTES = 64 * 1024;
export const CLOCK_PRESET_LOCKED_MESSAGE = 'This Preset Is Locked. Only An Owner Or Manager Can Change It';

const roleOf = staff => String(staff?.role || '').toLowerCase();
const plainObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

export function mayManageClockPresetLocks(staff) {
  return CLOCK_PRESET_LOCK_ROLES.includes(roleOf(staff));
}

export function isClockPresetLocked(preset) {
  return preset?.display_options?.lock?.locked === true;
}

/** Whether this staff member may change the preset's content, name, layout or delete it. */
export function mayEditClockPreset(staff, preset) {
  if (!CLOCK_PRESET_SUPERVISOR_ROLES.includes(roleOf(staff))) return false;
  return !isClockPresetLocked(preset) || mayManageClockPresetLocks(staff);
}

/** Display options as a client sent them, without the server-owned keys. */
export function withoutServerKeys(options) {
  if (!plainObject(options)) return options;
  const out = { ...options };
  for (const key of CLOCK_PRESET_SERVER_KEYS) delete out[key];
  return out;
}

/** Carry the stored lock and usage onto display options about to be written. */
export function withServerKeys(options, stored) {
  const out = { ...(plainObject(options) ? options : {}) };
  for (const key of CLOCK_PRESET_SERVER_KEYS) {
    if (plainObject(stored?.[key])) out[key] = stored[key];
  }
  return out;
}

export function lockedDisplayOptions(stored, locked, role, nowIso = new Date().toISOString()) {
  const out = { ...(plainObject(stored) ? stored : {}) };
  if (locked) out.lock = { locked: true, by_role: CLOCK_PRESET_LOCK_ROLES.includes(role) ? role : 'manager', at: nowIso };
  else delete out.lock;
  return out;
}

const count = value => (Number.isSafeInteger(value) && value > 0 ? value : 0);
const isoOrNull = value => (typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? value : null);

export function readClockPresetUsage(preset) {
  const raw = plainObject(preset?.display_options?.usage) ? preset.display_options.usage : {};
  const tiles = {};
  if (plainObject(raw.tiles)) {
    for (const tile of CLOCK_TILES) if (count(raw.tiles[tile.id])) tiles[tile.id] = count(raw.tiles[tile.id]);
  }
  return {
    saves: count(raw.saves),
    loads: count(raw.loads),
    last_saved_at: isoOrNull(raw.last_saved_at),
    last_loaded_at: isoOrNull(raw.last_loaded_at),
    tiles,
  };
}

// Every tile a preset places, once each: its Main Clock and (Phase 4) its other screens.
function presetTileIds(displayOptions) {
  const options = displayOptions || {};
  const layouts = [effectiveClockLayout(options), ...(cleanClockScreens(options.screens)?.list || [])
    .filter(screen => screen.kind !== 'main').map(screen => (screen.layout ? effectiveClockLayout({ layout: screen.layout, show_chip_colors: true }) : factoryClockLayout()))];
  return new Set(layouts.flatMap(layout => Object.values(layout.zones).flat()));
}

/**
 * The next usage record. `save` counts an editor save; `load` counts a clock
 * screen loading the preset and adds one to every tile that screen shows.
 */
export function nextClockPresetUsage(displayOptions, kind, nowIso = new Date().toISOString()) {
  const usage = readClockPresetUsage({ display_options: displayOptions });
  if (kind === 'save') {
    usage.saves += 1;
    usage.last_saved_at = nowIso;
  } else if (kind === 'load') {
    usage.loads += 1;
    usage.last_loaded_at = nowIso;
    for (const id of presetTileIds(displayOptions)) usage.tiles[id] = (usage.tiles[id] || 0) + 1;
  }
  return usage;
}

/** Latest save or screen load, or null when the preset was never used. */
export function clockPresetLastUsed(preset) {
  const usage = readClockPresetUsage(preset);
  const times = [usage.last_saved_at, usage.last_loaded_at].filter(Boolean);
  if (!times.length) return null;
  return times.reduce((a, b) => (Date.parse(a) >= Date.parse(b) ? a : b));
}

export function formatClockLastUsed(iso, now = Date.now()) {
  if (!iso) return 'Never';
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return 'Never';
  const minutes = Math.floor(Math.max(0, now - ms) / 60000);
  if (minutes < 1) return 'Just Now';
  if (minutes < 60) return `${minutes} Min Ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} Hr Ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} ${days === 1 ? 'Day' : 'Days'} Ago`;
  return new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

/**
 * Which tiles the room uses: how many of its presets place each tile, and how
 * many clock screen loads showed it. Sorted by loads, then presets.
 */
export function summarizeClockTileUsage(presets) {
  const rows = new Map(CLOCK_TILES.map(tile => [tile.id, { id: tile.id, label: tile.label, presets: 0, loads: 0 }]));
  let loads = 0;
  for (const preset of presets || []) {
    const usage = readClockPresetUsage(preset);
    loads += usage.loads;
    for (const id of presetTileIds(withoutServerKeys(preset?.display_options))) rows.get(id).presets += 1;
    for (const [id, n] of Object.entries(usage.tiles)) rows.get(id).loads += n;
  }
  const tiles = [...rows.values()]
    .filter(row => row.presets || row.loads)
    .sort((a, b) => b.loads - a.loads || b.presets - a.presets || a.label.localeCompare(b.label));
  return { presets: (presets || []).length, loads, tiles };
}

// ---------------------------------------------------------------------------
// Export and import
// ---------------------------------------------------------------------------

const BOOLEAN_KEYS = Object.freeze([
  'show_prize_pool', 'show_payouts', 'show_icm', 'show_chip_chop', 'show_chip_colors', 'show_next_round',
  'show_schedule_preview', 'show_seating', 'screen_cycle_enabled', 'sound_level_change', 'sound_break',
  'sound_final_table', 'voice_announcements', 'burn_in_prevention',
]);
const TOKEN_KEYS = Object.freeze(['announcer_voice', 'sound_pack']);
const IMAGE_KEYS = Object.freeze(['logo_url', 'background_image_url']);
const THEME_KEYS = Object.freeze(['background', 'text', 'accent', 'blinds', 'headerBg']);
const SAFE_COLOR = /^(#[0-9a-f]{3,8}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(,\s*(0|1|0?\.\d+)\s*)?\))$/i;
const SAFE_TOKEN = /^[a-z0-9_-]{1,40}$/i;
// Smarter Poker hosts whose image paths are scoped to a venue.
const OWN_IMAGE_HOSTS = [/\.supabase\.co$/i, /(^|\.)smarter\.poker$/i];

function safeColor(value) {
  if (typeof value !== 'string' || value.length > 64 || !SAFE_COLOR.test(value.trim())) return undefined;
  return normalizeSdColor(value.trim());
}

/**
 * An image reference that may travel to the target room. Only https. A file in
 * Smarter Poker storage is kept only when its path is scoped to the target
 * venue; another room's upload is dropped.
 */
export function clockImageForVenue(value, targetVenueId) {
  if (typeof value !== 'string' || !value.trim() || value.length > 2048) return undefined;
  let url;
  try { url = new URL(value.trim()); } catch { return undefined; }
  if (url.protocol !== 'https:' || url.username || url.password) return undefined;
  if (OWN_IMAGE_HOSTS.some(host => host.test(url.hostname))) {
    const segments = url.pathname.split('/').map(segment => decodeURIComponent(segment));
    if (targetVenueId === undefined || targetVenueId === null || !segments.includes(String(targetVenueId))) return undefined;
  }
  return url.toString();
}

function cleanChips(raw) {
  if (!Array.isArray(raw)) return undefined;
  const chips = [];
  for (const chip of raw.slice(0, 20)) {
    if (!plainObject(chip)) continue;
    const value = Number(chip.value);
    const color = safeColor(chip.color);
    if (!Number.isFinite(value) || value <= 0 || value > 1e12 || !color) continue;
    const label = typeof chip.label === 'string' ? chip.label.trim().slice(0, 20) : String(value);
    chips.push({ value, color, label });
  }
  return chips;
}

/**
 * A theme and display options from outside this room (an imported file or a
 * copy from another room), rebuilt key by key: only known keys of the right
 * type survive, colours are approved, the layout goes through the one layout
 * validator, and images not scoped to the target venue are dropped.
 */
export function sanitizeForeignClockPreset(raw, targetVenueId) {
  const source = plainObject(raw) ? raw : {};
  const name = typeof source.name === 'string' ? source.name.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80) : '';
  const theme = {};
  if (plainObject(source.theme)) {
    for (const key of THEME_KEYS) {
      const color = safeColor(source.theme[key]);
      if (color) theme[key] = color;
    }
  }
  const options = plainObject(source.display_options) ? source.display_options : {};
  const display = {};
  for (const key of BOOLEAN_KEYS) if (typeof options[key] === 'boolean') display[key] = options[key];
  for (const key of TOKEN_KEYS) if (typeof options[key] === 'string' && SAFE_TOKEN.test(options[key])) display[key] = options[key];
  const interval = Number(options.screen_cycle_interval);
  if (Number.isInteger(interval) && interval >= 5 && interval <= 3600) display.screen_cycle_interval = interval;
  for (const key of IMAGE_KEYS) {
    const image = clockImageForVenue(options[key], targetVenueId);
    if (image) display[key] = image;
  }
  const chips = cleanChips(options.chip_denominations);
  if (chips && chips.length) display.chip_denominations = chips;
  const layout = normalizeClockLayout(options.layout);
  if (layout) display.layout = layout;
  // Phase 4: the preset's other screens, through the same validator. The tournament types a
  // preset is used for belong to its room, like being the default, and are not carried.
  const screens = cleanClockScreens(options.screens);
  if (screens) display.screens = screens;
  // 2026-12-14: moment animation settings and edited portrait versions travel with the preset.
  const moments = cleanClockMoments(options.moments);
  if (moments) display.moments = moments;
  const portraits = cleanClockPortraits(options.portraits, [CLOCK_SCREEN_MAIN_ID, ...(screens?.list || []).map(screen => screen.id)]);
  if (portraits) display.portraits = portraits;
  return { name, theme, display_options: display };
}

/** The file a room downloads: content only, no ids, lock, usage or venue. */
export function buildClockPresetExport(preset, nowIso = new Date().toISOString()) {
  const clean = sanitizeForeignClockPreset({
    name: preset?.name,
    theme: preset?.theme,
    display_options: withoutServerKeys(preset?.display_options),
  }, preset?.venue_id);
  return {
    format: CLOCK_PRESET_EXPORT_FORMAT,
    version: CLOCK_PRESET_EXPORT_VERSION,
    exported_at: nowIso,
    preset: clean,
  };
}

export function clockPresetExportFileName(name) {
  const slug = String(name || 'clock-preset').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  return `${slug || 'clock-preset'}.clock.json`;
}

/**
 * Read an import: text or an already parsed object. Returns
 * { ok: true, preset } or { ok: false, error } with a Title Case message.
 */
export function parseClockPresetImport(input, targetVenueId) {
  let data = input;
  if (typeof input === 'string') {
    if (input.length > CLOCK_PRESET_IMPORT_MAX_BYTES) return { ok: false, error: 'This File Is Too Large For A Clock Preset' };
    try { data = JSON.parse(input); } catch { return { ok: false, error: 'This File Is Not A Clock Preset' }; }
  }
  if (!plainObject(data) || data.format !== CLOCK_PRESET_EXPORT_FORMAT || !plainObject(data.preset)) {
    return { ok: false, error: 'This File Is Not A Clock Preset' };
  }
  if (data.version !== CLOCK_PRESET_EXPORT_VERSION) return { ok: false, error: 'This Clock Preset File Version Is Not Supported' };
  const preset = sanitizeForeignClockPreset(data.preset, targetVenueId);
  if (!preset.name) return { ok: false, error: 'The Imported Preset Has No Name' };
  return { ok: true, preset };
}
