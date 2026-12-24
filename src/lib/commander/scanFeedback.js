/**
 * QR & Hardware Scan Feedback, Member Compliance Alerts, Ephemeral AAMVA Handoff,
 * and Lightweight Venue Activity Telemetry.
 *
 * Zero external audio assets - uses Web Audio API synthesis so scan chimes work
 * offline and add zero media requests.
 */

import { isMemberIdExpired } from './memberIdExpired';
export { isMemberIdExpired };
import { commanderFetch } from './commanderFetch';
import { isAudioMuted } from './soundEngine';

export const SCAN_SOUND_PREF_KEY = 'commander_scan_sound_enabled';
export const SCAN_AUDIO_PREFS_KEY = 'commander_scan_audio_prefs_v1';
export const SCAN_LAST_TEST_KEY = 'commander_scanner_last_test_v1';
export const SCAN_SOUND_CHANGE_EVENT = 'commander-scan-sound-change';
export const SCAN_FLASH_EVENT = 'commander:scan-flash';
export const TABLET_CAMERA_FACING_KEY = 'commander_tablet_camera_facing';
export const PENDING_AAMVA_HANDOFF_KEY = 'commander_pending_aamva_member_v1';
const PENDING_AAMVA_TTL_MS = 30_000;

export const SCAN_AUDIO_PACKS = Object.freeze({
  default: { id: 'default', label: 'Standard Desk', pitchScale: 1.0, wave: 'sine', gainBoost: 1.0 },
  front_desk: { id: 'front_desk', label: 'Front Desk (Warm Chime)', pitchScale: 1.05, wave: 'sine', gainBoost: 1.0 },
  cage: { id: 'cage', label: 'Cage / Cashier (Crisp Double)', pitchScale: 0.92, wave: 'triangle', gainBoost: 1.15 },
  floor: { id: 'floor', label: 'Floor / Brush (High Cut)', pitchScale: 1.18, wave: 'triangle', gainBoost: 1.2 },
  dealer: { id: 'dealer', label: 'Dealer Tablet (Soft Tap)', pitchScale: 0.88, wave: 'sine', gainBoost: 0.85 },
  td: { id: 'td', label: 'Tournament Director (Sharp)', pitchScale: 1.25, wave: 'triangle', gainBoost: 1.2 },
  loud_room: { id: 'loud_room', label: 'Loud Room (Max Cut + Flash)', pitchScale: 1.32, wave: 'square', gainBoost: 1.35 },
  quiet_vip: { id: 'quiet_vip', label: 'Quiet VIP Room', pitchScale: 0.82, wave: 'sine', gainBoost: 0.6 },
});

