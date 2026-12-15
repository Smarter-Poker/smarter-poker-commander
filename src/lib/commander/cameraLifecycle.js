/**
 * Shared Camera Lifecycle & iPadOS / Safari PWA Auto-Recovery Helper.
 *
 * Solves the #1 real-world iPad camera snag: locking or backgrounding a table
 * tablet silently transitions MediaStreamTrack.readyState to 'ended' without
 * throwing an error until staff try to scan.
 */

import {
  getPreferredTabletCameraFacing,
  setPreferredTabletCameraFacing,
} from './scanFeedback';

export const CAMERA_CALIBRATION_STORAGE_KEY = 'commander_camera_calibration_v1';

function readCalibrationMap() {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(CAMERA_CALIBRATION_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writeCalibrationMap(map) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(CAMERA_CALIBRATION_STORAGE_KEY, JSON.stringify(map || {}));
  } catch { /* ignore storage quota */ }
}

/**
 * Read saved per-device camera calibration (`deviceId` or `'default'`).
 */
export function getCameraCalibration(deviceId = 'default') {
  const key = String(deviceId || 'default').trim() || 'default';
  const map = readCalibrationMap();
  const entry = map[key] || map.default || null;
  if (!entry || typeof entry !== 'object') return null;
  return {
    deviceId: key,
    facingMode: entry.facingMode === 'user' || entry.facingMode === 'environment' ? entry.facingMode : 'environment',
    torchDefault: Boolean(entry.torchDefault),
    zoom: Number.isFinite(Number(entry.zoom)) ? Math.min(5, Math.max(1, Number(entry.zoom))) : 1,
    mirrored: Boolean(entry.mirrored),
    calibratedAt: entry.calibratedAt || null,
  };
}

/**
 * Persist per-device camera lens, torch, zoom, and mirror calibration in localStorage.
 */
export function saveCameraCalibration(deviceId = 'default', patch = {}) {
  const key = String(deviceId || 'default').trim() || 'default';
  const map = readCalibrationMap();
  const prev = map[key] || {};
  const next = {
    facingMode: patch.facingMode === 'user' || patch.facingMode === 'environment'
      ? patch.facingMode
      : (prev.facingMode || getPreferredTabletCameraFacing('environment')),
    torchDefault: patch.torchDefault !== undefined ? Boolean(patch.torchDefault) : Boolean(prev.torchDefault),
    zoom: patch.zoom !== undefined && Number.isFinite(Number(patch.zoom))
      ? Math.min(5, Math.max(1, Number(patch.zoom)))
      : (Number.isFinite(Number(prev.zoom)) ? Number(prev.zoom) : 1),
    mirrored: patch.mirrored !== undefined ? Boolean(patch.mirrored) : Boolean(prev.mirrored),
    calibratedAt: new Date().toISOString(),
  };
  map[key] = next;
  if (key !== 'default') {
    map.default = { ...next, deviceId: key };
  }
  writeCalibrationMap(map);
  return { deviceId: key, ...next };
}

export function clearCameraCalibration(deviceId = '') {
  if (typeof window === 'undefined') return;
  if (!deviceId) {
    try { window.localStorage.removeItem(CAMERA_CALIBRATION_STORAGE_KEY); } catch { /* ignore */ }
    return;
  }
  const map = readCalibrationMap();
  delete map[String(deviceId).trim()];
  writeCalibrationMap(map);
}

/**
 * Apply persisted zoom and torch defaults to a live camera track when supported.
 */
export async function applySavedCameraCalibration(streamOrTrack, deviceId = '') {
  const track = resolveVideoTrack(streamOrTrack);
  if (!track) return { applied: false };
  const resolvedId = deviceId || track.getSettings?.()?.deviceId || 'default';
  const cal = getCameraCalibration(resolvedId);
  if (!cal) return { applied: false };
  const result = { applied: true, deviceId: resolvedId, zoom: null, torch: null };
  try {
    const caps = typeof track.getCapabilities === 'function' ? track.getCapabilities() : null;
    if (caps?.zoom && cal.zoom > 1 && typeof track.applyConstraints === 'function') {
      const clampedZoom = Math.min(
        Number(caps.zoom.max ?? cal.zoom),
        Math.max(Number(caps.zoom.min ?? 1), cal.zoom),
      );
      await track.applyConstraints({ advanced: [{ zoom: clampedZoom }] });
      result.zoom = clampedZoom;
    }
    if (caps?.torch && cal.torchDefault && typeof track.applyConstraints === 'function') {
      await track.applyConstraints({ advanced: [{ torch: true }] });
      result.torch = true;
    }
  } catch { /* non-fatal on OS that rejects advanced constraints */ }
  return result;
}

export function getSavedCameraFacing(fallback = 'environment') {
  return getPreferredTabletCameraFacing(fallback);
}

export function saveCameraFacing(facing) {
  return setPreferredTabletCameraFacing(facing);
}

/**
 * Acquire a camera MediaStream with ideal facingMode + safe fallback,
 * wiring `track.onended` so suspended iPad Safari streams surface immediately.
 */
export async function acquireCameraStream({
  facingMode,
  width = 1280,
  height = 720,
  onTrackEnded,
} = {}) {
  const targetFacing = facingMode || getPreferredTabletCameraFacing('environment');
  saveCameraFacing(targetFacing);
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    throw new Error('Camera Not Available On This Device');
  }
  let stream = null;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: targetFacing },
        width: { ideal: width },
        height: { ideal: height },
      },
      audio: false,
    });
  } catch {
    stream = await navigator.mediaDevices.getUserMedia({
      video: true,
      audio: false,
    });
  }
  const track = stream?.getVideoTracks?.()?.[0];
  if (track) {
    const devId = track.getSettings?.()?.deviceId || 'default';
    applySavedCameraCalibration(track, devId).catch(() => {});
    if (typeof onTrackEnded === 'function') {
      track.onended = () => {
        try { onTrackEnded(stream); } catch { /* ignore */ }
      };
    }
  }
  return stream;
}

