/**
 * TV Display Preferences, #SmarterDesign Waitlist Defaults, Portrait Mode,
 * Fleet Telemetry, Force-Reload Guard & Public Embed Snippet Helpers.
 *
 * Persisted per-display accessibility prefs in localStorage:
 *  - High-Contrast / Color-Blind Safe palette
 *  - TV Overscan Safe-Area Margin (0% | 2.5% | 5%)
 *  - OLED Burn-In Pixel-Shift (gentle periodic 2px micro-orbit)
 *
 * Shared pure helpers for:
 *  - Waitlist TV #SmarterDesign Standard default palette (preserving any
 *    explicitly saved room custom colors)
 *  - Portrait (9:16) vs Landscape (16:9) orientation resolution
 *  - Fleet telemetry sanitization & version-currency check
 *  - Single-shot per-TV force-reload nonce guard (sessionStorage, fail-closed)
 *  - Public website embed URL & iframe snippet generation
 */
import { DESK_COLOR_KEYS, normalizeSdColor } from './sdPalette';

export const DISPLAY_PREFS_KEY = 'commander_tv_display_prefs_v1';
export const TV_FORCE_RELOAD_STORAGE_PREFIX = 'commander_tv_force_reload_nonce:';
export const TV_HARD_REPAIR_STORAGE_PREFIX = 'commander_tv_hard_repair_nonce:';
export const TV_DEGRADED_FEED_AGE_SEC = 120;
export const TV_RECENT_ERROR_WINDOW_MS = 5 * 60 * 1000;
export const PUBLISHED_FIRETV_APK_VERSION = '1.2.1';
export const SOURCE_FIRETV_APK_VERSION = '1.3.0';
export const TV_ORIENTATIONS = Object.freeze(['landscape', 'portrait']);
export const TV_BILINGUAL_MODES = Object.freeze(['off', 'rotate', 'dual']);
export const CHIME_PROFILE_EVENTS = Object.freeze(['high_hand', 'bbj', 'table_break', 'emergency']);

export const DEFAULT_CHIME_PROFILES = Object.freeze({
  chimes: Object.freeze({
    high_hand: Object.freeze({ enabled: true, volume: 0.8 }),
    bbj: Object.freeze({ enabled: true, volume: 1.0 }),
    table_break: Object.freeze({ enabled: true, volume: 0.7 }),
    emergency: Object.freeze({ enabled: true, volume: 1.0 }),
  }),
  voice_volume: 1.0,
  quiet_hours: Object.freeze({
    enabled: false,
    start: '02:00',
    end: '08:00',
    mute_emergency: false,
    mute_voice: true,
  }),
});

const HH_MM_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * Sanitize per-TV audio chime profile & quiet-hours configuration stored in
 * commander_table_displays.config.audio_profile.
 */
export function sanitizeTvChimeProfiles(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const srcChimes = src.chimes && typeof src.chimes === 'object' && !Array.isArray(src.chimes)
    ? src.chimes
    : src;
  const chimes = {};
  for (const evt of CHIME_PROFILE_EVENTS) {
    const def = DEFAULT_CHIME_PROFILES.chimes[evt];
    const item = srcChimes[evt] && typeof srcChimes[evt] === 'object' ? srcChimes[evt] : {};
    const rawVol = item.volume !== undefined ? Number(item.volume) : def.volume;
    const clampedVol = Number.isFinite(rawVol)
      ? Math.round(Math.max(0, Math.min(1, rawVol)) * 100) / 100
      : def.volume;
    chimes[evt] = {
      enabled: item.enabled !== undefined ? Boolean(item.enabled) : def.enabled,
      volume: clampedVol,
    };
  }
  const srcQuiet = src.quiet_hours && typeof src.quiet_hours === 'object' && !Array.isArray(src.quiet_hours)
    ? src.quiet_hours
    : {};
  const startRaw = typeof srcQuiet.start === 'string' ? srcQuiet.start.trim() : '';
  const endRaw = typeof srcQuiet.end === 'string' ? srcQuiet.end.trim() : '';
  const rawVoiceVol = src.voice_volume !== undefined ? Number(src.voice_volume) : DEFAULT_CHIME_PROFILES.voice_volume;
  const voiceVolume = Number.isFinite(rawVoiceVol)
    ? Math.round(Math.max(0, Math.min(1, rawVoiceVol)) * 100) / 100
    : DEFAULT_CHIME_PROFILES.voice_volume;
  return {
    chimes,
    voice_volume: voiceVolume,
    quiet_hours: {
      enabled: srcQuiet.enabled === true,
      start: HH_MM_RE.test(startRaw) ? startRaw : DEFAULT_CHIME_PROFILES.quiet_hours.start,
      end: HH_MM_RE.test(endRaw) ? endRaw : DEFAULT_CHIME_PROFILES.quiet_hours.end,
      mute_emergency: srcQuiet.mute_emergency === true,
      mute_voice: srcQuiet.mute_voice !== undefined ? Boolean(srcQuiet.mute_voice) : true,
    },
  };
}

