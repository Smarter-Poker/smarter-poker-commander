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
 * Values come from styles/smarterdesign.css (--sd-ink, --sd-surface,
 * --sd-text, --sd-silver, --sd-ice, --sd-line, the cobalt stops) and the
 * targets of scripts/smarterdesign-palette.mjs.
 */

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
  // No baby blue (owner direction 2026-12-11): the blues are the Add Table
  // key's own (highlight, face, deep face). Ice, Cyan, Sky, Light Blue and the
  // light Cobalt and Azure are no longer offered. A value saved before keeps rendering
  // as saved (venue settings are the venue's), and shows no swatch selected.
  { hex: '#3B71E5', label: 'Key Blue' },
  { hex: '#2D53D3', label: 'Commander Blue' },
  { hex: '#0C55C0', label: 'Royal Blue' },
  { hex: '#07377E', label: 'Deep Cobalt' },
  { hex: '#101D51', label: 'Deep Key' },
  { hex: '#122B46', label: 'Navy' },
  { hex: '#132A42', label: 'Deep Blue' },
  { hex: '#0D192E', label: 'Midnight' },
  { hex: '#0A1829', label: 'Surface' },
  { hex: '#040D18', label: 'Ink' },
  { hex: '#000000', label: 'Black', role: 'neutral' },
  { hex: '#EF4444', label: 'Red', role: 'semantic' },
  { hex: '#2A0A0A', label: 'Deep Red', role: 'semantic' },
].map(Object.freeze));

/** A banned hue is replaced by one of the blues, so emphasis stays emphasis. */
const REPLACEMENTS = SD_SWATCHES.filter((s) => !s.role);

// CSS colour names a saved setting might hold, as [r, g, b]. Written as numbers,
// not hex, so scripts/smarterdesign-palette.mjs has nothing here to rewrite.
const NAMED = {
  green: [0, 128, 0], lime: [0, 255, 0], limegreen: [50, 205, 50], forestgreen: [34, 139, 34],
  darkgreen: [0, 100, 0], palegreen: [152, 251, 152], lightgreen: [144, 238, 144],
  seagreen: [46, 139, 87], darkseagreen: [143, 188, 143], mediumseagreen: [60, 179, 113],
  springgreen: [0, 255, 127], mediumspringgreen: [0, 250, 154], greenyellow: [173, 255, 47],
  yellowgreen: [154, 205, 50], lawngreen: [124, 252, 0], chartreuse: [127, 255, 0],
  olive: [128, 128, 0], darkolivegreen: [85, 107, 47], olivedrab: [107, 142, 35],
  aquamarine: [127, 255, 212], mediumaquamarine: [102, 205, 170], mintcream: [245, 255, 250],
  paleturquoise: [175, 238, 238], darkcyan: [0, 139, 139],
  darkslategray: [47, 79, 79], darkslategrey: [47, 79, 79], honeydew: [240, 255, 240], teal: [0, 128, 128], turquoise: [64, 224, 208],
  mediumturquoise: [72, 209, 204], lightseagreen: [32, 178, 170],
  yellow: [255, 255, 0], gold: [255, 215, 0], goldenrod: [218, 165, 32], darkgoldenrod: [184, 134, 11],
  orange: [255, 165, 0], amber: [255, 191, 0], khaki: [240, 230, 140], purple: [128, 0, 128],
  violet: [238, 130, 238], darkviolet: [148, 0, 211], blueviolet: [138, 43, 226], lavender: [230, 230, 250],
  pink: [255, 192, 203], hotpink: [255, 105, 180], deeppink: [255, 20, 147], magenta: [255, 0, 255],
  fuchsia: [255, 0, 255], orchid: [218, 112, 214], plum: [221, 160, 221], indigo: [75, 0, 130],
  white: [255, 255, 255], black: [0, 0, 0],
};

