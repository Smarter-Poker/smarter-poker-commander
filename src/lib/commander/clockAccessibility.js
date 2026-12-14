/**
 * TOURNAMENT CLOCK ACCESSIBILITY (Clock Builder Phase 6, 2026-12-14)
 *
 * Pure colour math and the cue registry the clock board, the builder and the
 * tests share:
 *  - contrastRatio: WCAG 2.x relative luminance contrast between two colours.
 *  - simulateColorVision: how a colour looks to a viewer with protanopia,
 *    deuteranopia or tritanopia (Machado, Oliveira and Fernandes 2009,
 *    severity 1.0, applied in linear RGB).
 *  - CLOCK_HIGH_CONTRAST: the High Contrast board and finish. Pure black fields,
 *    white numerals, silver frames. The stylesheet carries the same values
 *    (tests/unit/clockAccessibility.test.js reads both).
 *  - CLOCK_STATE_CUES: every state the clock or the builder shows by colour also
 *    carries a shape and a label, so no state relies on colour alone.
 *  - CLOCK_LARGE_TEXT: the Larger Text room option, applied by the board's own
 *    fitter and by the readability check.
 */

/** '#rgb', '#rrggbb', '#rrggbbaa' or 'rgb(a)(r, g, b[, a])' to { r, g, b } in 0..255, or null. */
export function parseColor(input) {
  const value = String(input || '').trim();
  let m = /^#([0-9a-f]{3})$/i.exec(value);
  if (m) return { r: parseInt(m[1][0] + m[1][0], 16), g: parseInt(m[1][1] + m[1][1], 16), b: parseInt(m[1][2] + m[1][2], 16) };
  m = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(value);
  if (m) return { r: parseInt(m[1].slice(0, 2), 16), g: parseInt(m[1].slice(2, 4), 16), b: parseInt(m[1].slice(4, 6), 16) };
  m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(value);
  if (m) return { r: Math.round(Number(m[1])), g: Math.round(Number(m[2])), b: Math.round(Number(m[3])) };
  return null;
}

const toHex = ({ r, g, b }) => '#' + [r, g, b].map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
const toLinear = c => { const s = c / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
const fromLinear = v => { const c = Math.max(0, Math.min(1, v)); return 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055); };

/** WCAG relative luminance (0 black to 1 white). */
export function relativeLuminance(color) {
  const rgb = typeof color === 'string' ? parseColor(color) : color;
  if (!rgb) return 0;
  return 0.2126 * toLinear(rgb.r) + 0.7152 * toLinear(rgb.g) + 0.0722 * toLinear(rgb.b);
}

/** WCAG contrast ratio between two colours, 1 to 21. */
export function contrastRatio(a, b) {
  const la = relativeLuminance(a), lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** WCAG thresholds: normal text and large text, AA and AAA. */
export const WCAG = Object.freeze({ AA: 4.5, AA_LARGE: 3, AAA: 7, AAA_LARGE: 4.5, NON_TEXT: 3 });

/** Mix two colours: `amount` of `top` over `base` (an alpha blend). */
export function mixColor(base, top, amount) {
  const a = parseColor(base), b = parseColor(top);
  if (!a || !b) return toHex(a || b || { r: 0, g: 0, b: 0 });
  const t = Math.max(0, Math.min(1, amount));
  return toHex({ r: a.r + (b.r - a.r) * t, g: a.g + (b.g - a.g) * t, b: a.b + (b.b - a.b) * t });
}

// Machado, Oliveira and Fernandes (2009), severity 1.0, linear RGB.
export const COLOR_VISION_TYPES = Object.freeze(['protanopia', 'deuteranopia', 'tritanopia']);
const VISION = Object.freeze({
  protanopia: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  deuteranopia: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.011820, 0.042940, 0.968881]],
  tritanopia: [[1.255528, -0.076749, -0.178779], [-0.078411, 0.930809, 0.147602], [0.004733, 0.691367, 0.303900]],
});

/** The colour as a viewer with the named colour vision deficiency sees it. */
export function simulateColorVision(color, type) {
  const rgb = parseColor(color);
  const m = VISION[type];
  if (!rgb || !m) return rgb ? toHex(rgb) : null;
  const lin = [toLinear(rgb.r), toLinear(rgb.g), toLinear(rgb.b)];
  const out = m.map(row => row[0] * lin[0] + row[1] * lin[1] + row[2] * lin[2]);
  return toHex({ r: fromLinear(out[0]), g: fromLinear(out[1]), b: fromLinear(out[2]) });
}

