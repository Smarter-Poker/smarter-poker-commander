/**
 * Cross-Browser QR Camera Decoder Fallback (zxing-wasm)
 *
 * Safari on iPadOS / iOS / macOS and Firefox do not expose window.BarcodeDetector.
 * Registering this lazy fallback loads our self-hosted /zxing/zxing_reader.wasm
 * on demand ONLY on browsers that lack native QR decoding (zero First-Load JS
 * cost, zero external CDN dependency).
 */
import { registerQrFallback, createZxingQrDecoder } from '@smarter-poker/commander-shared/lib/commander/qrDecode.js';

export const ZXING_WASM_URL = '/zxing/zxing_reader.wasm';
export const COMMANDER_PROD_ORIGIN = 'https://commander.smarter.poker';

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

let registered = false;

export function installQrDecoderFallback() {
  if (registered) return;
  registered = true;
  // createZxingQrDecoder is already lazy internally. Register the decoder
  // itself, not as a loader: a lazy loader must return a FUNCTION.
  registerQrFallback(
    createZxingQrDecoder(async () => {
      const mod = await import('zxing-wasm/reader');
      if (typeof mod.prepareZXingModule === 'function') {
        mod.prepareZXingModule({ overrides: { locateFile: () => resolveZxingWasmUrl() } });
      }
      return mod;
    })
  );
}

export function ensureQrFallbackInstalled() {
  installQrDecoderFallback();
}

let prewarmed = false;

/**
 * Idle pre-warm for Safari / iPadOS (browsers lacking window.BarcodeDetector).
 * Fetches and initializes zxing_reader.wasm during browser idle time so the
 * very first camera scan decodes in <200ms without a 1-2s cold start.
 */
export function prewarmQrDecoderOnIdle() {
  if (prewarmed || typeof window === 'undefined') return false;
  if ('BarcodeDetector' in window && typeof window.BarcodeDetector === 'function') {
    return false; // Native hardware decoder available; skip WASM download
  }
  prewarmed = true;
  const run = () => {
    import('zxing-wasm/reader')
      .then((mod) => {
        if (typeof mod.prepareZXingModule === 'function') {
          return mod.prepareZXingModule({
            overrides: { locateFile: () => resolveZxingWasmUrl() },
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
