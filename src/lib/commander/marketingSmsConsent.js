/** Separate, affirmative marketing consent owned by the authenticated player preferences API. */
export const MARKETING_SMS_CONSENT_VERSION = 'commander-marketing-sms-v1';
export function marketingPhone(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  const normalized = digits.length === 10 ? '+1' + digits : '+' + digits;
  return /^\+[1-9]\d{9,14}$/.test(normalized) ? normalized : null;
}
export function hasRecordedMarketingSmsConsent(prefs, { phone, playerId, venueId } = {}) {
  const receipt = prefs?.marketing_sms_consent;
  return prefs?.marketing_sms === true && prefs.sms !== false && prefs.sms_enabled !== false
    && prefs.promotions !== false && prefs.promotional !== false
    && receipt?.version === MARKETING_SMS_CONSENT_VERSION && receipt.accepted === true && receipt.phone_verified === true
    && receipt.source === 'authenticated_player_preferences'
    && Boolean(receipt.recorded_at && Number.isFinite(Date.parse(receipt.recorded_at)))
    && Boolean(playerId && receipt.player_id === String(playerId))
    && Boolean(venueId && String(receipt.venue_id) === String(venueId))
    && Boolean(marketingPhone(phone) && receipt.phone === marketingPhone(phone));
}
