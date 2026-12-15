/**
 * Tablet Live Telemetry Collector (Wave 4)
 *
 * Safely collects lightweight kiosk health telemetry for table tablets:
 *   { battery_pct, battery_charging, wake_lock, camera_permission, sync_mode, app_version }
 *
 * Guaranteed zero throws across iOS Safari, Android Chrome, Silk, Electron, and SSR.
 */

import { getCompactCameraTelemetry } from './cameraErrors';

const VALID_SYNC_MODES = new Set(['live', 'polling', 'offline']);
const VALID_CAMERA_PERMS = new Set(['granted', 'denied', 'prompt', 'unavailable', 'unknown']);

export function resolveDefaultAppVersion() {
  const raw = (
    process.env.NEXT_PUBLIC_APP_VERSION
    || process.env.NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA
    || ''
  ).trim();
  if (!raw) return null;
  return raw.length > 16 ? raw.slice(0, 12) : raw;
}

export function normalizeSyncMode(syncMode) {
  const v = String(syncMode || '').trim().toLowerCase();
  return VALID_SYNC_MODES.has(v) ? v : 'polling';
}

/**
 * Safely collect tablet device telemetry. Never throws on unsupported APIs.
 *
 * @param {object} [opts]
 * @param {boolean|null} [opts.wakeLockActive]
 * @param {'live'|'polling'|'offline'} [opts.syncMode]
 * @param {string|null} [opts.appVersion]
 * @param {object|null} [opts.navigatorObj]
 * @returns {Promise<{ battery_pct: number|null, battery_charging: boolean|null, wake_lock: boolean|null, camera_permission: string, sync_mode: string, app_version: string|null }>}
 */
export async function collectTabletTelemetry({
  wakeLockActive = null,
  syncMode = 'polling',
  appVersion = null,
  navigatorObj = null,
} = {}) {
  const nav = navigatorObj || (typeof navigator !== 'undefined' ? navigator : null);

  let battery_pct = null;
  let battery_charging = null;
  if (nav && typeof nav.getBattery === 'function') {
    try {
      const battery = await nav.getBattery();
      if (battery && typeof battery === 'object') {
        const rawLevel = Number(battery.level);
        if (Number.isFinite(rawLevel)) {
          battery_pct = Math.max(0, Math.min(100, Math.round(rawLevel * 100)));
        }
        if (typeof battery.charging === 'boolean') {
          battery_charging = battery.charging;
        }
      }
    } catch {
      /* Battery Status API unsupported or blocked */
    }
  }

  let camera_permission = 'unknown';
  const hasExplicitMediaDevices = nav && Object.prototype.hasOwnProperty.call(nav, 'mediaDevices');
  const isRealBrowserNav = typeof navigator !== 'undefined' && nav === navigator;
  if (nav?.permissions && typeof nav.permissions.query === 'function') {
    try {
      const perm = await nav.permissions.query({ name: 'camera' });
      const st = String(perm?.state || '').trim().toLowerCase();
      if (VALID_CAMERA_PERMS.has(st)) {
        camera_permission = st;
      }
    } catch {
      /* Safari / older WebViews throw on permissions.query({ name: 'camera' }) */
    }
  }
  if (
    camera_permission === 'unknown' &&
    (isRealBrowserNav || hasExplicitMediaDevices) &&
    (!nav?.mediaDevices || typeof nav.mediaDevices.getUserMedia !== 'function')
  ) {
    camera_permission = 'unavailable';
  }

  const wake_lock = typeof wakeLockActive === 'boolean' ? wakeLockActive : null;
  const sync_mode = normalizeSyncMode(
    nav && nav.onLine === false ? 'offline' : syncMode
  );
  const rawVer = appVersion !== null && appVersion !== undefined
    ? String(appVersion).trim()
    : (resolveDefaultAppVersion() || '');
  const app_version = rawVer ? (rawVer.length > 32 ? rawVer.slice(0, 32) : rawVer) : null;

  const camMetrics = getCompactCameraTelemetry();
  const hasCamMetrics = camMetrics.native_decodes > 0 || camMetrics.wasm_decodes > 0 || camMetrics.error_count > 0;

  return {
    battery_pct,
    battery_charging,
    wake_lock,
    camera_permission,
    ...(hasCamMetrics ? { camera_metrics: camMetrics } : {}),
    sync_mode,
    app_version,
  };
}

