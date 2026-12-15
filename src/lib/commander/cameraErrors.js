/**
 * Shared Tablet Camera Acquisition & Error Classification Helpers
 *
 * Centralizes MediaDevices acquisition (3-tier constraint fallback that never
 * double-prompts after a permission denial) and accurate DOMException error
 * classification across all Commander table-tablet QR scanner surfaces.
 */

const PERMISSION_OR_SECURITY_ERRORS = new Set([
  'NotAllowedError',
  'PermissionDeniedError',
  'SecurityError',
]);

/**
 * Translate a getUserMedia / camera startup error into an accurate, actionable
 * message for table-tablet operators instead of flattening every failure to
 * "Camera Access Denied".
 */
export function formatCameraError(err, { manualHint = 'Enter Code Manually Below.' } = {}) {
  const name = String(err?.name || '').trim();
  const message = String(err?.message || '').toLowerCase();

  if (typeof window !== 'undefined' && window.isSecureContext === false) {
    return `Camera Requires HTTPS On This Device. ${manualHint}`;
  }
  if (name === 'CameraUnavailableError') {
    return `Camera Is Unavailable On This Device. ${manualHint}`;
  }
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || message.includes('permission denied')) {
    return `Camera Permission Denied. Allow Camera Access In Browser Settings Or ${manualHint}`;
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || message.includes('requested device not found')) {
    return `No Camera Found On This Device. Connect A Camera Or ${manualHint}`;
  }
  if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') {
    return `Camera Is In Use By Another App Or Tab. Close Other Camera Apps And Try Again, Or ${manualHint}`;
  }
  if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError') {
    return `Selected Camera Lens Is Unavailable. Flip Cameras Or ${manualHint}`;
  }
  if (name === 'SecurityError') {
    return `Camera Access Was Blocked By Browser Security Policy. Reload Over HTTPS Or ${manualHint}`;
  }
  return `Unable To Start Camera. Check Camera Permissions Or ${manualHint}`;
}

/**
 * Acquire a video MediaStream for tablet QR scanning with a 3-tier constraint
 * fallback:
 *   1. Preferred facingMode (ideal) at 640x480
 *   2. Any camera at 640x480
 *   3. Bare { video: true }
 *
 * Permission / security errors fail immediately without re-prompting.
 */
export async function acquireTabletCameraStream(preferredFacing = 'user') {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    const err = new Error('navigator.mediaDevices.getUserMedia is unavailable');
    err.name = 'CameraUnavailableError';
    throw err;
  }

  const attempts = [
    {
      video: {
        facingMode: { ideal: preferredFacing || 'user' },
        width: { ideal: 640 },
        height: { ideal: 480 },
      },
      audio: false,
    },
    {
      video: { width: { ideal: 640 }, height: { ideal: 480 } },
      audio: false,
    },
    {
      video: true,
      audio: false,
    },
  ];

  let lastError = null;
  for (const constraints of attempts) {
    try {
      return await navigator.mediaDevices.getUserMedia(constraints);
    } catch (err) {
      lastError = err;
      if (PERMISSION_OR_SECURITY_ERRORS.has(String(err?.name || ''))) {
        throw err;
      }
    }
  }
  throw lastError;
}

export const ADAPTIVE_SCAN_FAST_MS = 180;
export const ADAPTIVE_SCAN_IDLE_MS = 380;
export const ADAPTIVE_SCAN_IDLE_AFTER_MS = 8_000;

/**
 * Adaptive QR frame-decode interval for battery/thermal health on mounted iPads:
 *  - Returns null when the tab is hidden (caller should pause decoding)
 *  - Fast 180ms polling during the first 8s for instant scans
 *  - Steps down to 380ms idle polling thereafter
 */
export function computeAdaptiveScanDelayMs(elapsedMs = 0, { hidden = false } = {}) {
  if (hidden) return null;
  const elapsed = Number(elapsedMs);
  if (!Number.isFinite(elapsed) || elapsed < ADAPTIVE_SCAN_IDLE_AFTER_MS) {
    return ADAPTIVE_SCAN_FAST_MS;
  }
  return ADAPTIVE_SCAN_IDLE_MS;
}

/**
 * Best-effort, non-prompting camera permission probe for tablet heartbeat telemetry.
 * Returns one of: 'granted' | 'prompt' | 'denied' | 'unavailable' | 'unknown'.
 */
export async function probeCameraPermissionState() {
  if (typeof navigator === 'undefined') return 'unknown';
  if (!navigator.mediaDevices?.getUserMedia) return 'unavailable';
  try {
    if (typeof navigator.permissions?.query === 'function') {
      const status = await navigator.permissions.query({ name: 'camera' });
      if (status?.state === 'granted' || status?.state === 'prompt' || status?.state === 'denied') {
        return status.state;
      }
    }
  } catch {
    // Safari may reject permissions.query({ name: 'camera' }) — stay 'unknown'
  }
  return 'unknown';
}