/**
 * #SmarterDesign Standard palette for Waitlist TVs in rooms with no saved
 * custom colors: Deep Navy stage, Satin panels, Deep Cobalt headers, Ice/Frost
 * typography. Every hex is an approved SD_SWATCHES token and passes 4.5:1+.
 */
export const SMARTERDESIGN_WAITLIST_PALETTE = Object.freeze({
  headerColor: '#1054AE',
  accentColor: '#F2F7FF',
  bgColor: '#040D18',
  cardBgColor: '#0A1829',
  textColor: '#F2F7FF',
  borderColor: '#445E77',
});

export const DEFAULT_DISPLAY_PREFS = Object.freeze({
  highContrast: false,
  overscanPct: 0, // 0 | 2.5 | 5
  burnInShift: false,
});

export const OVERSCAN_OPTIONS = Object.freeze([0, 2.5, 5]);

/** True when a room has explicitly saved at least one custom waitlist color. */
export function hasSavedWaitlistColors(saved) {
  if (!saved || typeof saved !== 'object') return false;
  return DESK_COLOR_KEYS.some((key) => typeof saved[key] === 'string' && saved[key].trim().length > 0);
}

/**
 * Resolve Waitlist TV theme colors for a room:
 *  - Rooms with no saved custom colors default to SMARTERDESIGN_WAITLIST_PALETTE.
 *  - Rooms with explicitly saved custom colors keep their saved values (normalized
 *    to approved #SmarterDesign swatches), filling any unset key from the standard.
 */
export function resolveWaitlistThemeColors(saved) {
  const obj = saved && typeof saved === 'object' ? saved : {};
  if (!hasSavedWaitlistColors(obj)) {
    return { ...SMARTERDESIGN_WAITLIST_PALETTE, isDefault: true };
  }
  const resolved = { isDefault: false };
  for (const key of DESK_COLOR_KEYS) {
    const raw = typeof obj[key] === 'string' ? obj[key].trim() : '';
    resolved[key] = raw
      ? normalizeSdColor(raw, SMARTERDESIGN_WAITLIST_PALETTE[key])
      : SMARTERDESIGN_WAITLIST_PALETTE[key];
  }
  return resolved;
}

/** Normalize a TV orientation string to 'portrait' or 'landscape'. */
export function normalizeTvOrientation(value) {
  return String(value || '').trim().toLowerCase() === 'portrait' ? 'portrait' : 'landscape';
}

/**
 * Resolve active TV orientation:
 *   1. Explicit URL query ?orientation=portrait|landscape (preview or forced)
 *   2. Software rotation (?rotation=90|270 or deviceConfig.config.rotation_deg === 90|270) -> portrait
 *   3. Paired TV deviceConfig.config.orientation
 *   4. Default 'landscape'
 */
export function resolveTvOrientation(queryOrientation, deviceConfig, queryRotation = null) {
  const q = Array.isArray(queryOrientation) ? queryOrientation[0] : queryOrientation;
  const cleanQ = String(q || '').trim().toLowerCase();
  if (cleanQ === 'portrait' || cleanQ === 'landscape') return cleanQ;
  const rawRot = queryRotation !== null && queryRotation !== undefined && queryRotation !== ''
    ? (Array.isArray(queryRotation) ? queryRotation[0] : queryRotation)
    : (deviceConfig?.config?.rotation_deg ?? deviceConfig?.rotation_deg);
  const rotNum = Number(rawRot);
  if (rotNum === 90 || rotNum === 270 || rotNum === -90) return 'portrait';
  const cfgOrient = String(deviceConfig?.config?.orientation || deviceConfig?.orientation || '').trim().toLowerCase();
  if (cfgOrient === 'portrait' || cfgOrient === 'landscape') return cfgOrient;
  return 'landscape';
}

const VIEWPORT_RE = /^\d{2,5}x\d{2,5}$/;
const ERROR_CODE_RE = /^[A-Za-z0-9_.:-]{1,48}$/;
const IPV4_RE = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/;
const NATIVE_VER_RE = /^[0-9A-Za-z._-]{1,24}$/;
const UNVERSIONED = new Set(['', 'local', 'dev', 'unknown']);
const WAKE_LOCK_STATES = new Set(['screen+video', 'screen', 'video', 'pending', 'active', 'none', 'starting', 'failed']);
const TELEMETRY_HEALTH_STATUSES = new Set(['healthy', 'degraded']);
const TELEMETRY_DEGRADED_REASONS = new Set(['low_fps', 'high_latency', 'ws_drops', 'low_ram']);
const VALID_TEXT_SCALES = new Set([100, 112, 125]);

