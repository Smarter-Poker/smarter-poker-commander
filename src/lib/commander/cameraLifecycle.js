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
  if (track && typeof onTrackEnded === 'function') {
    track.onended = () => {
      try { onTrackEnded(stream); } catch { /* ignore */ }
    };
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
