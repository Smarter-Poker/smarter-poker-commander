/**
 * Commander Twilio SMS Integration - LOCAL OVERRIDE of commander-shared
 * (listed in scripts/ci/vendor-local-overrides.json).
 *
 * WHY THIS IS A LOCAL OVERRIDE (Phase 11 Club JAQK 24/7 Demo Quarantine):
 *   Club JAQK (`venue_id = 1996`) runs 24/7 as a live interactive sample poker
 *   room where prospective operators can call waitlist players, seat tournament
 *   alternates, and fire test SMS actions. Any SMS targeting a 555 demo phone
 *   (`isClubJaqkDemoPhone`) or carrying the `'Club JAQK'` venue identity is
 *   quarantined here in-process and returns `{ success: true, simulated: true,
 *   sid: 'SM_JAQK_DEMO_SIMULATED' }` with zero network calls to Twilio or the
 *   World Hub SMS relay. All non-demo rooms delegate directly to the vendored
 *   `@smarter-poker/commander-shared/lib/commander/twilio` implementation.
 */
import {
  twilioSenderOptions,
  smsStatusCallbackUrl,
  isSmsNumberSuppressed,
  smsTransport,
  RELAY_PURPOSE_SMS,
  smsRelayUrl,
  mintSmsRelayTicket,
  sendSMS as vendorSendSMS,
  sendSeatNotification as vendorSendSeatNotification,
  sendWaitlistUpdate as vendorSendWaitlistUpdate,
  sendTournamentConfirmation as vendorSendTournamentConfirmation,
  sendTournamentReminder as vendorSendTournamentReminder,
  sendHomeGameInvite as vendorSendHomeGameInvite,
  sendHomeGameReminder as vendorSendHomeGameReminder,
  sendCompNotification as vendorSendCompNotification,
  sendPromotionWinner as vendorSendPromotionWinner,
  sendAnnouncement as vendorSendAnnouncement,
  notifyWaitlistForGame,
  isTwilioConfigured,
} from '@smarter-poker/commander-shared/lib/commander/twilio';
import { isClubJaqkDemoPhone } from './clubJaqkDemo24x7';

export {
  twilioSenderOptions,
  smsStatusCallbackUrl,
  isSmsNumberSuppressed,
  smsTransport,
  RELAY_PURPOSE_SMS,
  smsRelayUrl,
  mintSmsRelayTicket,
  notifyWaitlistForGame,
  isTwilioConfigured,
};

export const JAQK_DEMO_SIMULATED_SMS_RESULT = Object.freeze({
  success: true,
  simulated: true,
  sid: 'SM_JAQK_DEMO_SIMULATED',
  messageId: 'SM_JAQK_DEMO_SIMULATED',
  status: 'simulated',
});

function isClubJaqkVenueText(value) {
  return String(value || '').toLowerCase().includes('club jaqk');
}

function shouldQuarantineClubJaqkSms(phone, venueName = '', body = '', options = {}) {
  if (options && options.allowClubJaqkRealSms === true) return false;
  return (
    isClubJaqkDemoPhone(phone)
    || isClubJaqkVenueText(venueName)
    || isClubJaqkVenueText(options?.venueName)
    || isClubJaqkVenueText(body)
  );
}

export async function sendSMS(to, body, options = {}) {
  if (shouldQuarantineClubJaqkSms(to, options?.venueName, body, options)) {
    return { ...JAQK_DEMO_SIMULATED_SMS_RESULT };
  }
  return vendorSendSMS(to, body, options);
}

export async function sendSeatNotification(phone, venueName, game, options = {}) {
  if (shouldQuarantineClubJaqkSms(phone, venueName, '', options)) {
    return { ...JAQK_DEMO_SIMULATED_SMS_RESULT };
  }
  return vendorSendSeatNotification(phone, venueName, game, options);
}

export async function sendWaitlistUpdate(phone, venueName, position, estimatedWait) {
  if (shouldQuarantineClubJaqkSms(phone, venueName)) {
    return { ...JAQK_DEMO_SIMULATED_SMS_RESULT };
  }
  return vendorSendWaitlistUpdate(phone, venueName, position, estimatedWait);
}

export async function sendTournamentConfirmation(phone, tournamentName, venueName, startTime) {
  if (shouldQuarantineClubJaqkSms(phone, venueName, tournamentName)) {
    return { ...JAQK_DEMO_SIMULATED_SMS_RESULT };
  }
  return vendorSendTournamentConfirmation(phone, tournamentName, venueName, startTime);
}

export async function sendTournamentReminder(phone, tournamentName, venueName, minutesUntil) {
  if (shouldQuarantineClubJaqkSms(phone, venueName, tournamentName)) {
    return { ...JAQK_DEMO_SIMULATED_SMS_RESULT };
  }
  return vendorSendTournamentReminder(phone, tournamentName, venueName, minutesUntil);
}

export async function sendTournamentNotification(phone, venueName, tournamentName, detail = '', options = {}) {
  if (shouldQuarantineClubJaqkSms(phone, venueName, tournamentName, options)) {
    return { ...JAQK_DEMO_SIMULATED_SMS_RESULT };
  }
  const suffix = detail ? ` ${detail}` : '';
  return sendSMS(phone, `${venueName} - ${tournamentName}:${suffix}`.trim(), options);
}

export async function sendHomeGameInvite(phone, hostName, gameName, date, joinCode) {
  if (shouldQuarantineClubJaqkSms(phone, hostName, gameName)) {
    return { ...JAQK_DEMO_SIMULATED_SMS_RESULT };
  }
  return vendorSendHomeGameInvite(phone, hostName, gameName, date, joinCode);
}

export async function sendHomeGameReminder(phone, gameName, date, location) {
  if (shouldQuarantineClubJaqkSms(phone, '', gameName)) {
    return { ...JAQK_DEMO_SIMULATED_SMS_RESULT };
  }
  return vendorSendHomeGameReminder(phone, gameName, date, location);
}

export async function sendCompNotification(phone, venueName, compAmount, newBalance) {
  if (shouldQuarantineClubJaqkSms(phone, venueName)) {
    return { ...JAQK_DEMO_SIMULATED_SMS_RESULT };
  }
  return vendorSendCompNotification(phone, venueName, compAmount, newBalance);
}

export async function sendPromotionWinner(phone, venueName, promotionName, prizeAmount) {
  if (shouldQuarantineClubJaqkSms(phone, venueName, promotionName)) {
    return { ...JAQK_DEMO_SIMULATED_SMS_RESULT };
  }
  return vendorSendPromotionWinner(phone, venueName, promotionName, prizeAmount);
}

export async function sendAnnouncement(phone, venueName, message) {
  if (shouldQuarantineClubJaqkSms(phone, venueName, message)) {
    return { ...JAQK_DEMO_SIMULATED_SMS_RESULT };
  }
  return vendorSendAnnouncement(phone, venueName, message);
}

export async function sendBulkSMS(recipients, body, options = {}) {
  const results = {
    sent: 0,
    failed: 0,
    errors: [],
  };
  const delayMs = options.delayMs !== undefined ? options.delayMs : 1000;
  const list = Array.isArray(recipients) ? recipients : [];

  for (const phone of list) {
    const result = await sendSMS(phone, body, options);
    if (result.success) {
      results.sent += 1;
    } else {
      results.failed += 1;
      results.errors.push({ phone, reason: result.reason });
    }
    if (delayMs > 0 && !result.simulated) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }

  return results;
}
