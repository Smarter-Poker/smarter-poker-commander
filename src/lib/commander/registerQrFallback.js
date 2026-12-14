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
        mod.prepareZXingModule({ overrides: { locateFile: () => ZXING_WASM_URL } });
      }
      return mod;
    })
  );
}

export function ensureQrFallbackInstalled() {
  installQrDecoderFallback();
}

installQrDecoderFallback();
