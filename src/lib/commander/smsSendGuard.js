/**
 * Commander's copy of the platform SMS send guard (2026-12-11, security lane X1).
 * The World Hub holds the same rules in src/lib/smsSendGuard.mjs; keep the two
 * lists equal (tests/unit/x1-sms-pumping-guard.test.js pins this one).
 *
 * /api/commander/verify-sms sends a paid code to a number typed by a caller
 * who is not signed in (staff registration), which is exactly what SMS
 * pumping looks for. Before any money is spent:
 *   - the number must be valid, in an allowed country (read by region, so a
 *     Caribbean +1 number is refused) and a personal line type;
 *   - the database counters must allow it (per number, per address, and the
 *     platform-wide ceiling shared with the World Hub), refusing when a
 *     counter cannot be read.
 */
import { parsePhoneNumberFromString } from 'libphonenumber-js/max';

export const SMS_ALLOWED_COUNTRIES = Object.freeze([
  'US', 'CA', 'GR', 'IT', 'KR',
  'GB', 'GG', 'JE', 'IM', 'IE', 'AU', 'NZ', 'DE', 'FR', 'ES', 'NL', 'BE', 'AT', 'CH',
  'PT', 'SE', 'NO', 'DK', 'FI',
]);

export const SMS_ALLOWED_LINE_TYPES = Object.freeze(['MOBILE', 'FIXED_LINE_OR_MOBILE', 'FIXED_LINE', 'VOIP']);

/** Platform-wide ceiling, the same keys and numbers as the World Hub guard. */
export const SMS_GLOBAL_LIMITS = Object.freeze([
  { key: 'sms-guard:global:hour', limit: 60, windowSeconds: 3600 },
  { key: 'sms-guard:global:day', limit: 300, windowSeconds: 86400 },
]);

/** @returns {{ok:true,country:string,type:string}|{ok:false,reason:'invalid'|'country'|'line_type'}} */
export function checkSmsDestination(e164) {
  if (typeof e164 !== 'string' || !/^\+[1-9]\d{6,14}$/.test(e164)) return { ok: false, reason: 'invalid' };
  let parsed = null;
  try { parsed = parsePhoneNumberFromString(e164); } catch { parsed = null; }
  if (!parsed || !parsed.isValid()) return { ok: false, reason: 'invalid' };
  const country = parsed.country || null;
  if (!country || !SMS_ALLOWED_COUNTRIES.includes(country)) return { ok: false, reason: 'country', country };
  const type = parsed.getType() || null;
  if (!type || !SMS_ALLOWED_LINE_TYPES.includes(type)) return { ok: false, reason: 'line_type', country, type };
  return { ok: true, country, type };
}

/**
 * Count one send against the platform-wide ceiling.
 * @returns {Promise<'ok'|'limited'|'unavailable'>}
 */
export async function globalSendAllowed(client) {
  for (const { key, limit, windowSeconds } of SMS_GLOBAL_LIMITS) {
    try {
      const { data, error } = await client.rpc('check_rate_limit_strict', {
        p_key: key, p_limit: limit, p_window_seconds: windowSeconds,
      });
      if (error) return 'unavailable';
      if (data !== true) {
        console.warn(`[smsSendGuard] platform-wide ceiling reached (${key})`);
        return 'limited';
      }
    } catch {
      return 'unavailable';
    }
  }
  return 'ok';
}

/** Prelude anti-fraud signals: the platform-set address and the user agent. */
export function preludeSignalsFor(req) {
  const h = req?.headers || {};
  let ip = typeof h['x-real-ip'] === 'string' ? h['x-real-ip'].trim() : '';
  if (!ip && typeof h['x-forwarded-for'] === 'string') {
    const parts = h['x-forwarded-for'].split(',');
    ip = parts[parts.length - 1].trim();
  }
  if (!ip) ip = req?.socket?.remoteAddress || '';
  const ua = typeof h['user-agent'] === 'string' ? h['user-agent'].trim().slice(0, 512) : '';
  const signals = {};
  if (ip) signals.ip = ip;
  if (ua) signals.user_agent = ua;
  return signals;
}
