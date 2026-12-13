/**
 * Multi-Venue TV Wall Templates
 *
 * Pure serialization and validation for exporting a poker room's entire TV wall
 * configuration (playlists, schedules, audio chime profiles, bilingual mode,
 * wall zones, stagger order, theme colors, and slides) as a portable JSON
 * blueprint and applying it cleanly to another venue without leaking any
 * device IDs, database UUIDs, credentials, telemetry, or venue-specific PII.
 */
import {
  DISPLAY_DEVICE_TYPES,
  cleanDeviceType,
  cleanDisplayMode,
  cleanRotationScreens,
} from './displayRegistration';
import {
  TV_ORIENTATIONS,
  TV_BILINGUAL_MODES,
  sanitizeTvChimeProfiles,
  resolveWaitlistThemeColors,
  hasSavedWaitlistColors,
  normalizeWallSlice,
  normalizeFallbackScreen,
} from './displayPrefs';
import { cleanTvSchedule } from './tvSchedule';
import { TV_ROTATIONS, normalizeOverscanPct } from './tvViewportFit';
import { sanitizeWallZoneName, normalizeStaggerIndex } from './tvWallZones';
import { sanitizeDisplaySlides } from './tvSlides';

export const WALL_TEMPLATE_SCHEMA_VERSION = 1;
export const MAX_TEMPLATE_SLOTS = 50;
export const MAX_TEMPLATE_JSON_BYTES = 64 * 1024;
export const MAX_SAVED_WALL_TEMPLATES = 10;

const SENSITIVE_KEYS = new Set([
  'device_id',
  'id',
  'venue_id',
  'table_id',
  'clock_tournament_id',
  'reported_tournament_id',
  'last_heartbeat',
  'reported_at',
  'telemetry',
  'last_proof',
  'proof_requested_at',
  'device_credential',
  'access_token',
  'refresh_token',
  'api_key',
  'secret',
  'password',
  'pin',
  'phone',
  'email',
]);

function cleanLabel(raw, maxLen = 80, fallback = '') {
  if (typeof raw !== 'string') return fallback;
  const s = raw.replace(/\s+/g, ' ').trim().slice(0, maxLen);
  return s || fallback;
}

function sanitizeDisplayPrefs(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = {};
  if (raw.highContrast !== undefined || raw.high_contrast !== undefined) {
    out.highContrast = Boolean(raw.highContrast ?? raw.high_contrast);
  }
  if (raw.burnInShift !== undefined || raw.burn_in_shift !== undefined) {
    out.burnInShift = Boolean(raw.burnInShift ?? raw.burn_in_shift);
  }
  const over = Number(raw.overscanPct ?? raw.overscan_pct);
  if (Number.isFinite(over) && over >= 0 && over <= 5) {
    out.overscanPct = normalizeOverscanPct(over);
  }
  return Object.keys(out).length > 0 ? out : null;
}

/**
 * Export a venue's TV fleet & room display settings as a portable, secret-free,
 * device-ID-free JSON blueprint ready for backup or multi-venue cloning.
 */
