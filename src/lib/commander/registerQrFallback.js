/**
 * Cross-Browser QR Camera Decoder Fallback (zxing-wasm)
 *
 * Safari on iPadOS / iOS / macOS and Firefox do not expose window.BarcodeDetector.
 * Registering this lazy fallback loads our self-hosted /zxing/zxing_reader.wasm
 * on demand ONLY on browsers that lack native QR decoding (zero First-Load JS
 * cost, zero external CDN dependency).
 */
import { registerQrFallback, createZxingQrDecoder } from '@smarter-poker/commander-shared/lib/commander/qrDecode.js';
import { recordCameraScanMetric } from './cameraErrors';

export const ZXING_WASM_URL = '/zxing/zxing_reader.wasm';
export const ZXING_WASM_CACHE_NAME = 'commander-qr-wasm-v1';
export const COMMANDER_PROD_ORIGIN = 'https://commander.smarter.poker';

/**
 * Pure helper: compute a centered 65% ROI crop rectangle for a video frame
 * (matches the dim-room framing reticle on table tablets and cuts zxing-wasm
 * pixel decode work by ~58% on older iPads).
 */
export function computeCenterRoiRect(videoWidth, videoHeight, ratio = 0.65) {
  const w = Number(videoWidth);
  const h = Number(videoHeight);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w < 64 || h < 64) return null;
  const side = Math.max(64, Math.round(Math.min(w, h) * ratio));
  const sx = Math.max(0, Math.round((w - side) / 2));
  const sy = Math.max(0, Math.round((h - side) / 2));
  return { sx, sy, sw: side, sh: side };
}

let roiCanvas = null;
let roiTickCount = 0;

function cropVideoToCenterRoi(source) {
  if (typeof document === 'undefined' || !source) return source;
  const vw = source.videoWidth;
  const vh = source.videoHeight;
  if (!vw || !vh) return source;
  // Every 3rd tick decode the full frame as a safety net for off-center badges
  roiTickCount = (roiTickCount + 1) % 3;
  if (roiTickCount === 0) return source;
  const rect = computeCenterRoiRect(vw, vh, 0.65);
  if (!rect) return source;
  try {
    if (!roiCanvas) roiCanvas = document.createElement('canvas');
    if (roiCanvas.width !== rect.sw) roiCanvas.width = rect.sw;
    if (roiCanvas.height !== rect.sh) roiCanvas.height = rect.sh;
    const ctx = roiCanvas.getContext('2d', { willReadFrequently: true }) || roiCanvas.getContext('2d');
    if (!ctx) return source;
    ctx.drawImage(source, rect.sx, rect.sy, rect.sw, rect.sh, 0, 0, rect.sw, rect.sh);
    return roiCanvas;
  } catch {
    return source;
  }
}

/**
 * Resolve the ZXing WASM asset URL for both direct commander.smarter.poker
 * visits and proxied smarter.poker/commander/* visits (World Hub does not
 * rewrite /zxing/*, so relative /zxing/zxing_reader.wasm 404s on smarter.poker).
 */
export function resolveZxingWasmUrl(loc = typeof window !== 'undefined' ? window.location : null) {
  const host = String(loc?.hostname || '').trim().toLowerCase();
  if (!host) return ZXING_WASM_URL;
  if (host === 'smarter.poker' || host === 'www.smarter.poker') {
    return `${COMMANDER_PROD_ORIGIN}${ZXING_WASM_URL}`;
  }
  return ZXING_WASM_URL;
}

/**
 * Best-effort offline Cache API warm-up for zxing_reader.wasm so an iPad that
 * reloads during a temporary room Wi-Fi outage still has the WASM QR decoder cached.
 */
export async function cacheZxingWasmForOffline(url = resolveZxingWasmUrl()) {
  if (typeof window === 'undefined' || !window.caches || typeof window.caches.open !== 'function') {
    return false;
  }
  try {
    const cache = await window.caches.open(ZXING_WASM_CACHE_NAME);
    const existing = await cache.match(url);
    if (!existing) {
      await cache.add(url);
    }
    return true;
  } catch {
    return false;
  }
}

let registered = false;

export function installQrDecoderFallback() {
  if (registered) return;
  registered = true;
  const baseDecoder = createZxingQrDecoder(async () => {
    const mod = await import('zxing-wasm/reader');
    if (typeof mod.prepareZXingModule === 'function') {
      mod.prepareZXingModule({ overrides: { locateFile: () => resolveZxingWasmUrl() } });
    }
    return mod;
  });
  registerQrFallback(async (source) => {
    const t0 = typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
    const cropped = cropVideoToCenterRoi(source);
    const res = await baseDecoder(cropped);
    if (res?.ok) {
      const t1 = typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
      recordCameraScanMetric({ engine: 'zxing-wasm', decodeMs: Math.max(0, Math.round(t1 - t0)) });
    }
    return res;
  });
}

export function ensureQrFallbackInstalled() {
  installQrDecoderFallback();
}

let prewarmed = false;

/**
 * Idle pre-warm for Safari / iPadOS (browsers lacking window.BarcodeDetector).
 * Fetches, caches for offline reloads, and initializes zxing_reader.wasm during
 * browser idle time so the very first camera scan decodes in <200ms.
 */
export function prewarmQrDecoderOnIdle() {
  if (prewarmed || typeof window === 'undefined') return false;
  if ('BarcodeDetector' in window && typeof window.BarcodeDetector === 'function') {
    return false; // Native hardware decoder available; skip WASM download
  }
  prewarmed = true;
  const run = () => {
    const wasmUrl = resolveZxingWasmUrl();
    cacheZxingWasmForOffline(wasmUrl).catch(() => {});
    import('zxing-wasm/reader')
      .then((mod) => {
        if (typeof mod.prepareZXingModule === 'function') {
          return mod.prepareZXingModule({
            overrides: { locateFile: () => wasmUrl },
            fireImmediately: true,
          });
        }
        return undefined;
      })
      .catch(() => {
        // Non-fatal: scanner will retry on demand
        prewarmed = false;
      });
  };
  if (typeof window.requestIdleCallback === 'function') {
    window.requestIdleCallback(run, { timeout: 2500 });
  } else {
    setTimeout(run, 1200);
  }
  return true;
}

installQrDecoderFallback();
