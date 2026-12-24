/**
 * PDF417 DECODER FACADE
 *
 * The back of every North American driver's licence carries a PDF417 barcode
 * holding the AAMVA record: name, date of birth, address, licence number,
 * expiry and issuing state. Reading it is what a hardware ID scanner does, and
 * it is what lets a tablet replace one.
 *
 * Decoding goes through the browser's native Barcode Detection API, which is
 * the same API the table tablets, dealer terminals and time clock in this
 * codebase already use for QR codes. That is a deliberate match: those screens
 * ship with no fallback at all, so the deployed tablet fleet is already known
 * to support it.
 *
 * WHERE IT IS NOT AVAILABLE
 * Safari implements no Barcode Detection API on any iOS device and Apple has
 * not shipped one, so an iPad cannot decode here. That is reported honestly
 * rather than failing quietly: capture still produces a clean cropped image,
 * and the keyboard-wedge ID scanner field and manual entry both remain open.
 * A WebAssembly decoder closes that gap. It is REGISTERED by the consumer
 * rather than imported here (see the extension point at the bottom), so this
 * package stays dependency-free and the multi megabyte download is paid only
 * by the browsers that cannot decode natively, at the moment they try.
 */

const PDF417 = 'pdf417';

let supportCache = null;

/**
 * Can this browser decode PDF417 natively?
 *
 * `getSupportedFormats` matters: some builds expose BarcodeDetector while
 * supporting only a subset of symbologies, and PDF417 is exactly the kind of
 * format that gets left out. Asking is cheaper than a failed scan.
 */
export async function isPdf417Supported() {
    if (supportCache !== null) return supportCache;
    if (typeof window === 'undefined' || typeof window.BarcodeDetector === 'undefined') {
        supportCache = false;
        return supportCache;
    }
    try {
        const formats = await window.BarcodeDetector.getSupportedFormats();
        supportCache = Array.isArray(formats) && formats.includes(PDF417);
    } catch (_err) {
        supportCache = false;
    }
    return supportCache;
}

let detector = null;
async function getDetector() {
    if (detector) return detector;
    if (!(await isPdf417Supported())) return null;
    try {
        detector = new window.BarcodeDetector({ formats: [PDF417] });
        return detector;
    } catch (_err) {
        // A browser can advertise PDF417 yet refuse native initialization.
        // Use the registered WASM decoder instead of throwing out of capture.
        supportCache = false;
        return null;
    }
}

/**
 * Decode PDF417 from anything canvas-shaped.
 *
 * @param {ImageBitmap|HTMLCanvasElement|HTMLVideoElement|ImageData|Blob} source
 * @returns {Promise<{ok:boolean, value?:string, reason?:string}>}
 *          `reason` is 'unsupported' when the browser cannot decode at all,
 *          which the caller must present differently from 'not-found'.
 */
export async function decodePdf417(source, { score = null, completeScore = Infinity } = {}) {
    const det = await getDetector();
    if (!det) return decodeWithFallback(source);

    let nativeError = null;
    let nativeHit = null;
    try {
        const results = await det.detect(source);
        if (Array.isArray(results) && results.length) {
            // Longest wins: a licence barcode is hundreds of bytes, and anything
            // shorter that happens to decode is not the record we want.
            const values = results.map((r) => r?.rawValue).filter((v) => typeof v === 'string' && v.trim());
            const rank = (v) => typeof score === 'function' ? score(v) : v.length;
            const value = values.reduce((best, v) => !best || rank(v) > rank(best) ? v : best, '');
            if (value) {
                nativeHit = { ok: true, value };
                if (typeof score !== 'function' || score(value) >= completeScore) return nativeHit;
            }
        }
    } catch (err) {
        nativeError = err;
    }

    // Native BarcodeDetector (e.g. macOS Vision in Chrome) often returns []
    // or empty values on glossy or low-DPI PDF417 cards that ZXing WASM with
    // tryHarder decodes cleanly. Try the registered fallback before giving up.
    if (hasPdf417Fallback()) {
        const fallback = await decodeWithFallback(source);
        if (fallback.ok && (!nativeHit || typeof score !== 'function' || score(fallback.value) > score(nativeHit.value))) return fallback;
        if (nativeHit) return nativeHit;
        if (!nativeError) {
            return { ok: false, reason: fallback.reason === 'unsupported' ? 'not-found' : fallback.reason };
        }
    }

    if (nativeHit) return nativeHit;
    if (nativeError) {
        return { ok: false, reason: 'decode-failed', error: String((nativeError && nativeError.message) || nativeError) };
    }
    return { ok: false, reason: 'not-found' };
}

/**
 * Try several renderings of the same capture before giving up.
 *
 * A licence barcode is low, wide and often printed with poor contrast on a
 * glossy laminate. The perspective-corrected crop usually decodes when the raw
 * frame does not, because the bars are square to the pixel grid again; the raw
 * frame occasionally wins when the crop clipped an edge. Trying both costs
 * milliseconds and meaningfully raises the hit rate.
 *
 * @param {Array<{label:string, source:*}>} candidates in preference order
 */
export async function decodePdf417FromCandidates(candidates, { score = null, completeScore = Infinity } = {}) {
    // No native decoder and nothing registered means nothing to try. With a
    // fallback registered, every candidate goes through it exactly as it would
    // through the native detector.
    if (!(await isPdf417Supported()) && !hasPdf417Fallback()) return { ok: false, reason: 'unsupported' };

    let lastReason = 'not-found';
    let best = null;
    for (const candidate of candidates) {
        if (!candidate || !candidate.source) continue;
        const result = await decodePdf417(candidate.source, { score, completeScore });
        if (result.ok) {
            const hit = { ...result, via: candidate.label };
            if (typeof score !== 'function') return hit;
            if (!best || score(hit.value) > score(best.value)) best = hit;
            if (score(best.value) >= completeScore) return best;
        } else if (result.reason !== 'not-found') lastReason = result.reason;
    }
    return best || { ok: false, reason: lastReason };
}

