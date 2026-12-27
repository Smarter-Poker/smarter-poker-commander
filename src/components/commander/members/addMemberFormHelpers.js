/**
 * Pure validation, phone/email/date normalization, AAMVA barcode field filtering,
 * and account-link formatting helpers extracted from
 * `src/components/commander/members/AddMemberModal.jsx` (P2-04).
 */
import {
  DEFAULT_BAUD_RATE,
  normalizeBaudRate,
} from '@smarter-poker/commander-shared/lib/idscan/serialScanner.mjs';

export const SCANNER_BAUD_PREF_KEY = 'commander_id_scanner_baud';
export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
export const PIN_ENTRY_RE = /^\d{4,6}$/;
export const MIN_WAIVER_STROKE_PX = 24;

export const AUTHORITATIVE_BARCODE_FIELDS = new Set([
  'first_name',
  'last_name',
  'date_of_birth',
  'id_type',
  'id_number',
  'id_state',
  'id_expiry',
  'address_street',
  'address_city',
  'address_state',
  'address_zip',
]);

export const US_STATES = Object.freeze([
  'AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'FL', 'GA', 'HI', 'ID', 'IL', 'IN', 'IA',
  'KS', 'KY', 'LA', 'ME', 'MD', 'MA', 'MI', 'MN', 'MS', 'MO', 'MT', 'NE', 'NV', 'NH', 'NJ',
  'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA', 'RI', 'SC', 'SD', 'TN', 'TX', 'UT', 'VT',
  'VA', 'WA', 'WV', 'WI', 'WY', 'DC',
  'PR', 'VI', 'GU', 'AS', 'MP',
  'AB', 'BC', 'MB', 'NB', 'NL', 'NS', 'NT', 'NU', 'ON', 'PE', 'QC', 'SK', 'YT',
]);

export const FIELD_DEFAULTS = Object.freeze({
  id_type: 'drivers_license',
});

export const EMPTY_FORM = Object.freeze({
  first_name: '',
  last_name: '',
  date_of_birth: '',
  id_type: 'drivers_license',
  id_number: '',
  id_state: '',
  id_expiry: '',
  email: '',
  phone: '',
  address_street: '',
  address_city: '',
  address_state: '',
  address_zip: '',
  membership_tier: '',
  notes: '',
  photo_url: '',
});

export function isDuplicateMemberExpiredOrInactive(existing) {
  if (!existing || typeof existing !== 'object') return false;
  const status = String(existing.membership_status || '').trim().toLowerCase();
  if (status && status !== 'active') return true;
  if (existing.membership_active === false) return true;
  if (existing.membership_expires) {
    const expMs = Date.parse(existing.membership_expires);
    if (Number.isFinite(expMs) && expMs < Date.now()) return true;
  }
  return false;
}

export function sanitizeWarningText(raw) {
  return String(raw || '').replace(/[\u2013\u2014]/g, '-').trim();
}

export function waitMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function readSavedBaudRate() {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return DEFAULT_BAUD_RATE;
    return normalizeBaudRate(window.localStorage.getItem(SCANNER_BAUD_PREF_KEY), DEFAULT_BAUD_RATE);
  } catch (_err) {
    return DEFAULT_BAUD_RATE;
  }
}

export function saveBaudRate(rate) {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(SCANNER_BAUD_PREF_KEY, String(rate));
    }
  } catch (_err) { /* ignore storage restrictions */ }
}

export function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

export function apiData(json) {
  return isPlainObject(json) && isPlainObject(json.data) ? json.data : {};
}

export function extractError(json, fallback) {
  if (!isPlainObject(json)) return fallback;
  if (typeof json.error === 'string' && json.error.trim()) return json.error.trim();
  if (isPlainObject(json.error) && typeof json.error.message === 'string' && json.error.message.trim()) {
    return json.error.message.trim();
  }
  if (typeof json.message === 'string' && json.message.trim()) return json.message.trim();
  return fallback;
}

