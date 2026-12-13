/**
 * QR & Hardware Scan Feedback, Member Compliance Alerts, Ephemeral AAMVA Handoff,
 * and Lightweight Venue Activity Telemetry.
 *
 * Zero external audio assets - uses Web Audio API synthesis so scan chimes work
 * offline and add zero media requests.
 */

import { commanderFetch } from './commanderFetch';
import { isAudioMuted } from './soundEngine';

export const SCAN_SOUND_PREF_KEY = 'commander_scan_sound_enabled';
export const SCAN_SOUND_CHANGE_EVENT = 'commander-scan-sound-change';
export const TABLET_CAMERA_FACING_KEY = 'commander_tablet_camera_facing';
export const PENDING_AAMVA_HANDOFF_KEY = 'commander_pending_aamva_member_v1';
const PENDING_AAMVA_TTL_MS = 30_000;

/**
 * Single authoritative set of every hardware/camera QR & ID scan telemetry event_type
 * emitted across Club Commander so ScannerHardwarePanel never drops active telemetry.
 */
export const SCAN_TELEMETRY_EVENT_TYPES = Object.freeze([
  'qr_scan',
  'qr_scan_blocked',
  'qr_card_revoked',
  'id_scan',
  'id_scan_walkin',
  'receipt_qr_verify',
  'waitlist_qr_scan',
  'waitlist_qr_join',
  'waitlist_qr_call',
  'waitlist_qr_seat',
  'cashier_qr_seat',
  'cashier_qr_register',
  'cashier_qr_rebuy',
  'cashier_qr_addon',
  'td_qr_scan',
  'td_qr_register',
  'td_qr_rebuy',
  'td_qr_addon',
  'td_qr_eliminate',
  'comp_quick_redeem',
  'tablet_qr_seat',
  'dealer_qr_seat',
  'staff_badge_override',
  'time_clock_qr_punch',
]);

let sharedAudioCtx = null;

export function isScanSoundEnabled() {
  if (typeof window === 'undefined') return true;
  if (isAudioMuted()) return false;
  try {
    return window.localStorage.getItem(SCAN_SOUND_PREF_KEY) !== 'false';
  } catch {
    return true;
  }
}

export function setScanSoundEnabled(enabled) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SCAN_SOUND_PREF_KEY, enabled ? 'true' : 'false');
    window.dispatchEvent(new CustomEvent(SCAN_SOUND_CHANGE_EVENT, { detail: { enabled: Boolean(enabled) } }));
  } catch {
    // ignore storage errors
  }
}

export function getPreferredTabletCameraFacing(fallback = 'environment') {
  if (typeof window === 'undefined') return fallback;
  try {
    const saved = window.localStorage.getItem(TABLET_CAMERA_FACING_KEY);
    if (saved === 'user' || saved === 'environment') return saved;
  } catch {
    // ignore
  }
  return fallback;
}

export function setPreferredTabletCameraFacing(facing) {
  if (typeof window === 'undefined') return;
  if (facing !== 'user' && facing !== 'environment') return;
  try {
    window.localStorage.setItem(TABLET_CAMERA_FACING_KEY, facing);
  } catch {
    // ignore
  }
}

