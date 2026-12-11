/**
 * The SmarterDesign standard look for the waitlist TV board (2026-12-11,
 * lane 2): ink background, cobalt headers, silver and frost text. Every value
 * is an approved SD_SWATCHES colour. Applying it changes only the six colour
 * keys of desk_customization; logo, ticker, game types and font size are kept.
 * Pure.
 */
import { DESK_COLOR_KEYS } from './sdPalette';

export const SMARTERDESIGN_WAITLIST_COLORS = Object.freeze({
  headerColor: '#2D53D3', // Commander Blue (the Add Table key face; no baby blue, 2026-12-11)
  accentColor: '#BDD0E2', // Silver
  bgColor: '#040D18', // Ink
  cardBgColor: '#0A1829', // Surface
  textColor: '#F2F7FF', // Frost
  borderColor: '#445E77', // Slate
});

/** `custom` with the six board colours set to the standard; nothing else changes. */
export function applySmarterDesignWaitlistColors(custom) {
  const next = { ...(custom || {}) };
  for (const key of DESK_COLOR_KEYS) next[key] = SMARTERDESIGN_WAITLIST_COLORS[key];
  return next;
}

/** True when the six colours already match the standard. */
export function isSmarterDesignWaitlistColors(custom) {
  return DESK_COLOR_KEYS.every((k) => String(custom?.[k] || '').toUpperCase() === SMARTERDESIGN_WAITLIST_COLORS[k]);
}