/** Sanitize heartbeat telemetry stored in commander_table_displays.config.telemetry. */
export function sanitizeTvTelemetry(raw, nowIso = new Date().toISOString()) {
  if (!raw || typeof raw !== 'object') return null;
  const buildShaRaw = typeof raw.build_sha === 'string' ? raw.build_sha.trim().slice(0, 64) : '';
  const versionRaw = typeof raw.app_version === 'string' && raw.app_version.trim()
    ? raw.app_version.trim().slice(0, 64)
    : buildShaRaw;
  const effectiveSha = buildShaRaw || versionRaw;
  const viewportRaw = typeof raw.viewport === 'string' ? raw.viewport.trim() : '';
  const viewport = VIEWPORT_RE.test(viewportRaw) ? viewportRaw : '';
  const orientRaw = String(raw.orientation || '').trim().toLowerCase();
  const orientation = TV_ORIENTATIONS.includes(orientRaw) ? orientRaw : '';
  const screenRaw = typeof raw.screen === 'string' ? raw.screen.trim().slice(0, 32) : '';
  const renderedRaw = typeof raw.rendered_screen === 'string'
    ? raw.rendered_screen.trim().slice(0, 120)
    : screenRaw;

  const hasFullscreen = typeof raw.is_fullscreen === 'boolean';
  const wakeRaw = typeof raw.wake_lock === 'string' ? raw.wake_lock.trim().toLowerCase() : '';
  const wakeLock = WAKE_LOCK_STATES.has(wakeRaw) ? wakeRaw : '';
  const scaleNum = Number(raw.stage_scale);
  const stageScale = Number.isFinite(scaleNum) && scaleNum > 0 && scaleNum <= 4
    ? Number(scaleNum.toFixed(3))
    : null;
  const rotNum = Number(raw.rotation_deg);
  const rotationDeg = rotNum === 0 || rotNum === 90 || rotNum === 270 ? rotNum : null;
  const overNum = Number(raw.overscan_pct);
  const overscanPct = Number.isFinite(overNum) && overNum >= 0 && overNum <= 5
    ? Math.round(overNum * 2) / 2
    : null;
  const hasFireTv = typeof raw.is_fire_tv === 'boolean';
  const hasAudioUnlocked = typeof raw.audio_unlocked === 'boolean';
  const hasVoicePaEnabled = typeof raw.voice_pa_enabled === 'boolean';
  const rawAnnouncerVoice = typeof raw.announcer_voice === 'string' ? raw.announcer_voice.trim().toLowerCase() : '';
  const announcerVoice = ['gideon', 'helena', 'fraser'].includes(rawAnnouncerVoice) ? rawAnnouncerVoice : '';
  const rawLastAnnAt = typeof raw.last_announcement_at === 'string' ? raw.last_announcement_at.trim() : '';
  const parsedLastAnnAt = rawLastAnnAt ? Date.parse(rawLastAnnAt) : NaN;
  const lastAnnouncementAt = Number.isFinite(parsedLastAnnAt) ? new Date(parsedLastAnnAt).toISOString() : '';
  const hasFsRecovery = typeof raw.fullscreen_recovery_required === 'boolean';
  const scalePctNum = Number(raw.text_scale);
  const textScale = VALID_TEXT_SCALES.has(scalePctNum) ? scalePctNum : null;
  const ageNum = Number(raw.data_age_sec);
  const dataAgeSec = raw.data_age_sec !== undefined && raw.data_age_sec !== null && raw.data_age_sec !== ''
    && Number.isFinite(ageNum) && ageNum >= 0 && ageNum <= 86400
    ? Math.round(ageNum)
    : null;
  const rawErrCode = typeof raw.last_error_code === 'string' ? raw.last_error_code.trim() : '';
  const lastErrorCode = ERROR_CODE_RE.test(rawErrCode) ? rawErrCode : '';
  const rawErrAt = typeof raw.last_error_at === 'string' ? raw.last_error_at.trim() : '';
  const parsedErrAt = rawErrAt ? Date.parse(rawErrAt) : NaN;
  const lastErrorAt = Number.isFinite(parsedErrAt) ? new Date(parsedErrAt).toISOString() : '';
  const rawLanIp = typeof raw.lan_ip === 'string' ? raw.lan_ip.trim() : '';
  const lanIp = IPV4_RE.test(rawLanIp) ? rawLanIp : '';
  const rssiNum = Number(raw.wifi_rssi);
  const wifiRssi = raw.wifi_rssi !== undefined && raw.wifi_rssi !== null && raw.wifi_rssi !== ''
    && Number.isFinite(rssiNum) && rssiNum >= -120 && rssiNum <= 0
    ? Math.round(rssiNum)
    : null;
  const rawNativeVer = typeof raw.native_app_version === 'string' ? raw.native_app_version.trim() : '';
  const nativeAppVersion = NATIVE_VER_RE.test(rawNativeVer) ? rawNativeVer : '';
  const hasHdmiConnected = typeof raw.hdmi_connected === 'boolean';
  const crashesNum = raw.render_crashes !== undefined && raw.render_crashes !== null && raw.render_crashes !== ''
    ? Number(raw.render_crashes)
    : NaN;
  const renderCrashes = Number.isFinite(crashesNum) && crashesNum >= 0
    ? Math.min(999, Math.floor(crashesNum))
    : null;
  const driftNum = raw.clock_drift_ms !== undefined && raw.clock_drift_ms !== null && raw.clock_drift_ms !== ''
    ? Number(raw.clock_drift_ms)
    : NaN;
  const clockDriftMs = Number.isFinite(driftNum) && Math.abs(driftNum) <= 86_400_000
    ? Math.round(driftNum)
    : null;

  const gapNum = Number(raw.frame_gap_ms);
  const frameGapMs = raw.frame_gap_ms != null && Number.isFinite(gapNum) && gapNum >= 0 ? Math.min(60000, Math.round(gapNum)) : null;
  const motion = ['full', 'lite'].includes(raw.motion) ? raw.motion : '';
  const gpu = typeof raw.gpu === 'string' ? raw.gpu.replace(/[^\w .,()/+-]/g, '').trim().slice(0, 60) : '';
  const fpsNum = raw.fps !== undefined && raw.fps !== null && raw.fps !== '' ? Number(raw.fps) : NaN;
  const fps = Number.isFinite(fpsNum) && fpsNum >= 0 && fpsNum <= 240 ? Number(fpsNum.toFixed(1)) : null;
  const heapNum = raw.heap_mb !== undefined && raw.heap_mb !== null && raw.heap_mb !== '' ? Number(raw.heap_mb) : NaN;
  const heapMb = Number.isFinite(heapNum) && heapNum >= 0 && heapNum <= 16384 ? Number(heapNum.toFixed(1)) : null;
  const wsNum = raw.ws_reconnects !== undefined && raw.ws_reconnects !== null && raw.ws_reconnects !== '' ? Number(raw.ws_reconnects) : NaN;
  const wsReconnects = Number.isFinite(wsNum) && wsNum >= 0 ? Math.min(9999, Math.floor(wsNum)) : null;
  const p95Num = raw.api_p95_ms !== undefined && raw.api_p95_ms !== null && raw.api_p95_ms !== '' ? Number(raw.api_p95_ms) : NaN;
  const apiP95Ms = Number.isFinite(p95Num) && p95Num >= 0 ? Math.min(120000, Math.round(p95Num)) : null;
  const healthRaw = typeof raw.health_status === 'string' ? raw.health_status.trim().toLowerCase() : '';
  const healthStatus = TELEMETRY_HEALTH_STATUSES.has(healthRaw) ? healthRaw : '';
  const reasonRaw = typeof raw.degraded_reason === 'string' ? raw.degraded_reason.trim().toLowerCase() : '';
  const degradedReason = TELEMETRY_DEGRADED_REASONS.has(reasonRaw) ? reasonRaw : null;

  if (
    !versionRaw &&
    !effectiveSha &&
    !viewport &&
    !orientation &&
    !renderedRaw &&
    !hasFullscreen &&
    !wakeLock &&
    stageScale === null &&
    rotationDeg === null &&
    overscanPct === null &&
    !hasFireTv &&
    !hasAudioUnlocked &&
    !hasVoicePaEnabled &&
    !announcerVoice &&
    !lastAnnouncementAt &&
    fps === null &&
    heapMb === null &&
    wsReconnects === null &&
    apiP95Ms === null &&
    !healthStatus &&
    degradedReason === null &&
    !hasFsRecovery &&
    textScale === null &&
    dataAgeSec === null &&
    !lastErrorCode &&
    !lastErrorAt &&
    !lanIp &&
    wifiRssi === null &&
    !nativeAppVersion &&
    !hasHdmiConnected &&
    renderCrashes === null &&
    clockDriftMs === null
  ) {
    return null;
  }

  return {
    ...(versionRaw ? { app_version: versionRaw } : {}),
    ...(effectiveSha ? { build_sha: effectiveSha } : {}),
    ...(viewport ? { viewport } : {}),
    ...(orientation ? { orientation } : {}),
    ...(screenRaw ? { screen: screenRaw } : {}),
    ...(renderedRaw ? { rendered_screen: renderedRaw } : {}),
    ...(hasFullscreen ? { is_fullscreen: raw.is_fullscreen } : {}),
    ...(wakeLock ? { wake_lock: wakeLock } : {}),
    ...(stageScale !== null ? { stage_scale: stageScale } : {}),
    ...(rotationDeg !== null ? { rotation_deg: rotationDeg } : {}),
    ...(overscanPct !== null ? { overscan_pct: overscanPct } : {}),
    ...(hasFireTv ? { is_fire_tv: raw.is_fire_tv } : {}),
    ...(hasAudioUnlocked ? { audio_unlocked: raw.audio_unlocked } : {}),
    ...(hasVoicePaEnabled ? { voice_pa_enabled: raw.voice_pa_enabled } : {}),
    ...(announcerVoice ? { announcer_voice: announcerVoice } : {}),
    ...(lastAnnouncementAt ? { last_announcement_at: lastAnnouncementAt } : {}),
    ...(fps !== null ? { fps } : {}),
    ...(frameGapMs !== null ? { frame_gap_ms: frameGapMs } : {}),
    ...(motion ? { motion } : {}),
    ...(gpu ? { gpu } : {}),
    ...(heapMb !== null ? { heap_mb: heapMb } : {}),
    ...(wsReconnects !== null ? { ws_reconnects: wsReconnects } : {}),
    ...(apiP95Ms !== null ? { api_p95_ms: apiP95Ms } : {}),
    ...(healthStatus ? { health_status: healthStatus } : {}),
    ...(degradedReason !== null ? { degraded_reason: degradedReason } : {}),
    ...(hasFsRecovery ? { fullscreen_recovery_required: raw.fullscreen_recovery_required } : {}),
    ...(textScale !== null ? { text_scale: textScale } : {}),
    ...(dataAgeSec !== null ? { data_age_sec: dataAgeSec } : {}),
    ...(lastErrorCode ? { last_error_code: lastErrorCode } : {}),
    ...(lastErrorAt ? { last_error_at: lastErrorAt } : {}),
    ...(lanIp ? { lan_ip: lanIp } : {}),
    ...(wifiRssi !== null ? { wifi_rssi: wifiRssi } : {}),
    ...(nativeAppVersion ? { native_app_version: nativeAppVersion } : {}),
    ...(hasHdmiConnected ? { hdmi_connected: raw.hdmi_connected } : {}),
    ...(renderCrashes !== null ? { render_crashes: renderCrashes } : {}),
    ...(clockDriftMs !== null ? { clock_drift_ms: clockDriftMs } : {}),
    reported_at: nowIso,
  };
}

