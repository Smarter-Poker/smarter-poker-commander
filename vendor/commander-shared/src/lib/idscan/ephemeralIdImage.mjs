/**
 * EPHEMERAL ID IMAGE ENCODER
 *
 * Converts an in-memory ID capture crop or flatbed canvas into a scaled JPEG
 * base64 payload solely for private club database upload. Temporary offscreen
 * canvases are collapsed to 0x0 in finally on every exit path, and zero
 * browser persistence or download APIs are ever touched.
 *
 * Pure ESM and zero dependencies.
 */

const ALLOWED_CONTENT_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const JPEG_DATA_URL_PREFIX = 'data:image/jpeg;base64,';

function collapseCanvas(canvas) {
    if (!canvas) return;
    try {
        canvas.width = 0;
        canvas.height = 0;
    } catch (_err) {
        // Already detached or released.
    }
}

function wipeBuffer(buffer) {
    if (!buffer || typeof buffer.fill !== 'function') return;
    try {
        buffer.fill(0);
    } catch (_err) {
        // Detached buffer is already gone.
    }
}

function computeTargetSize(width, height, maxDim) {
    const limit = Number.isFinite(maxDim) && maxDim > 0 ? maxDim : 1400;
    const longest = Math.max(width, height);
    if (longest <= limit) return { width, height };
    const scale = limit / longest;
    return {
        width: Math.max(1, Math.round(width * scale)),
        height: Math.max(1, Math.round(height * scale)),
    };
}

function makeImageData(ctx, rgbaCopy, width, height) {
    if (typeof ImageData === 'function') {
        return new ImageData(rgbaCopy, width, height);
    }
    if (ctx && typeof ctx.createImageData === 'function') {
        const img = ctx.createImageData(width, height);
        if (img && img.data && typeof img.data.set === 'function') {
            img.data.set(rgbaCopy);
        }
        return img;
    }
    return { data: rgbaCopy, width, height };
}

function extractJpegBase64(canvas, quality) {
    if (!canvas || typeof canvas.toDataURL !== 'function') return null;
    const q = Number.isFinite(quality) && quality > 0 && quality <= 1 ? quality : 0.82;
    const rawUrl = canvas.toDataURL('image/jpeg', q);
    if (typeof rawUrl !== 'string' || !rawUrl.startsWith(JPEG_DATA_URL_PREFIX)) return null;
    const base64 = rawUrl.slice(JPEG_DATA_URL_PREFIX.length).trim();
    return base64 || null;
}

/**
 * Encode an in-memory RGBA crop (`{ data, width, height }`) to a scaled JPEG
 * base64 payload, collapsing all temporary canvases in finally.
 *
 * @param {{ data: Uint8ClampedArray, width: number, height: number }} crop
 * @param {{ maxDim?: number, quality?: number }} [options]
 * @returns {{ data: string, contentType: 'image/jpeg', width: number, height: number } | null}
 */
export function encodeEphemeralIdCrop(crop, options = {}) {
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') return null;
    if (!crop || !crop.data) return null;
    const width = Number(crop.width);
    const height = Number(crop.height);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
    const expectedLen = width * height * 4;
    if (!ArrayBuffer.isView(crop.data) || crop.data.length < expectedLen) return null;

    const { maxDim = 1400, quality = 0.82 } = options || {};
    const target = computeTargetSize(width, height, maxDim);

    let srcCanvas = null;
    let outCanvas = null;
    let rgbaCopy = null;

    try {
        srcCanvas = document.createElement('canvas');
        srcCanvas.width = width;
        srcCanvas.height = height;
        const srcCtx = srcCanvas.getContext && srcCanvas.getContext('2d');
        if (!srcCtx || typeof srcCtx.putImageData !== 'function') return null;

        rgbaCopy = new Uint8ClampedArray(crop.data.buffer, crop.data.byteOffset, expectedLen).slice();
        const imageData = makeImageData(srcCtx, rgbaCopy, width, height);
        srcCtx.putImageData(imageData, 0, 0);

        let encodeTarget = srcCanvas;
        if (target.width !== width || target.height !== height) {
            outCanvas = document.createElement('canvas');
            outCanvas.width = target.width;
            outCanvas.height = target.height;
            const outCtx = outCanvas.getContext && outCanvas.getContext('2d');
            if (!outCtx || typeof outCtx.drawImage !== 'function') return null;
            outCtx.drawImage(srcCanvas, 0, 0, target.width, target.height);
            encodeTarget = outCanvas;
        }

        const base64 = extractJpegBase64(encodeTarget, quality);
        if (!base64) return null;

        return {
            data: base64,
            contentType: 'image/jpeg',
            width: target.width,
            height: target.height,
        };
    } catch (_err) {
        return null;
    } finally {
        wipeBuffer(rgbaCopy);
        collapseCanvas(outCanvas);
        collapseCanvas(srcCanvas);
    }
}

