/** Canonical shared carrier/opt-out suppression, independent of the SMS provider. */
export async function isSmsNumberSuppressed(sb, phone) {
  if (!sb || typeof sb.rpc !== 'function' || !phone) return false;
  try {
    const { data, error } = await sb.rpc('fn_sms_number_is_suppressed', { p_phone: phone });
    return !error && data === true;
  } catch {
    return false;
  }
}