export function sanitizeDateField(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

export function isValidEmail(value) {
  const s = String(value || '').trim();
  return EMAIL_RE.test(s);
}

export function phoneDigits(value) {
  return String(value || '').replace(/\D/g, '');
}

export function isCompletePhone(value) {
  const len = phoneDigits(value).length;
  return len >= 10 && len <= 15;
}

export function formatMoney(amount) {
  const num = Number(amount);
  if (!Number.isFinite(num)) return '$0.00';
  return `$${num.toFixed(2)}`;
}

export function planDurationText(days) {
  const n = Number(days);
  if (n === 1) return 'Single-Day Access Pass';
  if (n === 7) return '7-Day Membership';
  if (n === 30) return '30-Day Membership';
  if (n === 365) return 'Full-Year Membership';
  return Number.isFinite(n) && n > 0 ? `${n}-Day Membership` : 'Paid Membership';
}

export function readIdFieldEntries(fields) {
  return fields && typeof fields === 'object'
    ? Object.entries(fields).filter(([key, value]) => AUTHORITATIVE_BARCODE_FIELDS.has(key) && typeof value === 'string' && value.trim().length > 0)
    : [];
}

export function profileDisplayName(profile) {
  if (!profile) return 'Smarter.Poker Player';
  return profile.display_full_name || profile.full_name || profile.display_name || profile.username || 'Smarter.Poker Player';
}

export function profileBirthSubtitle(profile) {
  if (profile?.birth_month_year) return `Born ${profile.birth_month_year}`;
  return 'Birthdate Not On File';
}

export function accountLinkSummaryText(accountLink) {
  if (!accountLink) return 'Invite Created';
  if (accountLink.status === 'linked_existing') {
    if (accountLink.email_sent && accountLink.sms_sent) return 'Existing Account Linked & Notified (Email & SMS)';
    if (accountLink.sms_sent && !accountLink.email_sent) return 'Existing Account Linked & Texted';
    return 'Existing Account Linked & Club Added';
  }
  if (accountLink.email_sent && accountLink.sms_sent) return 'Signup & Profile Photo Link Sent (Email & SMS)';
  if (accountLink.email_sent) return 'Signup & Profile Photo Link Emailed';
  if (accountLink.sms_sent) return 'Signup & Profile Photo Link Texted';
  if (accountLink.status === 'invite_failed') return 'Invite Could Not Be Created';
  return 'Invite Created (Pending Delivery)';
}

export function accountLinkSmsNote(accountLink) {
  if (!accountLink || accountLink.sms_sent) return null;
  if (accountLink.sms_suppressed || accountLink.sms_reason === 'sms_suppressed') {
    return 'SMS Skipped: Carrier Refused This Number';
  }
  if (accountLink.sms_opted_out || accountLink.sms_reason === 'sms_opted_out') {
    return 'SMS Skipped: Number Opted Out';
  }
  if (accountLink.sms_reason === 'sms_rate_limited') {
    return 'SMS Skipped: Rate Limit Reached';
  }
  if (accountLink.sms_reason === 'venue_sms_disabled') {
    return 'SMS Skipped: Club SMS Notifications Disabled';
  }
  if (accountLink.sms_reason === 'destination_blocked' || accountLink.sms_reason === 'invalid_phone') {
    return 'SMS Skipped: Unsupported Phone Number';
  }
  if (accountLink.sms_reason === 'missing_phone') {
    return 'SMS Skipped: No Phone Number On File';
  }
  if (accountLink.sms_reason === 'sms_unconfigured') {
    return 'SMS Unavailable On This Server';
  }
  if (accountLink.sms_reason === 'skipped_by_staff') {
    return 'SMS Invite Disabled By Staff';
  }
  if (
    accountLink.sms_reason === 'suppression_check_failed' ||
    accountLink.sms_reason === 'preferences_check_failed' ||
    accountLink.sms_reason === 'rate_limit_unavailable'
  ) {
    return 'SMS Skipped: Safety Check Unavailable';
  }
  if (accountLink.sms_reason === 'invite_token_error') {
    return 'SMS Skipped: Invite Token Unavailable';
  }
  if (accountLink.sms_reason === 'sms_send_failed' || accountLink.sms_reason === 'sms_network_error') {
    return 'SMS Delivery Failed';
  }
  return null;
}
