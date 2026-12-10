/**
 * Shared bounds for request bodies (2026-12-10, security leftovers lane).
 *
 * Several routes stored text, numbers, URLs and JSON documents from the body
 * exactly as sent. `fieldsError(body, spec)` checks every field a route
 * accepts against one declared rule and returns the first message, or null.
 * Pure: no I/O, no defaults applied. A field that is absent (undefined) is not
 * checked; `null` and '' are accepted for optional fields so a form can clear
 * a value.
 *
 * Rules:
 *   { type: 'text', max, required? }
 *   { type: 'number', min, max, integer? }
 *   { type: 'bool' }
 *   { type: 'url' }                      http(s) only, at most 2,000 characters
 *   { type: 'urls', maxItems }           an array of the above
 *   { type: 'json', maxBytes }           a plain object, serialised size bound
 *   { type: 'date' }                     YYYY-MM-DD
 *   { type: 'time' }                     HH:MM or HH:MM:SS
 *   { type: 'oneOf', values }
 */

export const MAX_URL_LENGTH = 2000;

/** True for an absolute http: or https: address of bounded length. */
export function isHttpUrl(raw) {
  if (typeof raw !== 'string') return false;
  const value = raw.trim();
  if (!value || value.length > MAX_URL_LENGTH) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

/** Byte size of a JSON value, or Infinity when it cannot be serialised. */
export function jsonBytes(value) {
  try {
    return Buffer.byteLength(JSON.stringify(value) ?? '', 'utf8');
  } catch {
    return Infinity;
  }
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function label(key) {
  return String(key)
    .split('_')
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

/** Message for the first field of `body` that breaks its rule, or null. */
export function fieldsError(body, spec) {
  const src = isPlainObject(body) ? body : {};
  for (const [key, rule] of Object.entries(spec)) {
    const v = src[key];
    const name = rule.label || label(key);
    if (v === undefined || v === null || v === '') {
      if (rule.required) return `${name} Is Required`;
      continue;
    }
    switch (rule.type) {
      case 'text':
        if (typeof v !== 'string') return `${name} Must Be Text`;
        if (rule.required && !v.trim()) return `${name} Is Required`;
        if (v.trim().length > rule.max) return `${name} Must Be At Most ${rule.max} Characters`;
        break;
      case 'number': {
        if (typeof v === 'boolean' || (typeof v !== 'number' && typeof v !== 'string')) return `${name} Must Be A Number`;
        const n = Number(v);
        if (!Number.isFinite(n)) return `${name} Must Be A Number`;
        if (rule.integer && !Number.isInteger(n)) return `${name} Must Be A Whole Number`;
        if (rule.min !== undefined && n < rule.min) return `${name} Must Be At Least ${rule.min}`;
        if (rule.max !== undefined && n > rule.max) return `${name} Must Be At Most ${rule.max}`;
        break;
      }
      case 'bool':
        if (typeof v !== 'boolean') return `${name} Must Be True Or False`;
        break;
      case 'url':
        if (!isHttpUrl(v)) return `${name} Must Be A Web Address`;
        break;
      case 'urls':
        if (!Array.isArray(v)) return `${name} Must Be A List`;
        if (v.length > rule.maxItems) return `${name} Must Have At Most ${rule.maxItems} Items`;
        if (!v.every(isHttpUrl)) return `${name} Must Be Web Addresses`;
        break;
      case 'json':
        if (!isPlainObject(v)) return `${name} Must Be An Object`;
        if (jsonBytes(v) > rule.maxBytes) return `${name} Is Too Large`;
        break;
      case 'date':
        if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || !Number.isFinite(Date.parse(`${v}T00:00:00Z`))) {
          return `${name} Must Be A Date`;
        }
        break;
      case 'time':
        if (typeof v !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(v)) return `${name} Must Be A Time`;
        break;
      case 'oneOf':
        if (!rule.values.includes(v)) return `${name} Is Not A Valid Choice`;
        break;
      default:
        return `${name} Is Not Accepted`;
    }
  }
  return null;
}
