/**
 * Lightweight runtime colour normaliser for #SMARTERDESIGN saved settings.
 *
 * Split from src/lib/commander/sdPalette.js so screens that only normalise
 * saved colours (such as /commander/waitlist/desk and /commander/cashier)
 * do not pull the full SD_SWATCHES picker catalog or clock preset helpers
 * onto their first load. src/lib/commander/sdPalette.js re-exports every
 * symbol below so existing callers remain unchanged.
 */

// Approved replacement ladder for banned colours (owner direction 2026-12-12:
// zero baby blue; bright/sky/cyan/baby-blue values normalise to Add Player blue #1054AE).
const REPLACEMENT_HEXES = Object.freeze([
  '#1054AE',
  '#0B4391',
  '#07377E',
  '#122B46',
  '#132A42',
  '#0D192E',
  '#0A1829',
  '#040D18',
]);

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

/** True for a prohibited hue: green, yellow/gold/amber, purple/violet/magenta/pink. */
export function isBannedColor(value) {
  const c = typeof value === 'string' ? parseColor(value) : value;
  if (!c) return false;
  if (c.g > c.r && c.g >= c.b && c.g - c.r >= 6) return true;
  const { h, s, l } = rgbToHsl(c);
  if (s < 0.2 || l < 0.05 || l > 0.97) return false;
  if (h >= 33 && h < 180) return true;
  // Ban unauthorized cyan / sky / ice / baby blue hues (owner direction 2026-12-12).
  if (h >= 180 && h < 212 && s >= 0.45 && l >= 0.24) return true;
  if (h >= 180 && h <= 216 && s >= 0.45 && l >= 0.44 && l < 0.94) return true;
  if (h > 216 && h <= 228 && s >= 0.45 && l >= 0.56 && l < 0.94) return true;
  if (h >= 250 && h < 345) return true;
  if (h >= 235 && h < 250 && l >= 0.8) return true;
  if (h >= 345 && l >= 0.7) return true;
  return false;
}

/** The approved replacement for a parsed banned colour: nearest in perceived lightness. */
function nearestApproved(c) {
  const target = lightness(c);
  let best = REPLACEMENT_HEXES[0];
  let bestD = Infinity;
  for (const hex of REPLACEMENT_HEXES) {
    const d = Math.abs(lightness(parseColor(hex)) - target);
    if (d < bestD) { best = hex; bestD = d; }
  }
  return best;
}

/** Normalise a saved colour value; banned hues map to the nearest approved blue. */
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

const COLOR_KEY_RE = /(?:^|_|-)(?:color|accent|bg|background|border|tint|badge)$/i;

/**
 * Recursively normalise any colour-bearing keys inside arbitrary JSONB payloads
 * (desk_customization, theme, display config, nested gameTypes) before persistence.
 */
export function normalizeSdDeep(value, depth = 0) {
  if (depth > 8 || value == null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => normalizeSdDeep(item, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (typeof v === 'string' && (COLOR_KEY_RE.test(k) || /(?:Color|Bg|Accent)$/.test(k))) {
      out[k] = normalizeSdColor(v);
    } else if (v && typeof v === 'object') {
      out[k] = normalizeSdDeep(v, depth + 1);
    } else {
      out[k] = v;
    }
  }
  return out;
}

/** Waitlist desk / waitlist TV board customisation (settings.desk_customization). */
export const DESK_COLOR_KEYS = Object.freeze(['headerColor', 'accentColor', 'bgColor', 'cardBgColor', 'textColor', 'borderColor']);
/** Tournament clock preset theme (clock_presets.theme). */
export const CLOCK_THEME_KEYS = Object.freeze(['background', 'text', 'accent', 'blinds', 'headerBg']);