/**
 * Single authoritative set of every hardware/camera QR & ID scan telemetry event_type
 * emitted across Club Commander so ScannerHardwarePanel & Shift Handoff never drop active telemetry.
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
  'cashier_qr_reentry',
  'cashier_preorder_qr_dispense',
  'player_box_qr_custody',
  'td_qr_scan',
  'td_qr_register',
  'td_qr_rebuy',
  'td_qr_addon',
  'td_qr_eliminate',
  'bag_unbag_verify',
  'payout_qr_scan',
  'comp_quick_redeem',
  'tablet_qr_seat',
  'tablet_qr_transfer',
  'dealer_qr_seat',
  'dealer_qr_action',
  'staff_badge_override',
  'time_clock_qr_punch',
  'high_hand_qr_scan',
  'incident_qr_scan',
  'rg_qr_scan',
  'floor_call_qr_scan',
  'runner_qr_deliver',
  'card_pickup_verify',
  'promo_voucher_claim',
  'satellite_voucher_qr_redeem',
  'satellite_voucher_qr_lookup',
  'bounty_envelope_qr_reveal',
  'td_pko_qr_knockout',
  'world_hub_profile_qr_link',
  'floor_qr_spotlight',
  'open_game_qr_lineup',
  'dealer_rotation_qr_scan',
  'freeroll_qr_checkin',
  'league_qr_scan',
  'bbj_table_share_qr_scan',
  'print_station_qr_reprint',
  'print_station_followme_release',
  'report_qr_filter',
  'card_sharing_anomaly',
  'velocity_anomaly_lock',
  'custody_scan_handoff',
  'table_move_plaque_scan',
  'kiosk_lobby_checkin',
  'comp_fb_table_scan',
  'td_rush_checkin',
  'sandbox_scan_drill',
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

export function getScanAudioPrefs() {
  const defaults = {
    volume: 1,
    quietEnabled: false,
    quietStartHour: 23,
    quietEndHour: 7,
    audioPack: 'default',
    loudRoomFlash: true,
  };
  if (typeof window === 'undefined') return defaults;
  try {
    const raw = window.localStorage.getItem(SCAN_AUDIO_PREFS_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw);
    const vol = Number(parsed?.volume);
    const startH = Number(parsed?.quietStartHour);
    const endH = Number(parsed?.quietEndHour);
    const packKey = typeof parsed?.audioPack === 'string' && SCAN_AUDIO_PACKS[parsed.audioPack]
      ? parsed.audioPack
      : defaults.audioPack;
    return {
      volume: Number.isFinite(vol) ? Math.min(1, Math.max(0.1, vol)) : defaults.volume,
      quietEnabled: Boolean(parsed?.quietEnabled),
      quietStartHour: Number.isInteger(startH) && startH >= 0 && startH <= 23 ? startH : defaults.quietStartHour,
      quietEndHour: Number.isInteger(endH) && endH >= 0 && endH <= 23 ? endH : defaults.quietEndHour,
      audioPack: packKey,
      loudRoomFlash: parsed?.loudRoomFlash !== undefined ? Boolean(parsed.loudRoomFlash) : defaults.loudRoomFlash,
    };
  } catch {
    return defaults;
  }
}

export function setScanAudioPrefs(next) {
  const current = getScanAudioPrefs();
  const resolvedPack = typeof next?.audioPack === 'string' && SCAN_AUDIO_PACKS[next.audioPack]
    ? next.audioPack
    : current.audioPack;
  const merged = {
    volume: Number.isFinite(Number(next?.volume))
      ? Math.min(1, Math.max(0.1, Number(next.volume)))
      : current.volume,
    quietEnabled: next?.quietEnabled !== undefined ? Boolean(next.quietEnabled) : current.quietEnabled,
    quietStartHour: Number.isInteger(Number(next?.quietStartHour))
      ? Math.min(23, Math.max(0, Number(next.quietStartHour)))
      : current.quietStartHour,
    quietEndHour: Number.isInteger(Number(next?.quietEndHour))
      ? Math.min(23, Math.max(0, Number(next.quietEndHour)))
      : current.quietEndHour,
    audioPack: resolvedPack,
    loudRoomFlash: next?.loudRoomFlash !== undefined ? Boolean(next.loudRoomFlash) : current.loudRoomFlash,
  };
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(SCAN_AUDIO_PREFS_KEY, JSON.stringify(merged));
      window.dispatchEvent(new CustomEvent(SCAN_SOUND_CHANGE_EVENT, { detail: { enabled: isScanSoundEnabled(), prefs: merged } }));
    } catch { /* ignore */ }
  }
  return merged;
}

/**
 * Emit a Loud-Room full-edge visual flash cue (`green` | `amber` | `red`) for scan outcomes.
 * Respects `loudRoomFlash` preference and `prefers-reduced-motion`.
 */
export function emitScanVisualFlash(tone = 'success', label = '') {
  if (typeof window === 'undefined') return false;
  const prefs = getScanAudioPrefs();
  if (!prefs.loudRoomFlash && prefs.audioPack !== 'loud_room') return false;
  const normalizedTone = tone === 'error' || tone === 'danger' || tone === 'blocked'
    ? 'danger'
    : (tone === 'alert' || tone === 'warn' || tone === 'mtl_warning' ? 'warn' : 'success');
  try {
    window.dispatchEvent(new CustomEvent(SCAN_FLASH_EVENT, {
      detail: { tone: normalizedTone, label: String(label || ''), at: Date.now() },
    }));
    return true;
  } catch {
    return false;
  }
}

export function isInQuietHours(prefs = getScanAudioPrefs(), now = new Date()) {
  if (!prefs?.quietEnabled) return false;
  const hour = now instanceof Date ? now.getHours() : new Date(now).getHours();
  const start = Number(prefs.quietStartHour ?? 23);
  const end = Number(prefs.quietEndHour ?? 7);
  if (start === end) return true;
  if (start < end) return hour >= start && hour < end;
  return hour >= start || hour < end;
}

export function recordLocalScannerTestResult({ avgInterKeyMs = null, charCount = 0, source = 's740_wedge', ok = true } = {}) {
  if (typeof window === 'undefined') return null;
  const record = {
    verifiedAt: new Date().toISOString(),
    avgInterKeyMs: Number.isFinite(Number(avgInterKeyMs)) ? Math.round(Number(avgInterKeyMs)) : null,
    charCount: Number(charCount) || 0,
    source: String(source || 's740_wedge'),
    ok: Boolean(ok),
  };
  try {
    window.localStorage.setItem(SCAN_LAST_TEST_KEY, JSON.stringify(record));
  } catch { /* ignore */ }
  return record;
}

