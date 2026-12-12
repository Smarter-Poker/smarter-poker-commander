/**
 * Cross-Browser QR Code Decoder Facade
 *
 * Uses the browser's native BarcodeDetector({ formats: ['qr_code'] }) when
 * available (Chrome, Edge, Android), and seamlessly falls back to a consumer-
 * registered WASM decoder (zxing-wasm) on browsers without BarcodeDetector
 * (Safari on iPadOS / iOS / macOS, Firefox).
 *
 * Keeps @smarter-poker/commander-shared dependency-free while guaranteeing
 * every Commander desk, cashier, dealer tablet, kiosk, and tournament
 * registration camera scanner can decode member QR cards on real iPads.
 */

const QR_FORMAT = 'qr_code';

let nativeSupportCache = null;
let nativeDetector = null;
let fallbackDecode = null;
let fallbackLoader = null;
let fallbackLoading = null;
let reusableCanvas = null;

/**
 * Can this browser decode QR codes with native BarcodeDetector?
 */
export async function isNativeQrSupported() {
    if (nativeSupportCache !== null) return nativeSupportCache;
    if (typeof window === 'undefined' || typeof window.BarcodeDetector === 'undefined') {
        nativeSupportCache = false;
        return nativeSupportCache;
    }
    try {
        if (typeof window.BarcodeDetector.getSupportedFormats === 'function') {
            const formats = await window.BarcodeDetector.getSupportedFormats();
            nativeSupportCache = Array.isArray(formats) && formats.includes(QR_FORMAT);
        } else {
            nativeSupportCache = true;
        }
    } catch {
        nativeSupportCache = false;
    }
    return nativeSupportCache;
}

async function getNativeDetector() {
    if (nativeDetector) return nativeDetector;
    if (!(await isNativeQrSupported())) return null;
    try {
        nativeDetector = new window.BarcodeDetector({ formats: [QR_FORMAT] });
        return nativeDetector;
    } catch {
        nativeSupportCache = false;
        return null;
    }
}

/**
 * Register a fallback QR decoder (e.g. zxing-wasm) for browsers without native
 * BarcodeDetector support.
 *
 * @param {Function|null} fn
 * @param {{ lazy?: boolean }} [options]
 */
export function registerQrFallback(fn, options = {}) {
    if (typeof fn !== 'function') {
        fallbackDecode = null;
        fallbackLoader = null;
        fallbackLoading = null;
        return;
    }
    if (options.lazy) {
        fallbackLoader = fn;
        fallbackDecode = null;
        fallbackLoading = null;
        return;
    }
    fallbackDecode = fn;
    fallbackLoader = null;
    fallbackLoading = null;
}

export function hasQrFallback() {
    return Boolean(fallbackDecode || fallbackLoader);
}

export async function isQrDecodingSupported() {
    if (hasQrFallback()) return true;
    return isNativeQrSupported();
}

export function resetQrDecoderForTests() {
    nativeSupportCache = null;
    nativeDetector = null;
    fallbackDecode = null;
    fallbackLoader = null;
    fallbackLoading = null;
    reusableCanvas = null;
}

async function decodeWithFallback(source) {
    if (!hasQrFallback()) return { ok: false, reason: 'unsupported' };
    if (!fallbackDecode) {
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
        if (result.ok && typeof result.value === 'string' && result.value.trim()) {
            return { ok: true, value: result.value.trim(), via: 'wasm' };
        }
        return { ok: false, reason: result.reason || 'not-found' };
    } catch (err) {
        return { ok: false, reason: 'decode-failed', error: String((err && err.message) || err) };
    }
}

/**
 * Decode a QR code from an HTMLVideoElement, HTMLCanvasElement, ImageBitmap,
 * ImageData, or Blob.
 *
 * @param {*} source
 * @returns {Promise<{ ok: boolean, value?: string, reason?: string, via?: 'native'|'wasm' }>}
 */
export async function decodeQrFromSource(source) {
    if (!source) return { ok: false, reason: 'not-found' };

    const det = await getNativeDetector();
    if (det) {
        try {
            const barcodes = await det.detect(source);
            const first = Array.isArray(barcodes)
                ? barcodes.find((b) => typeof b?.rawValue === 'string' && b.rawValue.trim())
                : null;
            if (first) {
                return { ok: true, value: first.rawValue.trim(), via: 'native' };
            }
            return { ok: false, reason: 'not-found' };
        } catch (err) {
            if (hasQrFallback()) {
                return decodeWithFallback(source);
            }
            return { ok: false, reason: 'decode-failed', error: String((err && err.message) || err) };
        }
    }

    return decodeWithFallback(source);
}

/**
 * Snapshot a video element or canvas into ImageData for zxing-wasm.
 */
function snapshotToImageData(source) {
    if (!source) return null;
    // Already ImageData-shaped
    if (source.data && typeof source.width === 'number' && typeof source.height === 'number') {
        return source;
    }
    // Canvas-shaped
    if (typeof source.getContext === 'function' && source.width > 0 && source.height > 0) {
        const ctx = source.getContext('2d', { willReadFrequently: true }) || source.getContext('2d');
        if (ctx && typeof ctx.getImageData === 'function') {
            return ctx.getImageData(0, 0, source.width, source.height);
        }
    }
    // Video-shaped (HTMLVideoElement)
    const vw = Number(source.videoWidth || 0);
    const vh = Number(source.videoHeight || 0);
    if (vw > 0 && vh > 0 && typeof document !== 'undefined' && typeof document.createElement === 'function') {
        if (!reusableCanvas) reusableCanvas = document.createElement('canvas');
        // Cap decode resolution to 640px wide for fast, responsive iPad scanning
        const scale = vw > 640 ? 640 / vw : 1;
        const w = Math.max(1, Math.round(vw * scale));
        const h = Math.max(1, Math.round(vh * scale));
        if (reusableCanvas.width !== w) reusableCanvas.width = w;
        if (reusableCanvas.height !== h) reusableCanvas.height = h;
        const ctx = reusableCanvas.getContext('2d', { willReadFrequently: true }) || reusableCanvas.getContext('2d');
        if (ctx && typeof ctx.drawImage === 'function' && typeof ctx.getImageData === 'function') {
            ctx.drawImage(source, 0, 0, w, h);
            return ctx.getImageData(0, 0, w, h);
        }
    }
    return source;
}

/**
 * Adapt a zxing-wasm reader loader into the fallback decoder contract.
 *
 * @param {() => Promise<{ readBarcodes: Function }>} loadReader
 */
export function createZxingQrDecoder(loadReader) {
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
        const reader = await readerPromise;
        if (!reader || typeof reader.readBarcodes !== 'function') {
            return { ok: false, reason: 'unsupported' };
        }
        const input = snapshotToImageData(source);
        if (!input) return { ok: false, reason: 'not-found' };

        const results = await reader.readBarcodes(input, {
            formats: ['QRCode'],
            tryHarder: true,
            maxNumberOfSymbols: 1,
            textMode: 'Plain',
        });
        const hit = Array.isArray(results)
            ? results.find((r) => typeof (r?.text ?? r?.rawValue) === 'string' && String(r.text ?? r.rawValue).trim())
            : null;
        if (!hit) return { ok: false, reason: 'not-found' };
        return { ok: true, value: String(hit.text ?? hit.rawValue).trim() };
    };
}
