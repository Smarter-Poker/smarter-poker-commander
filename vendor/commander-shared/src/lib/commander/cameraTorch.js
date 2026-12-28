/**
 * Shared low-light hardware camera torch / flashlight helpers for dim poker rooms.
 * Pure Web MediaStreamTrack capability inspection (`track.getCapabilities().torch`).
 */

const TORCH_PREF_KEY = 'commander_camera_calibration_v1';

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

export async function setCameraTorch(streamOrTrack, enabled) {
  const track = resolveVideoTrack(streamOrTrack);
  if (!track || typeof track.applyConstraints !== 'function' || !isCameraTorchSupported(track)) {
    return { ok: false, torch: false };
  }
  const target = Boolean(enabled);
  try {
    await track.applyConstraints({ advanced: [{ torch: target }] });
    if (typeof window !== 'undefined' && window.localStorage) {
      try {
        const devId = track.getSettings?.()?.deviceId || 'default';
        const raw = window.localStorage.getItem(TORCH_PREF_KEY);
        const map = raw ? JSON.parse(raw) : {};
        if (map && typeof map === 'object' && !Array.isArray(map)) {
          map[devId] = { ...(map[devId] || {}), torchDefault: target, calibratedAt: new Date().toISOString() };
          window.localStorage.setItem(TORCH_PREF_KEY, JSON.stringify(map));
        }
      } catch { /* ignore storage quota */ }
    }
    return { ok: true, torch: target };
  } catch {
    return { ok: false, torch: false };
  }
}
