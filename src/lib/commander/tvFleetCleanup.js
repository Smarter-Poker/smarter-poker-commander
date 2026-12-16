/**
 * Shared TV Fleet Cleanup, Hygiene, Sanitization & Readiness Helpers
 *
 * Pure helpers (safe for both client and server) plus one server-side
 * best-effort helper to prune deleted device IDs from `tv_last_fleet_snapshot`
 * in `commander_venue_settings.desk_customization`.
 */
import { setDeskKey } from './deskCustomizationWrite';
import {
  classifyTvHealth,
  isFireTvApkOutdated,
  isTvVersionOutdated,
} from './displayPrefs';

export const CLONEABLE_KEYS = [
  'orientation',
  'rotation_deg',
  'overscan_pct',
  'text_scale',
  'zone',
  'zone_voice',
  'wall_zone',
  'dim_mode',
  'wall_slice',
  'fallback_screen',
  'theme_override',
  'tv_schedule',
  'standard',
  'audio_chimes',
  'voice_callouts',
  'audio_profile',
  'sync_playlist',
  'playlist_offset',
  'stream_overlay',
  'custom_slides',
  'clock_view',
  'ambient_mode',
  'floor_table_id',
  'location_note',
  'sort_order',
];
export const CLONEABLE_TV_CONFIG_KEYS = CLONEABLE_KEYS;

export function sanitizeLocationNote(raw) {
  if (raw === null || raw === undefined) return '';
  const cleaned = String(raw)
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  return cleaned;
}

export function normalizeSortOrder(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const num = Number(raw);
  if (!Number.isFinite(num)) return null;
  return Math.max(-9999, Math.min(9999, Math.round(num)));
}

export function pickRestorableTvConfig(rawCfg, maxBytes = 6000) {
  if (!rawCfg || typeof rawCfg !== 'object' || Array.isArray(rawCfg)) return {};
  const out = {};
  for (const key of CLONEABLE_TV_CONFIG_KEYS) {
    if (rawCfg[key] === undefined) continue;
    if (key === 'location_note') {
      const note = sanitizeLocationNote(rawCfg[key]);
      if (note) out.location_note = note;
    } else if (key === 'sort_order') {
      const ord = normalizeSortOrder(rawCfg[key]);
      if (ord !== null) out.sort_order = ord;
    } else {
      out[key] = rawCfg[key];
    }
  }
  if (JSON.stringify(out).length > maxBytes) {
    delete out.custom_slides;
  }
  if (JSON.stringify(out).length > maxBytes) {
    return {};
  }
  return out;
}

/**
 * Prune permanently removed device IDs from `tc_config.tv_last_fleet_snapshot`
 * so a subsequent "Undo Last Fleet Action" never attempts to restore deleted TVs.
 * Non-fatal: logs warning on error without blocking the primary delete.
 */
export async function pruneRemovedDevicesFromFleetSnapshot(supabase, venueId, removedIds, { updatedBy = null } = {}) {
  const idSet = new Set(
    (Array.isArray(removedIds) ? removedIds : [removedIds])
      .map((id) => (typeof id === 'string' ? id.trim() : ''))
      .filter(Boolean)
  );
  if (!supabase || !venueId || idSet.size === 0) return { pruned: 0 };

  try {
    const { data: settingsRow, error: readErr } = await supabase
      .from('commander_venue_settings')
      .select('desk_customization')
      .eq('venue_id', venueId)
      .maybeSingle();

    if (readErr || !settingsRow) return { pruned: 0 };
    const snap = settingsRow?.desk_customization?.tc_config?.tv_last_fleet_snapshot;
    if (!snap || typeof snap !== 'object' || !Array.isArray(snap.devices) || snap.devices.length === 0) {
      return { pruned: 0 };
    }

    const remaining = snap.devices.filter((entry) => !idSet.has(String(entry?.device_id || '')));
    const pruned = snap.devices.length - remaining.length;
    if (pruned <= 0) return { pruned: 0 };

    const nextSnapshot = remaining.length > 0 ? { ...snap, devices: remaining } : null;
    const { error: writeErr } = await setDeskKey(supabase, {
      venueId,
      path: ['tc_config', 'tv_last_fleet_snapshot'],
      value: nextSnapshot,
      updatedBy,
    });
    if (writeErr) {
      console.warn('[tvFleetCleanup] prune snapshot warning:', writeErr.message || writeErr);
      return { pruned: 0, error: writeErr };
    }
    return { pruned };
  } catch (err) {
    console.warn('[tvFleetCleanup] prune snapshot exception:', err?.message || err);
    return { pruned: 0 };
  }
}

