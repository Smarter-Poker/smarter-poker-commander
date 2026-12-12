/**
 * #SMARTERDESIGN APPROVED COLOURS FOR EVERY SAVED COLOUR SETTING (2026-11-28)
 *
 * Dan's #SMARTERDESIGN law (World Hub docs/SMARTERDESIGN.md) prohibits
 * green, yellow, gold, amber, purple, violet, lavender, pink and magenta anywhere.
 * PR #166 moved every colour written in source to the approved tokens, but four
 * editors still offered a free browser colour wheel (clock presets, chip
 * denominations, game types, the waitlist desk theme) and the boards painted
 * whatever had been saved. One click on the wheel, or any colour saved before
 * the migration, put a banned hue straight back on a TV board.
 *
 * The fix has two halves and both live here:
 *  1. SD_SWATCHES is the only set an editor may offer (SdSwatchPicker renders
 *     it as real buttons), so a new banned value cannot be chosen.
 *  2. normalizeSdColor() runs on every read of a saved colour. A banned hue
 *     becomes the approved colour nearest in lightness, so a stored value from
 *     before this change renders in-palette without touching the database;
 *     the next save through the picker stores the approved value.
 *
 * Runtime normalisation helpers live in src/lib/commander/sdPaletteRuntime.js
 * and are re-exported here so existing callers keep working unchanged.
 */
import {
  parseColor,
  rgbToHsl,
  isBannedColor,
  normalizeSdColor,
  normalizeSdColors,
  DESK_COLOR_KEYS,
  CLOCK_THEME_KEYS,
} from './sdPaletteRuntime';

export {
  parseColor,
  rgbToHsl,
  isBannedColor,
  normalizeSdColor,
  normalizeSdColors,
  DESK_COLOR_KEYS,
  CLOCK_THEME_KEYS,
};

/**
 * The approved swatches, in picker order. `role`: 'neutral' (white, silvers,
 * black), 'semantic' (red for alerts), none for the blues.
 */
export const SD_SWATCHES = Object.freeze([
  { hex: '#FFFFFF', label: 'White', role: 'neutral' },
  { hex: '#F2F7FF', label: 'Frost', role: 'neutral' },
  { hex: '#BDD0E2', label: 'Silver', role: 'neutral' },
  { hex: '#7F97B0', label: 'Steel', role: 'neutral' },
  { hex: '#445E77', label: 'Slate', role: 'neutral' },
  { hex: '#86DAFF', label: 'Ice' },
  { hex: '#22D3EE', label: 'Cyan' },
  { hex: '#38BDF8', label: 'Sky' },
  { hex: '#5AA9FF', label: 'Light Blue' },
  { hex: '#3A8FC0', label: 'Azure' },
  { hex: '#1981EC', label: 'Cobalt' },
  { hex: '#0C55C0', label: 'Royal Blue' },
  { hex: '#07377E', label: 'Deep Cobalt' },
  { hex: '#122B46', label: 'Navy' },
  { hex: '#132A42', label: 'Deep Blue' },
  { hex: '#0D192E', label: 'Midnight' },
  { hex: '#0A1829', label: 'Surface' },
  { hex: '#040D18', label: 'Ink' },
  { hex: '#000000', label: 'Black', role: 'neutral' },
  { hex: '#EF4444', label: 'Red', role: 'semantic' },
  { hex: '#2A0A0A', label: 'Deep Red', role: 'semantic' },
].map(Object.freeze));

const APPROVED = new Set(SD_SWATCHES.map((s) => s.hex));
export function isApprovedSwatch(value) {
  return typeof value === 'string' && APPROVED.has(value.trim().toUpperCase());
}

/** Clock preset display options: each chip denomination's colour. */
export function normalizeClockDisplayOptions(opts) {
  if (!opts || typeof opts !== 'object' || !Array.isArray(opts.chip_denominations)) return opts;
  return { ...opts, chip_denominations: opts.chip_denominations.map((ch) => (ch && typeof ch === 'object' ? { ...ch, color: normalizeSdColor(ch.color) } : ch)) };
}

/** A saved clock preset with every colour it carries normalised (theme + chip colours). */
export function normalizeClockPreset(preset) {
  if (!preset || typeof preset !== 'object') return preset;
  return {
    ...preset,
    theme: preset.theme ? normalizeSdColors(preset.theme, CLOCK_THEME_KEYS) : preset.theme,
    display_options: normalizeClockDisplayOptions(preset.display_options),
  };
}