export function exportWallTemplate({
  name = 'Room TV Wall Blueprint',
  description = '',
  devices = [],
  bilingualMode = 'off',
  waitlistTheme = null,
  displaySlides = [],
  exportedAt = new Date().toISOString(),
} = {}) {
  const tvDevices = (Array.isArray(devices) ? devices : []).filter((d) => {
    if (!d || typeof d !== 'object') return false;
    const dtype = String(d.device_type || 'tv').toLowerCase();
    return ['tv', 'monitor', 'projector', 'kiosk'].includes(dtype);
  });

  const slots = tvDevices.slice(0, MAX_TEMPLATE_SLOTS).map((dev, idx) => {
    const cfg = dev.config && typeof dev.config === 'object' && !Array.isArray(dev.config)
      ? dev.config
      : {};
    const mode = cleanDisplayMode(dev.display_mode) || 'rotation';
    const screens = cleanRotationScreens(dev.rotation_screens) || ['waitlist', 'high_hand', 'promotions'];
    const interval = Math.min(300, Math.max(5, Number(dev.rotation_interval) || 30));
    const orientRaw = String(cfg.orientation || 'landscape').trim().toLowerCase();
    const orientation = TV_ORIENTATIONS.includes(orientRaw) ? orientRaw : 'landscape';
    const rotRaw = Number(cfg.rotation_deg);
    const rotationDeg = TV_ROTATIONS.includes(rotRaw) ? rotRaw : 0;
    const overscanPct = normalizeOverscanPct(cfg.overscan_pct);
    const wallZone = sanitizeWallZoneName(cfg.wall_zone);
    const staggerIndex = normalizeStaggerIndex(cfg.stagger_index);
    const wallSlice = normalizeWallSlice(cfg.wall_slice) || '';
    const fallbackScreen = normalizeFallbackScreen(cfg.fallback_screen) || '';
    const schedCheck = cfg.tv_schedule ? cleanTvSchedule(cfg.tv_schedule) : { schedule: null };
    const audioProfile = cfg.audio_profile && typeof cfg.audio_profile === 'object'
      ? sanitizeTvChimeProfiles(cfg.audio_profile)
      : null;
    const displayPrefs = sanitizeDisplayPrefs(cfg.display_prefs);

    return {
      slot_index: idx,
      slot_label: cleanLabel(dev.device_name, 64, `Wall TV ${idx + 1}`),
      device_type: cleanDeviceType(dev.device_type) || 'tv',
      display_mode: mode,
      rotation_screens: screens,
      rotation_interval: interval,
      orientation,
      rotation_deg: rotationDeg,
      overscan_pct: overscanPct,
      wall_zone: wallZone,
      stagger_index: staggerIndex,
      ...(wallSlice ? { wall_slice: wallSlice } : {}),
      ...(fallbackScreen ? { fallback_screen: fallbackScreen } : {}),
      audio_chimes: cfg.audio_chimes === true,
      voice_callouts: cfg.voice_callouts === true,
      primary_audio: cfg.primary_audio === true,
      ...(audioProfile ? { audio_profile: audioProfile } : {}),
      ...(displayPrefs ? { display_prefs: displayPrefs } : {}),
      ...(schedCheck.schedule ? { tv_schedule: schedCheck.schedule } : {}),
    };
  });

  const bilingualClean = TV_BILINGUAL_MODES.includes(String(bilingualMode || '').trim().toLowerCase())
    ? String(bilingualMode).trim().toLowerCase()
    : 'off';

  const cleanedTheme = hasSavedWaitlistColors(waitlistTheme)
    ? (() => {
        const resolved = resolveWaitlistThemeColors(waitlistTheme);
        const { isDefault: _ignored, ...colors } = resolved;
        return colors;
      })()
    : null;

  // Strip venue-specific impression counts when exporting slides into a template
  const rawSlides = Array.isArray(displaySlides) ? displaySlides : [];
  const slideSan = sanitizeDisplaySlides(
    rawSlides.map((s) => (s && typeof s === 'object' ? { ...s, impressions: 0 } : s))
  );
  const portableSlides = slideSan.ok ? slideSan.slides : [];

  return {
    schema_version: WALL_TEMPLATE_SCHEMA_VERSION,
    name: cleanLabel(name, 80, 'Room TV Wall Blueprint'),
    description: cleanLabel(description, 240, ''),
    exported_at: exportedAt,
    room_settings: {
      bilingual_tv_mode: bilingualClean,
      ...(cleanedTheme ? { waitlist_theme: cleanedTheme } : {}),
      display_slides: portableSlides,
    },
    slots,
  };
}

/**
 * Validate and sanitize an imported wall template JSON object.
 * Rejects malformed schemas, unknown display modes, or oversized payloads,
 * and strips any accidental device IDs or secret keys.
 */
