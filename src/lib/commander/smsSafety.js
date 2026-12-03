/**
 * Carrier-refused SMS suppression & Twilio StatusCallback helpers for Commander.
 *
 * Mirrors World Hub's src/lib/dailyDigest/delivery.mjs so every Commander SMS
 * path checks public.fn_sms_number_is_suppressed(p_phone) before dialing Twilio
 * and attaches StatusCallback -> /api/webhooks/twilio-status so permanent
 * carrier refusals (30004/30005/30006/21211/21610/21614) auto-suppress and
 * scrub across the database.
 */
const trim = (v) => (typeof v === 'string' ? v.trim() : '');

export function smsStatusCallbackUrl(env = process.env) {
  const explicit = trim(env.TWILIO_STATUS_CALLBACK_URL);
  if (explicit) return explicit;
  const base = trim(env.DIGEST_PUBLIC_BASE_URL) || 'https://smarter.poker';
  return `${base.replace(/\/+$/, '')}/api/webhooks/twilio-status`;
}

export async function isSmsNumberSuppressed(sb, phone) {
  if (!sb || typeof sb.rpc !== 'function' || !phone) return false;
  try {
    const { data, error } = await sb.rpc('fn_sms_number_is_suppressed', { p_phone: phone });
    return !error && data === true;
  } catch {
    return false;
  }
}