/** CIE76 colour difference in Lab (D65): about 2.3 is just noticeable, 10 or more is plainly different. */
export function colorDifference(a, b) {
  const lab = color => {
    const rgb = parseColor(color) || { r: 0, g: 0, b: 0 };
    const [r, g, bl] = [toLinear(rgb.r), toLinear(rgb.g), toLinear(rgb.b)];
    const x = (0.4124 * r + 0.3576 * g + 0.1805 * bl) / 0.95047, y = 0.2126 * r + 0.7152 * g + 0.0722 * bl, z = (0.0193 * r + 0.1192 * g + 0.9505 * bl) / 1.08883;
    const f = t => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
    return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))];
  };
  const [l1, a1, b1] = lab(a), [l2, a2, b2] = lab(b);
  return Math.hypot(l1 - l2, a1 - a2, b1 - b2);
}

/**
 * High Contrast: pure black fields, white numerals and words, silver frames with
 * stronger edges. `band` is the heading band face, `frame` the bevelled silver
 * border stops. The stylesheet (TournamentClockBoard.module.css) uses these values.
 */
export const CLOCK_HIGH_CONTRAST = Object.freeze({
  field: '#000000',
  text: '#ffffff',
  band: Object.freeze(['#2b3138', '#0a0c0f', '#000000']),
  frame: Object.freeze(['#ffffff', '#9aa6b2', '#f4f8fc', '#6d7884', '#ffffff', '#aeb8c3']),
  edge: '3px',
});

/**
 * Every state the clock or the builder shows by colour, with the shape and the
 * words that carry it without colour. `shape` names the icon drawn beside the
 * words; no two states that can share a place use the same shape.
 */
export const CLOCK_STATE_CUES = Object.freeze({
  registration_open: Object.freeze({ label: 'Registration Open', shape: 'circle_check', place: 'timer' }),
  registration_closed: Object.freeze({ label: 'Registration Closed', shape: 'circle_slash', place: 'timer' }),
  on_break: Object.freeze({ label: 'Break', shape: 'cup', place: 'status' }),
  paused: Object.freeze({ label: 'Paused', shape: 'pause_bars', place: 'status' }),
  hand_for_hand: Object.freeze({ label: 'Hand For Hand', shape: 'hand', place: 'status' }),
  in_money: Object.freeze({ label: 'In The Money', shape: 'trophy', place: 'tile' }),
  near_bubble: Object.freeze({ label: 'Near The Bubble', shape: 'target', place: 'rule' }),
  final_table: Object.freeze({ label: 'Final Table', shape: 'crown', place: 'rule' }),
  before_color_up: Object.freeze({ label: 'Level Before Color Up', shape: 'layers', place: 'rule' }),
  hard_to_read: Object.freeze({ label: 'Hard To Read', shape: 'triangle_alert', place: 'editor' }),
});

/** The cue key for a Show When rule (registration open, break, money and the rest), or null for Always. */
export const showWhenCue = rule => ({ registration_open: 'registration_open', near_bubble: 'near_bubble', in_money: 'in_money',
  on_break: 'on_break', final_table: 'final_table', before_color_up: 'before_color_up' })[rule] || null;

/** The state cue for a status band text the clock shows (English or Spanish), or null. */
export function clockStatusCue(text) {
  const value = String(text || '').toLowerCase();
  if (!value) return null;
  if (/break|descanso/.test(value)) return 'on_break';
  if (/paused|pausad|pausa/.test(value)) return 'paused';
  if (/hand for hand|mano por mano/.test(value)) return 'hand_for_hand';
  return null;
}

/** The state cue for the registration band text (English or Spanish), or null. */
export function clockRegistrationCue(text) {
  const value = String(text || '').toLowerCase();
  if (!value) return null;
  return /closed|cerrad/.test(value) ? 'registration_closed' : 'registration_open';
}

/**
 * Larger Text: nothing is drawn below the Standard size, every caption and number
 * grows by `scale` where the tile has room (the fitter still keeps the words inside
 * their frame), list tiles show fewer, larger rows, and the readability check asks
 * for `need` times the usual minimum, for older eyes.
 */
export const CLOCK_LARGE_TEXT = Object.freeze({ scale: 1.25, need: 1.25 });

/**
 * A room's own words with the second-language version it typed: custom tile
 * labels and custom text on bilingual TVs (modes of tvBilingual.js: off, rotate,
 * dual, es). The room's Spanish is used as written, never run through the
 * dictionary. Without a Spanish version the English is shown in every mode.
 */
export function formatRoomBilingualText(en, es, mode = 'off', activeLocale = 'en') {
  const english = typeof en === 'string' ? en : String(en ?? '');
  const spanish = typeof es === 'string' ? es.trim() : '';
  const raw = String(mode || '').trim().toLowerCase();
  const clean = raw === 'bilingual' ? 'rotate' : raw === 'en' ? 'off' : ['rotate', 'dual', 'es'].includes(raw) ? raw : 'off';
  if (!spanish || clean === 'off') return english;
  if (clean === 'es') return spanish;
  if (clean === 'rotate') return activeLocale === 'es' ? spanish : english;
  if (spanish.toLowerCase() === english.trim().toLowerCase()) return english;
  return `${english} / ${spanish}`;
}