/** Compare simple numeric dotted semver strings (returns -1, 0, or 1). */
export function compareSemver(a, b) {
  const pa = String(a || '').replace(/^v/i, '').split('.').map((n) => Math.max(0, parseInt(n, 10) || 0));
  const pb = String(b || '').replace(/^v/i, '').split('.').map((n) => Math.max(0, parseInt(n, 10) || 0));
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i += 1) {
    const va = pa[i] || 0;
    const vb = pb[i] || 0;
    if (va < vb) return -1;
    if (va > vb) return 1;
  }
  return 0;
}

/** True when a Fire TV Kiosk stick reports an older native APK version than published. */
export function isFireTvApkOutdated(reportedVersion, targetVersion = PUBLISHED_FIRETV_APK_VERSION) {
  const clean = typeof reportedVersion === 'string' ? reportedVersion.trim() : '';
  if (!clean || !/^\d+(?:\.\d+){1,2}/.test(clean)) return false;
  return compareSemver(clean, targetVersion) < 0;
}

/**
 * Honest TV fleet health classification combining heartbeat liveness, feed
 * freshness (`data_age_sec`), recent API errors, and Fire TV hardware posture.
 * Returns `{ status: 'healthy' | 'degraded' | 'offline', warnings: string[], data_age_sec: number | null }`.
 */