/**
 * Append telemetry query parameters to a tablet-data URL (backwards-compatible
 * with existing battery_pct / is_charging parameters).
 */
export function appendTelemetryQueryParams(url, telemetry = null) {
  if (!url || typeof url !== 'string' || !telemetry || typeof telemetry !== 'object') return url;
  const params = [];
  if (typeof telemetry.battery_pct === 'number' && Number.isFinite(telemetry.battery_pct)) {
    const clamped = Math.max(0, Math.min(100, Math.round(telemetry.battery_pct)));
    params.push(`battery_pct=${clamped}`);
  }
  if (typeof telemetry.battery_charging === 'boolean') {
    params.push(`is_charging=${telemetry.battery_charging ? '1' : '0'}`);
  }
  if (typeof telemetry.wake_lock === 'boolean') {
    params.push(`wake_lock=${telemetry.wake_lock ? '1' : '0'}`);
  }
  if (telemetry.camera_permission && telemetry.camera_permission !== 'unknown') {
    params.push(`camera_permission=${encodeURIComponent(String(telemetry.camera_permission))}`);
  }
  if (telemetry.sync_mode) {
    params.push(`sync_mode=${encodeURIComponent(normalizeSyncMode(telemetry.sync_mode))}`);
  }
  if (telemetry.app_version) {
    params.push(`app_version=${encodeURIComponent(String(telemetry.app_version))}`);
  }
  const cm = telemetry.camera_metrics;
  if (cm && typeof cm === 'object') {
    const nd = Math.max(0, Math.min(100000, Math.round(Number(cm.native_decodes) || 0)));
    const wd = Math.max(0, Math.min(100000, Math.round(Number(cm.wasm_decodes) || 0)));
    const avg = Math.max(0, Math.min(60000, Math.round(Number(cm.avg_decode_ms) || 0)));
    const last = Math.max(0, Math.min(60000, Math.round(Number(cm.last_decode_ms) || 0)));
    const err = Math.max(0, Math.min(10000, Math.round(Number(cm.error_count) || 0)));
    if (nd > 0 || wd > 0 || err > 0) {
      params.push(`camera_metrics=${nd},${wd},${avg},${last},${err}`);
    }
  }
  if (params.length === 0) return url;
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}${params.join('&')}`;
}

/**
 * Build request headers carrying tablet telemetry safely.
 */
export function buildTelemetryHeaders(telemetry = null) {
  if (!telemetry || typeof telemetry !== 'object') return {};
  const headers = {};
  if (typeof telemetry.battery_pct === 'number' && Number.isFinite(telemetry.battery_pct)) {
    headers['x-tablet-battery-pct'] = String(Math.max(0, Math.min(100, Math.round(telemetry.battery_pct))));
  }
  if (typeof telemetry.battery_charging === 'boolean') {
    headers['x-tablet-charging'] = telemetry.battery_charging ? '1' : '0';
  }
  if (typeof telemetry.wake_lock === 'boolean') {
    headers['x-tablet-wake-lock'] = telemetry.wake_lock ? '1' : '0';
  }
  if (telemetry.camera_permission && telemetry.camera_permission !== 'unknown') {
    headers['x-tablet-camera-permission'] = String(telemetry.camera_permission);
  }
  if (telemetry.sync_mode) {
    headers['x-tablet-sync-mode'] = normalizeSyncMode(telemetry.sync_mode);
  }
  if (telemetry.app_version) {
    headers['x-tablet-app-version'] = String(telemetry.app_version);
  }
  const cm = telemetry.camera_metrics;
  if (cm && typeof cm === 'object') {
    const nd = Math.max(0, Math.min(100000, Math.round(Number(cm.native_decodes) || 0)));
    const wd = Math.max(0, Math.min(100000, Math.round(Number(cm.wasm_decodes) || 0)));
    const avg = Math.max(0, Math.min(60000, Math.round(Number(cm.avg_decode_ms) || 0)));
    const last = Math.max(0, Math.min(60000, Math.round(Number(cm.last_decode_ms) || 0)));
    const err = Math.max(0, Math.min(10000, Math.round(Number(cm.error_count) || 0)));
    if (nd > 0 || wd > 0 || err > 0) {
      headers['x-tablet-camera-metrics'] = `${nd},${wd},${avg},${last},${err}`;
    }
  }
  return headers;
}