export function getLocalScannerTestResult() {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(SCAN_LAST_TEST_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Play a crisp, low-latency synthesized tone for hardware/camera QR scans.
 * Distinct chime profiles let cage and front-desk staff recognize outcome by ear.
 * @param {'success'|'vip'|'mtl_warning'|'alert'|'error'|'staff_override'|'duplicate'} kind
 */
export function playScanTone(kind = 'success', options = {}) {
  emitScanVisualFlash(kind, options?.label || '');
  if (!isScanSoundEnabled()) return false;
  const ctx = getAudioContext();
  if (!ctx) return false;
  try {
    const prefs = getScanAudioPrefs();
    const packKey = options?.audioPack && SCAN_AUDIO_PACKS[options.audioPack]
      ? options.audioPack
      : prefs.audioPack;
    const pack = SCAN_AUDIO_PACKS[packKey] || SCAN_AUDIO_PACKS.default;
    const quiet = isInQuietHours(prefs);
    const scale = prefs.volume * pack.gainBoost * (quiet ? 0.35 : 1);
    const pScale = pack.pitchScale;
    const now = ctx.currentTime;
    const playBeep = (freq, startOffset, duration, type = pack.wave, peakGain = 0.14) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const adjustedGain = Math.min(0.28, Math.max(0.015, peakGain * scale));
      osc.type = type;
      osc.frequency.setValueAtTime(freq * pScale, now + startOffset);
      gain.gain.setValueAtTime(0.0001, now + startOffset);
      gain.gain.exponentialRampToValueAtTime(adjustedGain, now + startOffset + 0.012);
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
    } else if (kind === 'vip') {
      // Rich 3-note ascending VIP arpeggio (C6 -> E6 -> G6)
      playBeep(1046.5, 0, 0.08, 'sine', 0.14);
      playBeep(1318.5, 0.07, 0.08, 'sine', 0.14);
      playBeep(1567.98, 0.14, 0.16, 'sine', 0.15);
    } else if (kind === 'mtl_warning') {
      // Urgent 3-pulse Title 31 / compliance cadence (B5 -> G5 -> B5)
      playBeep(987.77, 0, 0.09, 'triangle', 0.16);
      playBeep(783.99, 0.11, 0.09, 'triangle', 0.16);
      playBeep(987.77, 0.22, 0.14, 'triangle', 0.16);
    } else if (kind === 'staff_override') {
      // Crisp double confirmation chirp (G5 -> D6)
      playBeep(783.99, 0, 0.07, 'triangle', 0.13);
      playBeep(1174.66, 0.08, 0.12, 'sine', 0.14);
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

  if (isMemberIdExpired(member, now)) {
    alerts.push({ code: 'ID_EXPIRED', severity: 'warn', label: 'ID Expired' });
  }

  // Pre-Transaction Title 31 / MTL Early-Warning Banner
  const t31 = member.title31_rolling_24h;
  if (t31 && typeof t31 === 'object') {
    const maxSide = Number(t31.max_side || 0);
    if (t31.approaching_ctr || maxSide >= 8500) {
      alerts.push({
        code: 'TITLE31_APPROACHING_CTR',
        severity: 'danger',
        label: `Title 31 CTR Alert ($${Math.round(maxSide).toLocaleString()} / 24h)`,
      });
    } else if (t31.approaching_mtl || maxSide >= 2000) {
      alerts.push({
        code: 'TITLE31_APPROACHING_MTL',
        severity: 'warn',
        label: `Title 31 MTL Alert ($${Math.round(maxSide).toLocaleString()} / 24h)`,
      });
    }
  }

  if (
    member.time_balance_minutes !== null
    && member.time_balance_minutes !== undefined
    && member.time_balance_minutes !== ''
  ) {
    const timeMin = Number(member.time_balance_minutes);
    if (Number.isFinite(timeMin)) {
      if (timeMin === 0) {
        alerts.push({ code: 'NO_TIME', severity: 'warn', label: 'Zero Time Balance' });
      } else if (timeMin > 0 && timeMin < 15) {
        alerts.push({ code: 'LOW_TIME', severity: 'warn', label: `Low Time: ${Math.round(timeMin)}m` });
      }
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

  if (member.anomaly_warning && typeof member.anomaly_warning === 'object' && member.anomaly_warning.code) {
    alerts.push({
      code: String(member.anomaly_warning.code),
      severity: member.anomaly_warning.severity === 'danger' ? 'danger' : 'warn',
      label: String(member.anomaly_warning.label || 'Dual-Station Scan Alert'),
    });
  }

  return alerts;
}

// A scan belongs only to the originating staff member and venue, in this tab.
// Discard any legacy browser-storage copy without reading its contents.
if (typeof window !== 'undefined') {
  try { window.sessionStorage.removeItem(PENDING_AAMVA_HANDOFF_KEY); } catch { /* storage may be disabled */ }
}
let pendingId = null;
let expiryTimer = null;
function clearPendingId() {
  clearTimeout(expiryTimer);
  expiryTimer = null;
  pendingId = null;
}
function scanOwner(staff) {
  const id = staff?.id || staff?.user_id;
  return staff?.venue_id && id ? JSON.stringify([String(staff.venue_id), String(id)]) : null;
}

/**
 * `pictures` is a flatbed read: the ID photo and portrait travel in memory with
 * the details, so nobody has to scan the same card twice.
 */
export function stashPendingAamvaMember(fields, staff, pictures = null) {
  clearPendingId();
  const owner = scanOwner(staff);
  if (typeof window === 'undefined' || !fields || !owner) return false;
  const form = {};
  for (const key of ['first_name', 'last_name', 'date_of_birth', 'id_number', 'id_type', 'id_state',
    'id_expiry', 'address_street', 'address_city', 'address_state', 'address_zip']) {
    if (typeof fields[key] === 'string') form[key] = fields[key];
  }
  pendingId = { owner, fields: form, pictures: pictures?.images ? pictures : null, expiresAt: Date.now() + PENDING_AAMVA_TTL_MS };
  expiryTimer = setTimeout(clearPendingId, PENDING_AAMVA_TTL_MS);
  return true;
}

/** The whole waiting scan, as Add Member's `initialIdData`, once. */
export function consumePendingIdScan(staff) {
  const pending = pendingId;
  clearPendingId();
  if (!pending || pending.owner !== scanOwner(staff) || pending.expiresAt <= Date.now()) return null;
  const pictures = pending.pictures;
  return {
    fields: pending.fields,
    meta: {},
    source: 'scanner',
    ...(pictures ? {
      idImages: pictures.images,
      portraitPhotoUrl: pictures.portraitPhotoUrl || null,
      portraitQuality: pictures.portraitQuality || null,
      flatbedSide: pictures.sideKey || null,
    } : {}),
  };
}

export function consumePendingAamvaMember(staff) {
  return consumePendingIdScan(staff)?.fields || null;
}

let pendingWorldHubProfile = null;
let worldHubExpiryTimer = null;
function clearPendingWorldHubProfile() {
  clearTimeout(worldHubExpiryTimer);
  worldHubExpiryTimer = null;
  pendingWorldHubProfile = null;
}

export function stashPendingWorldHubProfile(profile, staff) {
  clearPendingWorldHubProfile();
  const owner = scanOwner(staff);
  if (typeof window === 'undefined' || !profile || typeof profile !== 'object' || !profile.id || !owner) {
    return false;
  }
  const clean = {
    id: String(profile.id),
    username: typeof profile.username === 'string' ? profile.username : '',
    display_name: typeof profile.display_name === 'string' ? profile.display_name : '',
    full_name: typeof profile.full_name === 'string' ? profile.full_name : '',
    display_full_name: typeof profile.display_full_name === 'string' ? profile.display_full_name : '',
    avatar_url: typeof profile.avatar_url === 'string' ? profile.avatar_url : '',
    birth_month_year: typeof profile.birth_month_year === 'string' ? profile.birth_month_year : '',
  };
  pendingWorldHubProfile = {
    owner,
    profile: clean,
    expiresAt: Date.now() + PENDING_AAMVA_TTL_MS,
  };
  worldHubExpiryTimer = setTimeout(clearPendingWorldHubProfile, PENDING_AAMVA_TTL_MS);
  return true;
}

export function consumePendingWorldHubProfile(staff) {
  const pending = pendingWorldHubProfile;
  clearPendingWorldHubProfile();
  return pending && pending.owner === scanOwner(staff) && pending.expiresAt > Date.now()
    ? pending.profile
    : null;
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
  SCAN_AUDIO_PREFS_KEY,
  SCAN_LAST_TEST_KEY,
  SCAN_SOUND_CHANGE_EVENT,
  SCAN_TELEMETRY_EVENT_TYPES,
  TABLET_CAMERA_FACING_KEY,
  PENDING_AAMVA_HANDOFF_KEY,
  isScanSoundEnabled,
  setScanSoundEnabled,
  getScanAudioPrefs,
  setScanAudioPrefs,
  isInQuietHours,
  recordLocalScannerTestResult,
  getLocalScannerTestResult,
  getPreferredTabletCameraFacing,
  setPreferredTabletCameraFacing,
  playScanTone,
  evaluateMemberScanAlerts,
  stashPendingAamvaMember,
  consumePendingAamvaMember,
  consumePendingIdScan,
  stashPendingWorldHubProfile,
  consumePendingWorldHubProfile,
  recordScanTelemetry,
};