const OPEN_ROOM_OFFLINE_ALERT_MS = 3 * 60 * 1000;

/**
 * Pure pre-shift readiness & open-room alert rollup for `#display-devices`.
 */
export function computeTvReadinessSummary(devices = [], { serverVersion = '', roomOpen = true, nowMs = Date.now() } = {}) {
  const tvs = (Array.isArray(devices) ? devices : []).filter(
    (d) => d && ['tv', 'monitor', 'projector'].includes(String(d.device_type || '').toLowerCase())
  );
  const offlineTvs = [];
  const commissionedOfflineWhileOpen = [];
  const hdmiDisconnectedTvs = [];
  const uncommissionedTvs = [];
  const audioLockedTvs = [];
  const webOutdatedTvs = [];
  const apkOutdatedTvs = [];
  const degradedTvs = [];

  for (const dev of tvs) {
    const cfg = dev.config && typeof dev.config === 'object' ? dev.config : {};
    const tele = cfg.telemetry && typeof cfg.telemetry === 'object' ? cfg.telemetry : {};
    const isCommissioned = Boolean(cfg.commissioned_at);
    const health = classifyTvHealth(dev);

    if (!dev.is_online) {
      offlineTvs.push(dev);
      if (roomOpen && isCommissioned) {
        const hbMs = dev.last_heartbeat ? Date.parse(dev.last_heartbeat) : NaN;
        if (!Number.isFinite(hbMs) || nowMs - hbMs >= OPEN_ROOM_OFFLINE_ALERT_MS) {
          commissionedOfflineWhileOpen.push(dev);
        }
      }
    }
    if (tele.hdmi_connected === false) {
      hdmiDisconnectedTvs.push(dev);
    }
    if (!isCommissioned) {
      uncommissionedTvs.push(dev);
    }
    const isSecondaryMuted = cfg.primary_audio_only === true && cfg.primary_audio !== true;
    if (!isSecondaryMuted && tele.audio_unlocked === false && (cfg.voice_callouts === true || cfg.audio_chimes === true || tele.voice_pa_enabled === true)) {
      audioLockedTvs.push(dev);
    }
    const reportedSha = tele.build_sha || tele.app_version || '';
    if (isTvVersionOutdated(reportedSha, serverVersion)) {
      webOutdatedTvs.push(dev);
    }
    if (isFireTvApkOutdated(tele.native_app_version)) {
      apkOutdatedTvs.push(dev);
    }
    if (health.status === 'degraded') {
      degradedTvs.push(dev);
    }
  }

  const urgentOpenRoomAlert = roomOpen && (commissionedOfflineWhileOpen.length > 0 || hdmiDisconnectedTvs.length > 0);
  const totalIssues =
    offlineTvs.length +
    hdmiDisconnectedTvs.length +
    uncommissionedTvs.length +
    audioLockedTvs.length +
    webOutdatedTvs.length +
    apkOutdatedTvs.length;

  return {
    totalTvs: tvs.length,
    onlineTvs: tvs.length - offlineTvs.length,
    offlineTvs,
    commissionedOfflineWhileOpen,
    hdmiDisconnectedTvs,
    uncommissionedTvs,
    audioLockedTvs,
    webOutdatedTvs,
    apkOutdatedTvs,
    degradedTvs,
    urgentOpenRoomAlert,
    totalIssues,
    allReady: tvs.length > 0 && totalIssues === 0,
  };
}