export function classifyTvHealth(device, nowMs = Date.now()) {
  const isOnline = Boolean(device?.is_online);
  if (!isOnline) {
    return { status: 'offline', warnings: [], data_age_sec: null };
  }
  const tele = device?.config?.telemetry && typeof device.config.telemetry === 'object'
    ? device.config.telemetry
    : {};
  const warnings = [];
  const dataAge = Number.isFinite(Number(tele.data_age_sec)) ? Math.round(Number(tele.data_age_sec)) : null;
  let degraded = false;

  if (dataAge !== null && dataAge > TV_DEGRADED_FEED_AGE_SEC) {
    degraded = true;
    const mins = Math.max(2, Math.floor(dataAge / 60));
    warnings.push(`Feed Stale (${mins}m)`);
  }
  if (tele.last_error_code) {
    const errAtMs = tele.last_error_at ? Date.parse(tele.last_error_at) : nowMs;
    if (!Number.isFinite(errAtMs) || nowMs - errAtMs <= TV_RECENT_ERROR_WINDOW_MS) {
      degraded = true;
      warnings.push(`Feed Error (${tele.last_error_code})`);
    }
  }
  if (tele.fullscreen_recovery_required === true || (tele.is_fire_tv === true && tele.is_fullscreen === false)) {
    degraded = true;
    warnings.push('Windowed (Press OK)');
  }
  if (tele.wake_lock === 'none' || tele.wake_lock === 'failed') {
    degraded = true;
    warnings.push('Wake Lock Off');
  }
  if (tele.receiver?.conflict && nowMs - Date.parse(tele.receiver.conflict) < 120000) {
    degraded = true;
    warnings.push('Possible Duplicate TV Sessions');
  }
  if (tele.screen_ready === false) {
    degraded = true;
    warnings.push('Waiting For Screen Report');
  }
  if (tele.health_status === 'degraded') {
    degraded = true;
    warnings.push('Receiver Performance Degraded');
  }
  if (tele.hdmi_connected === false) {
    degraded = true;
    warnings.push('HDMI Disconnected / TV Off');
  }
  if (Number(tele.render_crashes) > 0) {
    warnings.push(`WebView Recovered (${Math.floor(Number(tele.render_crashes))}x)`);
  }

  return {
    status: degraded ? 'degraded' : 'healthy',
    warnings,
    data_age_sec: dataAge,
  };
}