/** Parse #RGB, #RRGGBB, #RRGGBBAA, rgb()/rgba() or a known name. Null if not a colour we read. */
export function parseColor(value) {
  if (typeof value !== 'string') return null;
  const v = value.trim().toLowerCase();
  if (Object.prototype.hasOwnProperty.call(NAMED, v)) { const [r, g, b] = NAMED[v]; return { r, g, b, a: null, form: 'hex' }; }
  let m = v.match(/^#([0-9a-f]{3})([0-9a-f])?$/);
  if (m) {
    const [r, g, b] = m[1].split('').map((c) => parseInt(c + c, 16));
    return { r, g, b, a: m[2] ? m[2] + m[2] : null, form: 'hex' };
  }
  m = v.match(/^#([0-9a-f]{6})([0-9a-f]{2})?$/);
  if (m) {
    return {
      r: parseInt(m[1].slice(0, 2), 16), g: parseInt(m[1].slice(2, 4), 16), b: parseInt(m[1].slice(4, 6), 16),
      a: m[2] ? m[2] : null, form: 'hex',
    };
  }
  m = v.match(/^rgba?\(\s*([\d.]+%?)[,\s]+([\d.]+%?)[,\s]+([\d.]+%?)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/);
  if (m) {
    const channel = (x) => Math.min(255, Math.round(parseFloat(x) * (x.endsWith('%') ? 2.55 : 1)));
    return { r: channel(m[1]), g: channel(m[2]), b: channel(m[3]), a: m[4] ?? null, form: 'rgb' };
  }
  m = v.match(/^hsla?\(\s*(-?[\d.]+)(deg|turn|rad|grad)?[,\s]+([\d.]+)%[,\s]+([\d.]+)%(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/);
  if (m) {
    const units = { deg: 1, turn: 360, rad: 180 / Math.PI, grad: 0.9 };
    const h = (((+m[1] * units[m[2] || 'deg']) % 360) + 360) % 360;
    const sat = Math.min(100, +m[3]) / 100;
    const light = Math.min(100, +m[4]) / 100;
    const amplitude = sat * Math.min(light, 1 - light);
    const channel = (n) => {
      const k = (n + h / 30) % 12;
      return Math.round(255 * (light - amplitude * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
    };
    return { r: channel(0), g: channel(8), b: channel(4), a: m[5] ?? null, form: 'rgb' };
  }
  return null;
}

export function rgbToHsl({ r, g, b }) {
  const rn = r / 255, gn = g / 255, bn = b / 255;
  const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h;
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0));
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return { h: h * 60, s, l };
}

/** CIE L* (0-100): perceived lightness, so a pale gold maps to a pale blue. */
function lightness({ r, g, b }) {
  const lin = (c) => { const x = c / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; };
  const y = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  return y > 216 / 24389 ? 116 * Math.cbrt(y) - 16 : (24389 / 27) * y;
}

/**
 * True for a prohibited hue: yellow / gold / amber / orange-gold (33-72 deg),
 * purple / violet / magenta / pink (250-345 deg), lavender (235-250 deg,
 * pale) and pale pink (345-360 deg, light). Greys, near-black and near-white carry no hue.
 */
export function isBannedColor(value) {
  const c = typeof value === 'string' ? parseColor(value) : value;
  if (!c) return false;
  // Include green tints and dark felt even at low saturation. A pure teal setting
  // also reads green beside an ice-blue or cobalt surface.
  if (c.g > c.r && c.g >= c.b && c.g - c.r >= 6) return true;
  const { h, s, l } = rgbToHsl(c);
  if (s < 0.2 || l < 0.05 || l > 0.97) return false;
  if (h >= 33 && h < 180) return true;
  if (h >= 250 && h < 345) return true;
  if (h >= 235 && h < 250 && l >= 0.8) return true;
  if (h >= 345 && l >= 0.7) return true;
  return false;
}

const APPROVED = new Set(SD_SWATCHES.map((s) => s.hex));
export function isApprovedSwatch(value) {
  return typeof value === 'string' && APPROVED.has(value.trim().toUpperCase());
}

/** The approved replacement for a parsed banned colour: nearest in perceived lightness. */
function nearestApproved(c) {
  const target = lightness(c);
  let best = REPLACEMENTS[0];
  let bestD = Infinity;
  for (const s of REPLACEMENTS) {
    const d = Math.abs(lightness(parseColor(s.hex)) - target);
    if (d < bestD) { best = s; bestD = d; }
  }
  return best.hex;
}

/**
 * Every read of a saved colour goes through this. Approved and non-banned
 * colours come back unchanged (same string); a banned hue comes back as the
 * nearest approved colour, keeping any alpha. Unparseable values (gradients,
 * empty) use the supplied fallback. Gradients with literal colour stops are
 * normalised while retaining their direction, stop positions and transparency.
 */
export function normalizeSdColor(value, fallback) {
  if (value == null || value === '') return fallback !== undefined ? fallback : value;
  const c = parseColor(value);
  if (!c) {
    if (typeof value === 'string' && /gradient\(/i.test(value)) {
      if (/\b(?:color|color-mix|var|url|oklch|oklab|lab|lch|hwb)\(/i.test(value)) return fallback ?? '#132A42';
      return value.replace(/#[\da-f]{3,8}\b|(?:rgba?|hsla?)\([^()]*\)|[a-z]+/gi, (token) => {
        const stop = parseColor(token);
        return stop && isBannedColor(stop) ? normalizeSdColor(token) : token;
      });
    }
    // These fields store editable colours, so unsupported CSS expressions cannot
    // supply an unscreened colour. Transparent remains a valid overlay setting.
    // Preserve other CSS colour names, including red and blue. Unrecognised
    // names are inert as CSS colours. Green names were parsed above.
    return typeof value === 'string' && /^[a-z]+$/i.test(value) ? value : fallback ?? '#132A42';
  }
  if (!isBannedColor(c)) return value;
  const hex = nearestApproved(c);
  if (c.form === 'hex') return c.a ? `${hex}${c.a.toUpperCase()}` : hex;
  const p = parseColor(hex);
  return c.a != null ? `rgba(${p.r}, ${p.g}, ${p.b}, ${c.a})` : `rgb(${p.r}, ${p.g}, ${p.b})`;
}

/** Normalise the named colour fields of a saved settings object (returns a new object). */
export function normalizeSdColors(obj, keys) {
  if (!obj || typeof obj !== 'object') return obj;
  const out = { ...obj };
  for (const k of keys) if (k in out) out[k] = normalizeSdColor(out[k]);
  return out;
}

/** Waitlist desk / waitlist TV board customisation (settings.desk_customization). */
export const DESK_COLOR_KEYS = Object.freeze(['headerColor', 'accentColor', 'bgColor', 'cardBgColor', 'textColor', 'borderColor']);
/** Tournament clock preset theme (clock_presets.theme). */
export const CLOCK_THEME_KEYS = Object.freeze(['background', 'text', 'accent', 'blinds', 'headerBg']);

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