/**
 * Encode an existing canvas (such as an M280v2 flatbed crop) into a scaled
 * JPEG base64 payload, collapsing the temporary output canvas in finally.
 *
 * @param {HTMLCanvasElement} sourceCanvas
 * @param {{ maxDim?: number, quality?: number }} [options]
 * @returns {{ data: string, contentType: 'image/jpeg', width: number, height: number } | null}
 */
export function encodeEphemeralIdCanvas(sourceCanvas, options = {}) {
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') return null;
    if (!sourceCanvas) return null;
    const width = Number(sourceCanvas.width);
    const height = Number(sourceCanvas.height);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;

    const { maxDim = 1400, quality = 0.82 } = options || {};
    const target = computeTargetSize(width, height, maxDim);

    let outCanvas = null;
    try {
        outCanvas = document.createElement('canvas');
        outCanvas.width = target.width;
        outCanvas.height = target.height;
        const outCtx = outCanvas.getContext && outCanvas.getContext('2d');
        if (!outCtx || typeof outCtx.drawImage !== 'function') return null;
        outCtx.drawImage(sourceCanvas, 0, 0, target.width, target.height);

        const base64 = extractJpegBase64(outCanvas, quality);
        if (!base64) return null;

        return {
            data: base64,
            contentType: 'image/jpeg',
            width: target.width,
            height: target.height,
        };
    } catch (_err) {
        return null;
    } finally {
        collapseCanvas(outCanvas);
    }
}

/**
 * Crop the standard US Driver's License portrait headshot region from a
 * rectified front ID canvas or RGBA crop (`{ data, width, height }`) and
 * encode it as a compact JPEG data URL (`data:image/jpeg;base64,...`) fit
 * within 320x320 max at quality 0.84. Collapses every temporary canvas and
 * wipes copied pixel buffers in finally.
 *
 * @param {HTMLCanvasElement | { data: Uint8ClampedArray, width: number, height: number }} sourceCanvas
 * @param {{ xRatio?: number, yRatio?: number, wRatio?: number, hRatio?: number, maxDim?: number, quality?: number }} [opts]
 * @returns {string | null}
 */
export function encodeIdPortraitPhoto(sourceCanvas, opts = {}) {
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') return null;
    if (!sourceCanvas) return null;
    const width = Number(sourceCanvas.width);
    const height = Number(sourceCanvas.height);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 16 || height < 16) return null;

    const {
        xRatio = 0.03,
        yRatio = 0.16,
        wRatio = 0.30,
        hRatio = 0.66,
        maxDim = 320,
        quality = 0.84,
    } = opts || {};

    const sx = Math.max(0, Math.min(width - 1, Math.round(width * xRatio)));
    const sy = Math.max(0, Math.min(height - 1, Math.round(height * yRatio)));
    const cw = Math.max(1, Math.min(width - sx, Math.round(width * wRatio)));
    const ch = Math.max(1, Math.min(height - sy, Math.round(height * hRatio)));
    const target = computeTargetSize(cw, ch, maxDim);

    let srcCanvas = null;
    let outCanvas = null;
    let rgbaCopy = null;

    try {
        let drawSource = sourceCanvas;
        if (sourceCanvas.data && ArrayBuffer.isView(sourceCanvas.data)) {
            const expectedLen = width * height * 4;
            if (sourceCanvas.data.length < expectedLen) return null;
            srcCanvas = document.createElement('canvas');
            srcCanvas.width = width;
            srcCanvas.height = height;
            const srcCtx = srcCanvas.getContext && srcCanvas.getContext('2d');
            if (!srcCtx || typeof srcCtx.putImageData !== 'function') return null;
            rgbaCopy = new Uint8ClampedArray(sourceCanvas.data.buffer, sourceCanvas.data.byteOffset, expectedLen).slice();
            const imageData = makeImageData(srcCtx, rgbaCopy, width, height);
            srcCtx.putImageData(imageData, 0, 0);
            drawSource = srcCanvas;
        }

        outCanvas = document.createElement('canvas');
        outCanvas.width = target.width;
        outCanvas.height = target.height;
        const outCtx = outCanvas.getContext && outCanvas.getContext('2d');
        if (!outCtx || typeof outCtx.drawImage !== 'function') return null;
        outCtx.imageSmoothingEnabled = true;
        outCtx.imageSmoothingQuality = 'high';
        outCtx.drawImage(drawSource, sx, sy, cw, ch, 0, 0, target.width, target.height);

        const base64 = extractJpegBase64(outCanvas, quality);
        if (!base64) return null;
        return `${JPEG_DATA_URL_PREFIX}${base64}`;
    } catch (_err) {
        return null;
    } finally {
        wipeBuffer(rgbaCopy);
        collapseCanvas(outCanvas);
        collapseCanvas(srcCanvas);
    }
}

/**
 * Validate an encoded ID image payload shape before handing it off.
 *
 * @param {*} img
 * @returns {boolean}
 */
export function isValidIdImagePayload(img) {
    if (!img || typeof img !== 'object') return false;
    if (typeof img.data !== 'string' || !img.data.trim()) return false;
    return ALLOWED_CONTENT_TYPES.has(img.contentType);
}