export const TV_WALL_SLICES = Object.freeze(['', '1/2', '2/2', '1/3', '2/3', '3/3']);
export const TV_FALLBACK_SCREENS = Object.freeze([
  '',
  'waitlist',
  'promotions',
  'announcements',
  'leaderboard',
  'tables',
  'combined',
]);

/** Validate a multi-TV waitlist wall split slice ('', '1/2', '2/2', '1/3', '2/3', '3/3'). */
export function normalizeWallSlice(raw) {
  if (raw === undefined || raw === null || raw === '') return '';
  const clean = String(raw).trim();
  return TV_WALL_SLICES.includes(clean) ? clean : null;
}

/** Validate a smart empty-state fallback screen slug. */
export function normalizeFallbackScreen(raw) {
  if (raw === undefined || raw === null || raw === '') return '';
  const clean = String(raw).trim().toLowerCase();
  return TV_FALLBACK_SCREENS.includes(clean) ? clean : null;
}

/**
 * Deterministically partition a list of games/items across N side-by-side wall TVs.
 * Every item appears on exactly one screen with zero drops or duplicates.
 */
export function partitionItemsForWallSlice(items, sliceRaw) {
  const list = Array.isArray(items) ? items : [];
  const slice = normalizeWallSlice(sliceRaw);
  if (!slice) {
    return { items: list, index: 1, total: 1, active: false, slice: '' };
  }
  const [idxStr, totalStr] = slice.split('/');
  const index = Number(idxStr);
  const total = Number(totalStr);
  if (!Number.isInteger(index) || !Number.isInteger(total) || total < 2 || index < 1 || index > total) {
    return { items: list, index: 1, total: 1, active: false, slice: '' };
  }
  const n = list.length;
  const base = Math.floor(n / total);
  const rem = n % total;
  let start = 0;
  for (let i = 1; i < index; i += 1) {
    start += base + (i <= rem ? 1 : 0);
  }
  const size = base + (index <= rem ? 1 : 0);
  return {
    items: list.slice(start, start + size),
    index,
    total,
    active: true,
    slice,
  };
}

export const DEFAULT_TV_AUTOMATION = Object.freeze({
  auto_dim_when_room_closed: false,
  auto_high_hand_takeover: false,
  auto_bbj_takeover: false,
  auto_tournament_takeover: false,
  auto_new_game_takeover: false,
  low_bandwidth_mode: false,
  high_hand_takeover_zone: '',
});

export function normalizeTvAutomation(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const rawZone = typeof src.high_hand_takeover_zone === 'string'
    ? src.high_hand_takeover_zone.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 32)
    : '';
  return {
    auto_dim_when_room_closed: src.auto_dim_when_room_closed === true,
    auto_high_hand_takeover: src.auto_high_hand_takeover === true,
    auto_bbj_takeover: src.auto_bbj_takeover === true,
    auto_tournament_takeover: src.auto_tournament_takeover === true,
    auto_new_game_takeover: src.auto_new_game_takeover === true,
    low_bandwidth_mode: src.low_bandwidth_mode === true,
    high_hand_takeover_zone: rawZone,
  };
}

