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
 * @param {Blob|File} image
 * @returns {Promise<{ ok: true, text: string } | { ok: false, error: string }>}
 */
export async function readRosterPhoto(image) {
  if (!image) return { ok: false, error: 'Choose A Photo Of The Sign-In Sheet First' };
  let worker = null;
  let timer = null;
  try {
    const { createWorker } = await import('tesseract.js');
    worker = await createWorker('eng', 1, {
      workerPath: `${TESSERACT_BASE}/worker.min.js`,
      corePath: `${TESSERACT_BASE}/`,
      langPath: `${TESSERACT_BASE}/lang`,
    });
    const recognized = await Promise.race([
      worker.recognize(image),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timeout')), ROSTER_OCR_TIMEOUT_MS); }),
    ]);
    const text = String(recognized?.data?.text || '').trim();
    if (!text) return { ok: false, error: 'No Writing Was Found In That Photo. Try A Closer, Brighter Picture.' };
    return { ok: true, text };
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
