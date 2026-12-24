import { describe, it, expect, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import bwipjs from 'bwip-js';
import { decodeQrFromSource, isQrDecodingSupported, resetQrDecoderForTests } from '@smarter-poker/commander-shared/lib/commander/qrDecode.js';

// Use the actual production registrar and real ZXing WASM reader. Substitute
// only the Node filesystem binary for the browser's same-origin WASM fetch.
vi.mock('zxing-wasm/reader', async (importOriginal) => {
  const mod = await importOriginal();
  const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const publicPath = join(root, 'public', 'zxing', 'zxing_reader.wasm');
  const pkgPath = join(root, 'node_modules', 'zxing-wasm', 'dist', 'reader', 'zxing_reader.wasm');
  const path = existsSync(publicPath) ? publicPath : pkgPath;
  return {
    ...mod,
    prepareZXingModule: (options) => mod.prepareZXingModule({
      ...options,
      overrides: { ...options.overrides, wasmBinary: readFileSync(path) },
      fireImmediately: true,
    }),
  };
});

function qrImage(text) {
  const raw = bwipjs.raw({ bcid: 'qrcode', text })[0];
  const n = raw.pixx;
  const rows = raw.pixs.length / n;
  const scale = 7, margin = 28;
  const width = n * scale + 2 * margin, height = rows * scale + 2 * margin;
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  for (let y = margin; y < height - margin; y++) {
    for (let x = margin; x < width - margin; x++) {
      const sx = Math.floor((x - margin) / scale), sy = Math.floor((y - margin) / scale);
      if (!raw.pixs[sy * n + sx]) continue;
      const offset = (y * width + x) * 4;
      data[offset] = data[offset + 1] = data[offset + 2] = 0;
    }
  }
  return { data, width, height };
}

describe('actual Member Scan QR registration on iPad Safari', () => {
  it('decodes real printed member card QR with no native BarcodeDetector', async () => {
    const prior = globalThis.window;
    globalThis.window = { BarcodeDetector: undefined };
    resetQrDecoderForTests();
    try {
      const { ensureQrFallbackInstalled } = await import('../../src/lib/commander/registerQrFallback');
      ensureQrFallbackInstalled();
      expect(await isQrDecodingSupported()).toBe(true);
      const code = 'CMD-42-SYNTHETIC-QR-1234';
      const result = await decodeQrFromSource(qrImage(code));
      expect(result).toMatchObject({ ok: true, value: code, via: 'wasm' });
      const next = await decodeQrFromSource(qrImage('CMD-42-SYNTHETIC-QR-5678'));
      expect(next).toMatchObject({ ok: true, value: 'CMD-42-SYNTHETIC-QR-5678', via: 'wasm' });
    } finally {
      resetQrDecoderForTests();
      if (prior === undefined) delete globalThis.window;
      else globalThis.window = prior;
    }
  });
});