/**
 * Claim a per-TV hard_repair_nonce in sessionStorage (single-shot guard so a
 * remote cache clear + repair never triggers an infinite reload loop).
 */
export function claimTvHardRepair(storage, deviceId, nonce) {
  const id = String(deviceId || '').trim();
  const n = String(nonce ?? '').trim();
  if (!storage || !id || !n) return false;
  const key = `${TV_HARD_REPAIR_STORAGE_PREFIX}${id}`;
  try {
    if (storage.getItem(key) === n) return false;
    storage.setItem(key, n);
    return storage.getItem(key) === n;
  } catch {
    return false;
  }
}

function cleanComparableVersion(value) {
  const s = typeof value === 'string' ? value.trim() : '';
  return UNVERSIONED.has(s.toLowerCase()) ? '' : s;
}

/**
 * Returns 'current' | 'outdated' | 'unknown' comparing a TV's reported
 * app_version against the server's current deployed version.
 */
export function tvVersionStatus(reportedVersion, currentVersion) {
  const reported = cleanComparableVersion(reportedVersion);
  const current = cleanComparableVersion(currentVersion);
  if (!reported || !current) return 'unknown';
  return reported === current ? 'current' : 'outdated';
}

export function isTvVersionOutdated(reportedVersion, currentVersion) {
  return tvVersionStatus(reportedVersion, currentVersion) === 'outdated';
}

/**
 * Claim a per-TV force_reload_nonce in sessionStorage (single-shot guard).
 * Fails closed when storage is unavailable or read-only so a TV never loops.
 */
export function claimTvForceReload(storage, deviceId, nonce) {
  const id = String(deviceId || '').trim();
  const token = nonce !== undefined && nonce !== null ? String(nonce).trim() : '';
  if (!id || !token || !storage) return false;
  const key = `${TV_FORCE_RELOAD_STORAGE_PREFIX}${id}`;
  try {
    if (storage.getItem(key) === token) return false;
    storage.setItem(key, token);
    return storage.getItem(key) === token;
  } catch {
    return false;
  }
}

/**
 * Determine whether a polled force_reload_nonce should trigger a reload now.
 * Ignores nonces already claimed in sessionStorage and nonces older than
 * page load on the very first read.
 */
export function shouldTriggerForceReload({
  storage,
  deviceId,
  nonce,
  pageLoadedAtMs = 0,
  lastSeenNonce = undefined,
}) {
  const id = String(deviceId || '').trim();
  const token = nonce !== undefined && nonce !== null ? String(nonce).trim() : '';
  if (!id || !token) return { reload: false, recordOnly: false };

  const key = `${TV_FORCE_RELOAD_STORAGE_PREFIX}${id}`;
  try {
    if (storage && storage.getItem(key) === token) {
      return { reload: false, recordOnly: false };
    }
  } catch {
    return { reload: false, recordOnly: false };
  }

  // On initial mount before any prior poll: if the nonce is clearly older than
  // this page load (>10s before mount), this tab is already fresh after that reload.
  if (lastSeenNonce === undefined) {
    const numericNonce = Number(token);
    if (Number.isFinite(numericNonce) && pageLoadedAtMs > 0 && numericNonce < pageLoadedAtMs - 10_000) {
      return { reload: false, recordOnly: true };
    }
    return { reload: true, recordOnly: false };
  }

  if (token === String(lastSeenNonce)) {
    return { reload: false, recordOnly: false };
  }

  return { reload: true, recordOnly: false };
}

/** Build the public website embed URL for a venue. */
export function buildDisplayEmbedUrl(origin, venueId, { theme = 'dark' } = {}) {
  const base = String(origin || 'https://commander.smarter.poker').replace(/\/+$/, '');
  const vid = String(venueId ?? '').trim();
  const rawTheme = String(theme || 'dark').trim().toLowerCase();
  const cleanTheme = rawTheme === 'compact' ? 'compact' : (rawTheme === 'light' ? 'light' : 'dark');
  if (!vid) return `${base}/commander/displays/embed?theme=${cleanTheme}`;
  return `${base}/commander/displays/embed?venue=${encodeURIComponent(vid)}&theme=${cleanTheme}`;
}

/** Build a ready-to-paste responsive iframe embed code snippet. */
export function buildDisplayEmbedSnippet(origin, venueId, { theme = 'dark', height = 680 } = {}) {
  const url = buildDisplayEmbedUrl(origin, venueId, { theme });
  const h = Math.max(320, Math.min(1400, Math.round(Number(height) || 680)));
  const bg = String(theme || '').trim().toLowerCase() === 'light' ? '#F3F6FB' : '#040D18';
  return `<iframe src="${url}" title="Live Poker Room Board" width="100%" height="${h}" style="border:0;border-radius:16px;overflow:hidden;background:${bg};" loading="lazy"></iframe>`;
}

