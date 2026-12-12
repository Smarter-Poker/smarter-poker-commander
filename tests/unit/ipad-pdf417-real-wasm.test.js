/**
 * Real iPad PDF417 WASM integration test (2026-12-12).
 *
 * Simulates iPad Safari where `window.BarcodeDetector` is undefined, loads the
 * real `zxing-wasm/reader` module against the bundled `public/zxing/zxing_reader.wasm`,
 * feeds a real PDF417 barcode carrying an AAMVA record with raw RS (\x1e),
 * LF (\n), and CR (\r) control bytes via an HTMLCanvasElement-shaped source,
 * and proves `createZxingPdf417Decoder` + `decodePdf417FromCandidates` +
 * `parseAamva` decode every member registration field cleanly.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import bwipjs from 'bwip-js';
import {
  isPdf417Supported,
  registerPdf417Fallback,
  createZxingPdf417Decoder,
  decodePdf417FromCandidates,
  resetPdf417ForTests,
} from '@smarter-poker/commander-shared/lib/idscan/pdf417.mjs';
import { parseAamva } from '@smarter-poker/commander-shared/lib/idscan/aamva.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PUBLIC_WASM = join(ROOT, 'public', 'zxing', 'zxing_reader.wasm');
const PKG_WASM = join(ROOT, 'node_modules', 'zxing-wasm', 'dist', 'reader', 'zxing_reader.wasm');

/** Render a bwip-js PDF417 module matrix into an RGBA ImageData-shaped object. */
function renderBarcodeImageData(raw, scale = 4, quiet = 24) {
  const rows = raw.pixs.length / raw.pixx;
  const rowHeight = raw.pixy / rows;
  const width = raw.pixx * scale + quiet * 2;
  const height = Math.round(raw.pixy * scale) + quiet * 2;
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const sx = Math.floor((x - quiet) / scale);
      const sy = Math.floor((y - quiet) / (scale * rowHeight));
      const dark = sx >= 0 && sx < raw.pixx && sy >= 0 && sy < rows && raw.pixs[sy * raw.pixx + sx];
      const offset = (y * width + x) * 4;
      const shade = dark ? 0 : 255;
      data[offset] = shade;
      data[offset + 1] = shade;
      data[offset + 2] = shade;
      data[offset + 3] = 255;
    }
  }
  return { data, width, height };
}

/** Standard AAMVA DL payload carrying raw LF (\n), RS (\x1e), and CR (\r) delimiters. */
const AAMVA_PAYLOAD = [
  '@\n\x1e\rANSI 636015090002DL00410288ZT03290015DLDAQTX90817263',
  'DCSRAMIREZ',
  'DACELENA',
  'DBB07141988',
  'DBA07142031',
  'DAG742 EVERGREEN TER',
  'DAIAUSTIN',
  'DAJTX',
  'DAK787010000',
  'DCGUSA\r',
].join('\n');

let hadWindow = false;
let priorWindow;

beforeEach(() => {
  hadWindow = Object.prototype.hasOwnProperty.call(globalThis, 'window');
  priorWindow = globalThis.window;
  globalThis.window = { BarcodeDetector: undefined };
  resetPdf417ForTests();
});

afterEach(() => {
  resetPdf417ForTests();
  if (hadWindow) {
    globalThis.window = priorWindow;
  } else {
    delete globalThis.window;
  }
});

describe('iPad PDF417 real zxing-wasm integration', () => {
  it('decodes a real AAMVA PDF417 barcode with RS/LF/CR control chars from an HTMLCanvasElement-shaped source when BarcodeDetector is absent', async () => {
    const wasmPath = existsSync(PUBLIC_WASM) ? PUBLIC_WASM : PKG_WASM;
    expect(existsSync(wasmPath)).toBe(true);
    const wasmBinary = readFileSync(wasmPath);

    expect(await isPdf417Supported()).toBe(false);

    registerPdf417Fallback(
      () =>
        createZxingPdf417Decoder(async () => {
          const mod = await import('zxing-wasm/reader');
          mod.prepareZXingModule({
            overrides: { locateFile: () => wasmPath, wasmBinary },
            fireImmediately: true,
          });
          return mod;
        }),
      { lazy: true },
    );

    const raw = bwipjs.raw({ bcid: 'pdf417', text: AAMVA_PAYLOAD, columns: 10 })[0];
    const imageData = renderBarcodeImageData(raw);

    let getImageDataCalls = 0;
    const canvasSource = {
      width: imageData.width,
      height: imageData.height,
      getContext(kind) {
        if (kind !== '2d') return null;
        return {
          getImageData(x, y, w, h) {
            getImageDataCalls += 1;
            expect(x).toBe(0);
            expect(y).toBe(0);
            expect(w).toBe(imageData.width);
            expect(h).toBe(imageData.height);
            return imageData;
          },
        };
      },
    };

    const decoded = await decodePdf417FromCandidates([{ label: 'crop', source: canvasSource }]);
    expect(decoded.ok).toBe(true);
    expect(decoded.via).toBe('crop');
    expect(getImageDataCalls).toBe(1);

    // Plain textMode must keep raw control characters (\x1e, \n, \r) intact rather than HRI <RS>/<LF>/<CR>.
    expect(decoded.value).toContain('\x1e');
    expect(decoded.value).toContain('\n');
    expect(decoded.value).toContain('\r');
    expect(decoded.value).not.toContain('<RS>');
    expect(decoded.value).not.toContain('<LF>');
    expect(decoded.value).not.toContain('<CR>');

    const parsed = parseAamva(decoded.value);
    expect(parsed.ok).toBe(true);
    expect(parsed.fields).toMatchObject({
      first_name: 'Elena',
      last_name: 'Ramirez',
      date_of_birth: '1988-07-14',
      id_number: 'TX90817263',
      id_state: 'TX',
      id_expiry: '2031-07-14',
      address_street: '742 Evergreen Ter',
      address_city: 'Austin',
      address_state: 'TX',
      address_zip: '78701',
    });
  });
});