/**
 * Stop every track cleanly, detach `onended`, and clear `<video>.srcObject`
 * so camera indicator LEDs and GPU surfaces release immediately.
 */
export function releaseCameraStream(stream, videoEl) {
  if (stream) {
    try {
      stream.getTracks().forEach((t) => {
        try {
          t.onended = null;
          t.stop();
        } catch { /* ignore */ }
      });
    } catch { /* ignore */ }
  }
  if (videoEl) {
    try { videoEl.srcObject = null; } catch { /* ignore */ }
  }
}

/**
 * Check if a MediaStream still has at least one live video track.
 */
export function isCameraStreamLive(stream) {
  if (!stream) return false;
  try {
    const tracks = stream.getVideoTracks ? stream.getVideoTracks() : [];
    return tracks.some((t) => t.readyState === 'live');
  } catch {
    return false;
  }
}

/**
 * Bind a `document.visibilitychange` listener that automatically invokes
 * `onNeedsResume()` whenever the tab returns to foreground with an ended track.
 */
export function bindCameraVisibilityRecovery({ getStream, isActive, onNeedsResume }) {
  if (typeof document === 'undefined' || typeof onNeedsResume !== 'function') {
    return () => {};
  }
  const handleVisibility = () => {
    if (document.visibilityState !== 'visible') return;
    if (typeof isActive === 'function' && !isActive()) return;
    const stream = typeof getStream === 'function' ? getStream() : null;
    if (!isCameraStreamLive(stream)) {
      onNeedsResume();
    }
  };
  document.addEventListener('visibilitychange', handleVisibility);
  return () => document.removeEventListener('visibilitychange', handleVisibility);
}

function resolveVideoTrack(streamOrTrack) {
  if (!streamOrTrack || typeof streamOrTrack !== 'object') return null;
  if (typeof streamOrTrack.getVideoTracks === 'function') {
    const tracks = streamOrTrack.getVideoTracks();
    return Array.isArray(tracks) && tracks.length > 0 ? tracks[0] : null;
  }
  if (typeof streamOrTrack.applyConstraints === 'function' || typeof streamOrTrack.getCapabilities === 'function') {
    return streamOrTrack;
  }
  return null;
}

/**
 * True when the active camera MediaStream or MediaStreamTrack exposes hardware
 * torch / flashlight illumination (`track.getCapabilities().torch === true`).
 */
export function isCameraTorchSupported(streamOrTrack) {
  const track = resolveVideoTrack(streamOrTrack);
  if (!track || typeof track.getCapabilities !== 'function') return false;
  try {
    const caps = track.getCapabilities();
    return Boolean(caps && caps.torch);
  } catch {
    return false;
  }
}

/**
 * Toggle hardware camera torch / flashlight illumination for dim poker rooms.
 * Fails gracefully when unsupported or rejected by the device OS.
 */
export async function setCameraTorch(streamOrTrack, enabled) {
  const track = resolveVideoTrack(streamOrTrack);
  if (!track || typeof track.applyConstraints !== 'function' || !isCameraTorchSupported(track)) {
    return { ok: false, torch: false };
  }
  const target = Boolean(enabled);
  try {
    await track.applyConstraints({ advanced: [{ torch: target }] });
    const devId = track.getSettings?.()?.deviceId || 'default';
    saveCameraCalibration(devId, { torchDefault: target });
    return { ok: true, torch: target };
  } catch {
    return { ok: false, torch: false };
  }
}

/**
 * Inspect camera capabilities and apply continuous autofocus (when supported) plus
 * a clamped zoom level (e.g. 1x or 1.5x for dim-room / glare-resistant badge scans).
 */
export async function applyCameraZoomAndFocus(streamOrTrack, zoomLevel = 1) {
  const track = resolveVideoTrack(streamOrTrack);
  if (!track || typeof track.getCapabilities !== 'function') {
    return { zoomSupported: false, minZoom: 1, maxZoom: 1, appliedZoom: 1, continuousFocus: false };
  }
  let caps = null;
  try {
    caps = track.getCapabilities();
  } catch {
    return { zoomSupported: false, minZoom: 1, maxZoom: 1, appliedZoom: 1, continuousFocus: false };
  }
  const minZoom = Number.isFinite(Number(caps?.zoom?.min)) ? Number(caps.zoom.min) : 1;
  const maxZoom = Number.isFinite(Number(caps?.zoom?.max)) ? Number(caps.zoom.max) : 1;
  const zoomSupported = Boolean(caps?.zoom && maxZoom > minZoom);
  const continuousFocus = Array.isArray(caps?.focusMode) && caps.focusMode.includes('continuous');
  const requestedZoom = Number.isFinite(Number(zoomLevel)) ? Number(zoomLevel) : 1;
  const clampedZoom = zoomSupported ? Math.min(maxZoom, Math.max(minZoom, requestedZoom)) : 1;

  if (typeof track.applyConstraints === 'function') {
    const advanced = [];
    if (continuousFocus) advanced.push({ focusMode: 'continuous' });
    if (zoomSupported) advanced.push({ zoom: clampedZoom });
    if (advanced.length > 0) {
      try {
        await track.applyConstraints({ advanced });
      } catch {
        // Non-fatal on OS/drivers rejecting advanced camera constraints
      }
    }
  }
  return {
    zoomSupported,
    minZoom,
    maxZoom,
    appliedZoom: clampedZoom,
    continuousFocus,
  };
}
