/** Commander purpose-scoped SMS. Prelude Verify remains the separate OTP owner. */
import { hasRecordedMarketingSmsConsent } from './marketingSmsConsent';
import { recordPreludeSuppression } from './preludeSuppression';

async function suppressedNumber(phone, options, env) {
  try {
    if (typeof options.isSuppressed === 'function') return { available: true, suppressed: await options.isSuppressed(phone) };
    if (options.sb) {
      const { data, error } = await options.sb.rpc('fn_sms_number_is_suppressed', { p_phone: phone });
      return { available: !error && typeof data === 'boolean', suppressed: data === true };
    }
    const base = env.NEXT_PUBLIC_SUPABASE_URL || env.SUPABASE_URL;
    const key = env.SUPABASE_SERVICE_ROLE_KEY;
    if (!base || !key) return { available: false };
    const response = await (options.fetchImpl || globalThis.fetch)(String(base).replace(/\/+$/, '') + '/rest/v1/rpc/fn_sms_number_is_suppressed', {
      method: 'POST', headers: { apikey: key, Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_phone: phone }), signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return { available: false };
    const data = await response.json();
    return { available: typeof data === 'boolean', suppressed: data === true };
  } catch { return { available: false }; }
}

export function isSmsConfigured(env = process.env) {
  return Boolean(String(env.PRELUDE_API_KEY || '').trim() && String(env.PRELUDE_NOTIFY_TEMPLATE_ID || '').trim() && String(env.PRELUDE_WEBHOOK_PUBLIC_KEY || '').trim());
}

/** Category is selected by the separately approved provider template. */
export function smsPurposeBlockReason(purpose = 'transactional', env = process.env, consent = {}) {
  if (purpose === 'transactional') return null;
  if (purpose !== 'marketing') return 'Unsupported SMS Purpose';
  const template = String(env.PRELUDE_NOTIFY_MARKETING_TEMPLATE_ID || '').trim();
  if (!template || template === String(env.PRELUDE_NOTIFY_TEMPLATE_ID || '').trim()) return 'Distinct Prelude Marketing Template Is Not Configured';
  if (!hasRecordedMarketingSmsConsent(consent.preferences, consent)) return 'Marketing SMS Consent Not Recorded';
  return null;
}

export function formatPhoneNumber(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  const value = digits.length === 10 ? '+1' + digits : '+' + digits;
  return /^\+[1-9]\d{9,14}$/.test(value) ? value : null;
}

/** Accepted by the provider is distinct from delivery. Unknown acknowledgments must not be resent blindly. */
export async function sendSMS(to, body, options = {}) {
  const env = options.env || process.env;
  const purposeError = smsPurposeBlockReason(options.purpose, env, { preferences: options.marketingPreferences, phone: to, playerId: options.playerId, venueId: options.venueId });
  if (purposeError) return { success: false, status: 'failed', reason: purposeError, retryable: false };
  const phone = formatPhoneNumber(to);
  if (!phone) return { success: false, status: 'failed', reason: 'Invalid Phone Number', retryable: false };
  if (!isSmsConfigured(env)) return { success: false, status: 'failed', reason: 'Prelude Notify Is Not Configured', retryable: true };
  const suppression = await suppressedNumber(phone, options, env);
  if (!suppression.available) return { success: false, status: 'failed', reason: 'Suppression Lookup Unavailable', retryable: true };
  if (suppression.suppressed) return { success: false, status: 'suppressed', suppressed: true, reason: 'Recipient Is Suppressed', retryable: false };
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  try {
    const response = await fetchImpl('https://api.prelude.dev/v2/notify', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + String(env.PRELUDE_API_KEY).trim(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ template_id: String(options.purpose === 'marketing' ? env.PRELUDE_NOTIFY_MARKETING_TEMPLATE_ID : env.PRELUDE_NOTIFY_TEMPLATE_ID).trim(), to: phone,
        variables: { message: String(body || '') }, preferred_channel: 'sms',
        callback_url: preludeStatusCallbackUrl(),
        ...(options.expiresAt ? { expires_at: options.expiresAt } : {}),
        ...(options.correlationId ? { correlation_id: String(options.correlationId) } : {}) }),
      signal: AbortSignal.timeout(10000),
    });
    let result;
    try { result = await response.json(); } catch { return { success: false, status: 'unknown', reason: 'Provider Acknowledgment Unknown', retryable: false }; }
    if (response.ok && typeof result.id === 'string' && result.id) {
      return { success: true, messageId: result.id, status: 'sent', provider: 'prelude' };
    }
    if (response.status >= 400 && response.status < 500) {
      const code = typeof result.code === 'string' ? result.code : 'request_rejected';
      const permanent = ['unsubscribed', 'invalid_phone_number'].includes(code);
      let suppressionRecorded;
      if (code === 'unsubscribed') {
        const saved = await recordPreludeSuppression(options.sb, phone, 'opt_out', options.correlationId || result.request_id || null, { env, fetchImpl });
        suppressionRecorded = saved.success;
      }
      return { success: false, status: permanent ? 'suppressed' : 'failed', suppressed: permanent,
        code, ...(suppressionRecorded !== undefined ? { suppressionRecorded } : {}),
        reason: suppressionRecorded === false ? 'Provider Refused; Suppression Record Unconfirmed' : 'Prelude Rejected Message: ' + code,
        retryable: !permanent };
    }
  } catch { /* A lost response can mean the provider accepted this exact attempt. */ }
  return { success: false, status: 'unknown', reason: 'Provider Acknowledgment Unknown', retryable: false };
}