export function validateWallTemplate(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, template: null, error: 'Wall Template Must Be A JSON Object' };
  }
  let rawLen = 0;
  try {
    rawLen = JSON.stringify(raw).length;
  } catch {
    return { ok: false, template: null, error: 'Wall Template Cannot Be Serialized' };
  }
  if (rawLen > MAX_TEMPLATE_JSON_BYTES) {
    return { ok: false, template: null, error: 'Wall Template Exceeds 64KB Size Limit' };
  }
  if (raw.schema_version !== undefined && Number(raw.schema_version) !== WALL_TEMPLATE_SCHEMA_VERSION) {
    return { ok: false, template: null, error: 'Unsupported Wall Template Schema Version' };
  }
  if (!Array.isArray(raw.slots)) {
    return { ok: false, template: null, error: 'Wall Template Slots List Is Required' };
  }
  if (raw.slots.length > MAX_TEMPLATE_SLOTS) {
    return { ok: false, template: null, error: `At Most ${MAX_TEMPLATE_SLOTS} TV Slots Allowed Per Template` };
  }

  const sanitizedSlots = [];
  for (let i = 0; i < raw.slots.length; i += 1) {
    const slot = raw.slots[i];
    if (!slot || typeof slot !== 'object' || Array.isArray(slot)) {
      return { ok: false, template: null, error: `Invalid TV Slot At Position ${i + 1}` };
    }
    const mode = cleanDisplayMode(slot.display_mode);
    if (!mode) {
      return { ok: false, template: null, error: `Unknown Display Mode In Slot ${i + 1}` };
    }
    const dtype = slot.device_type ? cleanDeviceType(slot.device_type) : 'tv';
    if (!dtype || !DISPLAY_DEVICE_TYPES.includes(dtype)) {
      return { ok: false, template: null, error: `Unknown Device Type In Slot ${i + 1}` };
    }
    const screens = Array.isArray(slot.rotation_screens) && slot.rotation_screens.length === 0
      ? []
      : (cleanRotationScreens(slot.rotation_screens) || ['waitlist', 'high_hand', 'promotions']);
    const interval = Math.min(300, Math.max(5, Number(slot.rotation_interval) || 30));
    const orientRaw = String(slot.orientation || 'landscape').trim().toLowerCase();
    const orientation = TV_ORIENTATIONS.includes(orientRaw) ? orientRaw : 'landscape';
    const rotRaw = Number(slot.rotation_deg);
    const rotationDeg = TV_ROTATIONS.includes(rotRaw) ? rotRaw : 0;
    const overscanPct = normalizeOverscanPct(slot.overscan_pct);
    const wallZone = sanitizeWallZoneName(slot.wall_zone);
    const staggerIndex = normalizeStaggerIndex(slot.stagger_index);
    const wallSlice = normalizeWallSlice(slot.wall_slice) || '';
    const fallbackScreen = normalizeFallbackScreen(slot.fallback_screen) || '';

    let cleanSched = null;
    if (slot.tv_schedule !== undefined && slot.tv_schedule !== null) {
      const checked = cleanTvSchedule(slot.tv_schedule);
      if (checked.error) {
        return { ok: false, template: null, error: `Slot ${i + 1} Schedule Error: ${checked.error}` };
      }
      cleanSched = checked.schedule;
    }

    const audioProfile = slot.audio_profile && typeof slot.audio_profile === 'object'
      ? sanitizeTvChimeProfiles(slot.audio_profile)
      : null;
    const displayPrefs = sanitizeDisplayPrefs(slot.display_prefs);

    sanitizedSlots.push({
      slot_index: i,
      slot_label: cleanLabel(slot.slot_label, 64, `Wall TV ${i + 1}`),
      device_type: dtype,
      display_mode: mode,
      rotation_screens: screens,
      rotation_interval: interval,
      orientation,
      rotation_deg: rotationDeg,
      overscan_pct: overscanPct,
      wall_zone: wallZone,
      stagger_index: staggerIndex,
      ...(wallSlice ? { wall_slice: wallSlice } : {}),
      ...(fallbackScreen ? { fallback_screen: fallbackScreen } : {}),
      audio_chimes: slot.audio_chimes === true,
      voice_callouts: slot.voice_callouts === true,
      primary_audio: slot.primary_audio === true,
      ...(audioProfile ? { audio_profile: audioProfile } : {}),
      ...(displayPrefs ? { display_prefs: displayPrefs } : {}),
      ...(cleanSched ? { tv_schedule: cleanSched } : {}),
    });
  }

  const rs = raw.room_settings && typeof raw.room_settings === 'object' ? raw.room_settings : {};
  const bilingualRaw = String(rs.bilingual_tv_mode || 'off').trim().toLowerCase();
  const bilingualTvMode = TV_BILINGUAL_MODES.includes(bilingualRaw) ? bilingualRaw : 'off';

  let waitlistTheme = null;
  if (rs.waitlist_theme && typeof rs.waitlist_theme === 'object' && hasSavedWaitlistColors(rs.waitlist_theme)) {
    const resolved = resolveWaitlistThemeColors(rs.waitlist_theme);
    const { isDefault: _ignored, ...colors } = resolved;
    waitlistTheme = colors;
  }

  let displaySlides = [];
  if (Array.isArray(rs.display_slides)) {
    const sanSlides = sanitizeDisplaySlides(rs.display_slides);
    if (!sanSlides.ok) {
      return { ok: false, template: null, error: sanSlides.error };
    }
    displaySlides = sanSlides.slides.map((s) => ({ ...s, impressions: 0 }));
  }

  const template = {
    schema_version: WALL_TEMPLATE_SCHEMA_VERSION,
    name: cleanLabel(raw.name, 80, 'Room TV Wall Blueprint'),
    description: cleanLabel(raw.description, 240, ''),
    exported_at: typeof raw.exported_at === 'string' && raw.exported_at.trim()
      ? raw.exported_at.trim().slice(0, 40)
      : new Date().toISOString(),
    room_settings: {
      bilingual_tv_mode: bilingualTvMode,
      ...(waitlistTheme ? { waitlist_theme: waitlistTheme } : {}),
      display_slides: displaySlides,
    },
    slots: sanitizedSlots,
  };

  return { ok: true, template, error: '' };
}

/** True when a serialized template contains zero sensitive device/secret keys. */
export function hasNoSensitiveTemplateKeys(obj) {
  const walk = (node) => {
    if (!node || typeof node !== 'object') return true;
    if (Array.isArray(node)) return node.every(walk);
    for (const [k, v] of Object.entries(node)) {
      if (SENSITIVE_KEYS.has(k)) return false;
      if (!walk(v)) return false;
    }
    return true;
  };
  return walk(obj);
}

const tvWallTemplates = {
  WALL_TEMPLATE_SCHEMA_VERSION,
  MAX_TEMPLATE_SLOTS,
  MAX_TEMPLATE_JSON_BYTES,
  MAX_SAVED_WALL_TEMPLATES,
  exportWallTemplate,
  validateWallTemplate,
  hasNoSensitiveTemplateKeys,
};
export default tvWallTemplates;