// ---------------------------------------------------------------------------
// EXTENSION POINT, NOW WIRED
// ---------------------------------------------------------------------------
// Safari on iOS and iPadOS implements no Barcode Detection API, so an iPad
// could capture a licence and never read it. A WebAssembly decoder closes that
// gap, and the cost of one is why it is registered rather than imported:
//
//   - This package stays dependency-free. A consumer that never sees an iPad
//     never installs or ships a decoder.
//   - The consumer's registration uses a dynamic import, so the download
//     happens on the first decode attempt on a browser that needs it, not in
//     anybody's initial bundle.
//
// The contract is the whole of it: take the same sources decodePdf417 takes,
// return the same shape. Everything downstream consumes the raw payload string
// through aamva.mjs and does not care which decoder produced it.

/** @type {null | ((source:*) => Promise<{ok:boolean, value?:string, reason?:string}>)} */
let fallbackDecode = null;
let fallbackLoader = null;
let fallbackLoading = null;

/**
 * Register a decoder for browsers with no native PDF417 support.
 *
 * @param {Function} fn        decode(source) -> {ok, value?, reason?}
 * @param {object}   [options]
 * @param {boolean}  [options.lazy] when true, `fn` is a LOADER called once on
 *                   the first attempt and expected to resolve to the decoder.
 *                   This is how a consumer defers a multi megabyte import.
 */
export function registerPdf417Fallback(fn, options = {}) {
    if (typeof fn !== 'function') { fallbackDecode = null; fallbackLoader = null; fallbackLoading = null; return; }
    if (options.lazy) { fallbackLoader = fn; fallbackDecode = null; fallbackLoading = null; return; }
    fallbackDecode = fn;
    fallbackLoader = null;
    fallbackLoading = null;
}

/** Is there anything to fall back TO? Registered counts, loaded or not. */
export function hasPdf417Fallback() {
    return Boolean(fallbackDecode || fallbackLoader);
}

/** Test seam: forget the native support answer and any registration. */
export function resetPdf417ForTests() {
    supportCache = null;
    detector = null;
    fallbackDecode = null;
    fallbackLoader = null;
    fallbackLoading = null;
}

async function decodeWithFallback(source) {
    if (!hasPdf417Fallback()) return { ok: false, reason: 'unsupported' };
    if (!fallbackDecode) {
        // One load, however many candidates are tried. A loader that throws or
        // resolves to a non-function resets fallbackLoading so transient
        // network errors do not permanently poison the session.
        if (!fallbackLoading) {
            const loader = fallbackLoader;
            const pending = Promise.resolve()
                .then(() => loader())
                .then((fn) => {
                    if (fallbackLoading !== pending) return;
                    if (typeof fn === 'function') {
                        fallbackDecode = fn;
                    } else {
                        fallbackDecode = null;
                        fallbackLoading = null;
                    }
                })
                .catch(() => {
                    if (fallbackLoading === pending) {
                        fallbackDecode = null;
                        fallbackLoading = null;
                    }
                });
            fallbackLoading = pending;
        }
        await fallbackLoading;
        if (!fallbackDecode) return { ok: false, reason: 'unsupported' };
    }
    try {
        const result = await fallbackDecode(source);
        if (!result || typeof result !== 'object') return { ok: false, reason: 'decode-failed' };
        if (result.ok && result.value) return { ok: true, value: result.value, via: 'wasm' };
        return { ok: false, reason: result.reason || 'not-found' };
    } catch (err) {
        return { ok: false, reason: 'decode-failed', error: String((err && err.message) || err) };
    }
}

/**
 * Adapt a zxing-wasm style reader into the contract above.
 *
 * `loadReader` is called at most once on success and must resolve to a module
 * exposing `readBarcodes(source, options)`. Rejections reset the cached loader
 * promise so transient dynamic-import or WASM fetch errors can retry.
 */
export function createZxingPdf417Decoder(loadReader) {
    let readerPromise = null;
    return async function decode(source) {
        if (!readerPromise) {
            const pending = Promise.resolve()
                .then(() => loadReader())
                .catch((err) => {
                    if (readerPromise === pending) readerPromise = null;
                    throw err;
                });
            readerPromise = pending;
        }
        const mod = await readerPromise;
        const readBarcodes = mod && (mod.readBarcodes || (mod.default && mod.default.readBarcodes));
        if (typeof readBarcodes !== 'function') return { ok: false, reason: 'unsupported' };

        // zxing-wasm's readBarcodes rejects HTMLCanvasElement directly with
        // TypeError: Invalid input type. Extract ImageData when given a canvas.
        let input = source;
        if (source && typeof source.getContext === 'function' && source.width > 0 && source.height > 0) {
            const ctx = source.getContext('2d');
            input = ctx ? ctx.getImageData(0, 0, source.width, source.height) : source;
        }

        // Plain textMode preserves raw control characters (\x1e, \n, \r) that
        // AAMVA relies on; default HRI escapes them into <RS>/<LF>/<CR>.
        const results = await readBarcodes(input, { formats: ['PDF417'], tryHarder: true, textMode: 'Plain' });
        if (!Array.isArray(results) || results.length === 0) return { ok: false, reason: 'not-found' };
        const best = results.reduce((a, b) => ((b.text || '').length > (a.text || '').length ? b : a));
        const value = best.text || '';
        return value ? { ok: true, value } : { ok: false, reason: 'not-found' };
    };
}