export function preludeStatusCallbackUrl() {
  // Commander owns this route on both direct and proxied application origins.
  return 'https://commander.smarter.poker/api/webhooks/prelude/notify';
}

// ==================
// Notification Templates
// ==================

/**
 * Send seat ready notification
 */
export async function sendSeatNotification(phone, venueName, game, options = {}) {
  const message = `Your ${game} Seat Is Open At ${venueName}! Please check in within ${options.timeout || 5} minutes or you may lose your spot.`;
  return sendSMS(phone, message, options);
}

/**
 * Send waitlist position update
 */
export async function sendWaitlistUpdate(phone, venueName, position, estimatedWait) {
  const message = `${venueName} Update: You are now #${position} on the waitlist. Estimated wait: ${estimatedWait} minutes.`;
  return sendSMS(phone, message);
}

/**
 * Send tournament registration confirmation
 */
export async function sendTournamentConfirmation(phone, tournamentName, venueName, startTime) {
  const message = `You're registered for ${tournamentName} at ${venueName}! Tournament starts at ${startTime}. Good luck!`;
  return sendSMS(phone, message);
}

/**
 * Send tournament starting reminder
 */
export async function sendTournamentReminder(phone, tournamentName, venueName, minutesUntil) {
  const message = `Reminder: ${tournamentName} at ${venueName} starts in ${minutesUntil} minutes. Please arrive on time!`;
  return sendSMS(phone, message);
}

/**
 * Send home game invitation
 */
export async function sendHomeGameInvite(phone, hostName, gameName, date, joinCode) {
  const message = `${hostName} invited you to ${gameName} on ${date}! Join with code: ${joinCode}. RSVP at smarter.poker`;
  return sendSMS(phone, message);
}

/**
 * Send home game reminder
 */
export async function sendHomeGameReminder(phone, gameName, date, location) {
  const message = `Reminder: ${gameName} is tomorrow at ${date}. Location will be shared when you arrive. See you there!`;
  return sendSMS(phone, message);
}

/**
 * Send comp balance notification
 */
export async function sendCompNotification(phone, venueName, compAmount, newBalance) {
  const message = `${venueName}: You earned $${compAmount.toFixed(2)} in comps! New balance: $${newBalance.toFixed(2)}. Ask staff to redeem.`;
  return sendSMS(phone, message);
}

/**
 * Send promotion winner notification
 */
export async function sendPromotionWinner(phone, venueName, promotionName, prizeAmount) {
  const message = `Congratulations! You won ${promotionName} at ${venueName}! Prize: $${prizeAmount}. See staff to claim.`;
  return sendSMS(phone, message);
}

/**
 * Send general announcement
 */
export async function sendAnnouncement(phone, venueName, message) {
  const fullMessage = `${venueName}: ${message}`;
  return sendSMS(phone, fullMessage.substring(0, 160)); // SMS limit
}

// ==================
// Bulk Sending
// ==================

/**
 * Send SMS to multiple recipients
 */
export async function sendBulkSMS(recipients, body, options = {}) {
  const results = {
    sent: 0,
    failed: 0,
    errors: []
  };

  // Rate limit: 1 per second by default
  const delayMs = options.delayMs || 1000;

  for (const phone of recipients) {
    const result = await sendSMS(phone, body);

    if (result.success) {
      results.sent++;
    } else {
      results.failed++;
      results.errors.push({ phone, reason: result.reason });
    }

    // Rate limiting
    if (delayMs > 0) {
      await new Promise(resolve => setTimeout(resolve, delayMs));
    }
  }

  return results;
}
