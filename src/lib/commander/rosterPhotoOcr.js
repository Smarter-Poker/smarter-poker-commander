/**
 * Read a photo of a paper sign-in sheet into text (2026-12-28, wave 2).
 *
 * Uses the same locally served OCR engine as the ID reader
 * (/tesseract/<version>/, copied at build by scripts/copy-tesseract-assets.mjs),
 * loaded only when a host actually scans a sheet, and shut down afterwards so
 * its WebAssembly heap does not stay on a tablet. The text goes into the paste
 * box for the host to check before parseRosterText turns it into rows; OCR is
 * never trusted to import names on its own.
 */
import { TESSERACT_BASE } from '../idscan/registerFaceReader';

export const ROSTER_OCR_TIMEOUT_MS = 60000;

/**
 * Convert a sign-in sheet photo to high-contrast grayscale on an offscreen
 * canvas to boost dark ink on dim paper before OCR. Gracefully returns the
 * original image when browser canvas APIs are unavailable (such as Node tests).
 *
 * @param {Blob|File} image
 * @returns {Promise<Blob|File>}
 */
export async function preprocessRosterImage(image) {
  if (!image) return image;
  if (typeof document === 'undefined' || typeof createImageBitmap !== 'function') {
    return image;
  }

  let bitmap = null;
  try {
    bitmap = await createImageBitmap(image);
    const width = bitmap?.width || 0;
    const height = bitmap?.height || 0;
    if (width <= 0 || height <= 0) return image;

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return image;

    ctx.drawImage(bitmap, 0, 0, width, height);
    const imageData = ctx.getImageData(0, 0, width, height);
    const data = imageData.data;

    let minLum = 255;
    let maxLum = 0;
    const lumBuffer = new Uint8Array(width * height);

    for (let i = 0, p = 0; i < data.length; i += 4, p += 1) {
      const lum = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
      lumBuffer[p] = lum;
      if (lum < minLum) minLum = lum;
      if (lum > maxLum) maxLum = lum;
    }

    const range = maxLum - minLum;
    const contrastFactor = 1.35;

    for (let i = 0, p = 0; i < data.length; i += 4, p += 1) {
      let stretched = range > 0 ? ((lumBuffer[p] - minLum) * 255) / range : lumBuffer[p];
      stretched = (stretched - 128) * contrastFactor + 128;
      const clamped = stretched < 0 ? 0 : stretched > 255 ? 255 : Math.round(stretched);
      data[i] = clamped;
      data[i + 1] = clamped;
      data[i + 2] = clamped;
      data[i + 3] = 255;
    }

    ctx.putImageData(imageData, 0, 0);

    const blob = await new Promise((resolve) => {
      if (typeof canvas.toBlob === 'function') {
        canvas.toBlob((result) => resolve(result || null), 'image/png');
      } else {
        resolve(null);
      }
    });

    return blob || image;
  } catch {
    return image;
  } finally {
    if (bitmap && typeof bitmap.close === 'function') {
      try { bitmap.close(); } catch { /* ignore */ }
    }
  }
}

/**
 * @param {Blob|File} image
 * @returns {Promise<{ ok: true, text: string, preprocessed: boolean } | { ok: false, error: string }>}
 */
export async function readRosterPhoto(image) {
  if (!image) return { ok: false, error: 'Choose A Photo Of The Sign-In Sheet First' };
  let worker = null;
  let timer = null;
  try {
    const prepared = await preprocessRosterImage(image);
    const preprocessed = prepared !== image;
    const { createWorker } = await import('tesseract.js');
    worker = await createWorker('eng', 1, {
      workerPath: `${TESSERACT_BASE}/worker.min.js`,
      corePath: `${TESSERACT_BASE}/`,
      langPath: `${TESSERACT_BASE}/lang`,
    });
    const recognized = await Promise.race([
      worker.recognize(prepared),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), ROSTER_OCR_TIMEOUT_MS); }),
    ]);
    const text = String(recognized?.data?.text || '').trim();
    if (!text) return { ok: false, error: 'No Writing Was Found In That Photo. Try A Closer, Brighter Picture.' };
    return { ok: true, text, preprocessed };
  } catch (err) {
    return {
      ok: false,
      error: err?.message === 'timeout'
        ? 'Reading The Photo Took Too Long. Try A Smaller Or Clearer Picture.'
        : 'Could Not Read That Photo On This Device',
    };
  } finally {
    if (timer) clearTimeout(timer);
    if (worker && typeof worker.terminate === 'function') {
      try { await worker.terminate(); } catch { /* ignore */ }
    }
  }
}