/** Build a public promo / live board link for sharing on venue websites & socials. */
export function buildPublicPromoUrl(origin, venueId) {
  return buildDisplayEmbedUrl(origin, venueId, { theme: 'dark' });
}

export function loadDisplayPrefs(scope = 'default') {
  if (typeof window === 'undefined') return { ...DEFAULT_DISPLAY_PREFS };
  try {
    const raw = window.localStorage.getItem(`${DISPLAY_PREFS_KEY}:${scope}`);
    if (!raw) return { ...DEFAULT_DISPLAY_PREFS };
    const parsed = JSON.parse(raw);
    const overscanPct = OVERSCAN_OPTIONS.includes(Number(parsed?.overscanPct))
      ? Number(parsed.overscanPct)
      : 0;
  const rawBilingual = String(parsed?.bilingualTvMode || '').trim().toLowerCase();
  const bilingualTvMode = TV_BILINGUAL_MODES.includes(rawBilingual) ? rawBilingual : 'off';
  return {
    highContrast: Boolean(parsed?.highContrast),
    overscanPct,
    burnInShift: Boolean(parsed?.burnInShift),
    ...(parsed?.bilingualTvMode !== undefined ? { bilingualTvMode } : {}),
  };
  } catch {
    return { ...DEFAULT_DISPLAY_PREFS };
  }
}

export function saveDisplayPrefs(prefs, scope = 'default') {
  const rawBilingual = String(prefs?.bilingualTvMode || '').trim().toLowerCase();
  const sanitized = {
    highContrast: Boolean(prefs?.highContrast),
    overscanPct: OVERSCAN_OPTIONS.includes(Number(prefs?.overscanPct)) ? Number(prefs.overscanPct) : 0,
    burnInShift: Boolean(prefs?.burnInShift),
    ...(prefs?.bilingualTvMode !== undefined
      ? { bilingualTvMode: TV_BILINGUAL_MODES.includes(rawBilingual) ? rawBilingual : 'off' }
      : {}),
  };
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(`${DISPLAY_PREFS_KEY}:${scope}`, JSON.stringify(sanitized));
    } catch {
      // ignore storage errors
    }
  }
  return sanitized;
}

const PIXEL_SHIFT_OFFSETS = Object.freeze([
  { x: 0, y: 0 },
  { x: 2, y: 0 },
  { x: 2, y: 2 },
  { x: 0, y: 2 },
  { x: -2, y: 2 },
  { x: -2, y: 0 },
  { x: -2, y: -2 },
  { x: 0, y: -2 },
]);

export function getBurnInShiftOffset(stepIndex, enabled) {
  if (!enabled) return { x: 0, y: 0 };
  const idx = Math.abs(Math.floor(Number(stepIndex) || 0)) % PIXEL_SHIFT_OFFSETS.length;
  return PIXEL_SHIFT_OFFSETS[idx];
}

export function buildDisplayContainerStyle(prefs, shiftStep = 0) {
  const p = prefs || DEFAULT_DISPLAY_PREFS;
  const offset = getBurnInShiftOffset(shiftStep, Boolean(p.burnInShift));
  const style = {};
  if (p.overscanPct > 0) {
    style.padding = `${p.overscanPct}vh ${p.overscanPct}vw`;
    style.boxSizing = 'border-box';
  }
  if (offset.x !== 0 || offset.y !== 0) {
    style.transform = `translate3d(${offset.x}px, ${offset.y}px, 0)`;
    style.transition = 'transform 1.2s ease';
  }
  if (p.highContrast) {
    style.filter = 'contrast(1.18) saturate(1.1)';
  }
  return style;
}

export default {
  DISPLAY_PREFS_KEY,
  TV_FORCE_RELOAD_STORAGE_PREFIX,
  TV_ORIENTATIONS,
  TV_BILINGUAL_MODES,
  CHIME_PROFILE_EVENTS,
  DEFAULT_CHIME_PROFILES,
  sanitizeTvChimeProfiles,
  SMARTERDESIGN_WAITLIST_PALETTE,
  DEFAULT_DISPLAY_PREFS,
  OVERSCAN_OPTIONS,
  hasSavedWaitlistColors,
  resolveWaitlistThemeColors,
  normalizeTvOrientation,
  resolveTvOrientation,
  sanitizeTvTelemetry,
  tvVersionStatus,
  isTvVersionOutdated,
  claimTvForceReload,
  shouldTriggerForceReload,
  buildDisplayEmbedUrl,
  buildDisplayEmbedSnippet,
  buildPublicPromoUrl,
  loadDisplayPrefs,
  saveDisplayPrefs,
  getBurnInShiftOffset,
  buildDisplayContainerStyle,
};