function getAudioContext() {
  if (typeof window === 'undefined') return null;
  const Ctor = window.AudioContext || window.webkitAudioContext;
  if (!Ctor) return null;
  try {
    if (!sharedAudioCtx) sharedAudioCtx = new Ctor();
    if (sharedAudioCtx.state === 'suspended') {
      sharedAudioCtx.resume().catch(() => {});
    }
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

/**
 * Play a crisp, low-latency synthesized tone for hardware/camera QR scans.
 * @param {'success'|'alert'|'error'|'duplicate'} kind
 */
export function playScanTone(kind = 'success') {
  if (!isScanSoundEnabled()) return false;
  const ctx = getAudioContext();
  if (!ctx) return false;
  try {
    const now = ctx.currentTime;
    const playBeep = (freq, startOffset, duration, type = 'sine', peakGain = 0.14) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now + startOffset);
      gain.gain.setValueAtTime(0.0001, now + startOffset);
      gain.gain.exponentialRampToValueAtTime(peakGain, now + startOffset + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + startOffset + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + startOffset);
      osc.stop(now + startOffset + duration + 0.015);
    };

    if (kind === 'success') {
      // Pleasant ascending poker-desk chime (C6 -> E6)
      playBeep(1046.5, 0, 0.09, 'sine', 0.14);
      playBeep(1318.5, 0.075, 0.13, 'sine', 0.14);
    } else if (kind === 'alert') {
      // Two crisp mid-high attention pings (A5 -> A5)
      playBeep(880, 0, 0.09, 'triangle', 0.15);
      playBeep(880, 0.12, 0.11, 'triangle', 0.15);
    } else if (kind === 'error') {
      // Distinct low descending refusal buzz (320Hz -> 210Hz)
      playBeep(320, 0, 0.14, 'sawtooth', 0.1);
      playBeep(210, 0.15, 0.18, 'sawtooth', 0.1);
    } else {
      // Subtle single soft tick for duplicate-scan cooldown
      playBeep(660, 0, 0.055, 'sine', 0.07);
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Evaluate high-visibility compliance, ID expiry, time balance, and comp alerts
 * for a scanned member record.
 * @param {object} member
 * @param {Date} [now]
 * @returns {Array<{ code: string, severity: 'danger'|'warn'|'info', label: string }>}
 */
export function evaluateMemberScanAlerts(member, now = new Date()) {
  if (!member || typeof member !== 'object') return [];
  const alerts = [];

  const status = String(member.membership_status || '').toLowerCase();
  if (member.is_banned || status === 'banned') {
    alerts.push({ code: 'BANNED', severity: 'danger', label: 'Banned Member' });
  } else if (member.self_excluded || member.is_self_excluded) {
    alerts.push({ code: 'SELF_EXCLUDED', severity: 'danger', label: 'Self-Excluded' });
  } else if (status === 'suspended') {
    alerts.push({ code: 'SUSPENDED', severity: 'danger', label: 'Membership Suspended' });
  } else if (status === 'expired') {
    alerts.push({ code: 'MEMBERSHIP_EXPIRED', severity: 'warn', label: 'Membership Expired' });
  }

  if (member.id_expiry) {
    const expStr = String(member.id_expiry).slice(0, 10);
    const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    if (/^\d{4}-\d{2}-\d{2}$/.test(expStr) && expStr < todayStr) {
      alerts.push({ code: 'ID_EXPIRED', severity: 'warn', label: 'ID Expired' });
    }
  }

  const timeMin = Number(member.time_balance_minutes);
  if (Number.isFinite(timeMin)) {
    if (timeMin === 0) {
      alerts.push({ code: 'NO_TIME', severity: 'warn', label: 'Zero Time Balance' });
    } else if (timeMin > 0 && timeMin < 15) {
      alerts.push({ code: 'LOW_TIME', severity: 'warn', label: `Low Time: ${Math.round(timeMin)}m` });
    }
  }

  const comps = Number(member.comp_balance);
  if (Number.isFinite(comps) && comps > 0) {
    alerts.push({ code: 'COMP_READY', severity: 'info', label: `Comps: $${comps.toFixed(2)}` });
  }

  const tier = String(member.membership_tier || '').toLowerCase();
  if (tier === 'vip' || tier === 'founding' || tier === 'platinum') {
    alerts.push({ code: 'VIP', severity: 'info', label: `${tier.toUpperCase()} Member` });
  }

  return alerts;
}

/**
 * Ephemeral sessionStorage handoff for S740 AAMVA PDF417 walk-in scans.
 * Stores ONLY structured registration form fields (never ID images or raw barcode dumps)
 * and expires automatically after 30 seconds or on first read.
 */
export function stashPendingAamvaMember(fields) {
  if (typeof window === 'undefined' || !fields) return false;
  try {
    const safe = {
      first_name: fields.first_name || '',
      last_name: fields.last_name || '',
      date_of_birth: fields.date_of_birth || '',
      id_number: fields.id_number || '',
      id_type: fields.id_type || 'drivers_license',
      id_state: fields.id_state || '',
      id_expiry: fields.id_expiry || '',
      address_street: fields.address_street || '',
      address_city: fields.address_city || '',
      address_state: fields.address_state || '',
      address_zip: fields.address_zip || '',
      expiresAt: Date.now() + PENDING_AAMVA_TTL_MS,
    };
    window.sessionStorage.setItem(PENDING_AAMVA_HANDOFF_KEY, JSON.stringify(safe));
    return true;
  } catch {
    return false;
  }
}

export function consumePendingAamvaMember() {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(PENDING_AAMVA_HANDOFF_KEY);
    window.sessionStorage.removeItem(PENDING_AAMVA_HANDOFF_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || (parsed.expiresAt && Date.now() > parsed.expiresAt)) return null;
    const { expiresAt: _drop, ...fields } = parsed;
    return fields;
  } catch {
    return null;
  }
}

/**
 * Fire-and-forget scan telemetry into the existing venue activity feed
 * (`POST /api/commander/activity`). Never throws or blocks user interactions.
 */
export function recordScanTelemetry({
  venueId,
  eventType = 'qr_scan',
  message,
  detail = '',
  memberId = null,
  tableNumber = null,
  metadata = {},
  fetchImpl = null,
} = {}) {
  if (!venueId || !message || typeof window === 'undefined') return;
  try {
    const payload = {
      venue_id: venueId,
      event_type: eventType,
      message: String(message).slice(0, 180),
      detail: String(detail || '').slice(0, 240),
      ...(memberId ? { member_id: memberId } : {}),
      ...(tableNumber != null ? { table_number: Number(tableNumber) || undefined } : {}),
      metadata: {
        ...metadata,
        recorded_at: new Date().toISOString(),
      },
    };
    const doFetch = typeof fetchImpl === 'function' ? fetchImpl : commanderFetch;
    doFetch('/api/commander/activity', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }).catch(() => {});
  } catch {
    // telemetry is strictly best-effort
  }
}

export default {
  SCAN_SOUND_PREF_KEY,
  SCAN_SOUND_CHANGE_EVENT,
  SCAN_TELEMETRY_EVENT_TYPES,
  TABLET_CAMERA_FACING_KEY,
  PENDING_AAMVA_HANDOFF_KEY,
  isScanSoundEnabled,
  setScanSoundEnabled,
  getPreferredTabletCameraFacing,
  setPreferredTabletCameraFacing,
  playScanTone,
  evaluateMemberScanAlerts,
  stashPendingAamvaMember,
  consumePendingAamvaMember,
  recordScanTelemetry,
};
