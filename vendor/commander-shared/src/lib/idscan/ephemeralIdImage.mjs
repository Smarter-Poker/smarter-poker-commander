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
const PNG_DATA_URL_PREFIX = 'data:image/png;base64,';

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

    const rawOpts = opts || {};
    const xRatio = Number.isFinite(rawOpts.xRatio) ? rawOpts.xRatio : 0.03;
    const yRatio = Number.isFinite(rawOpts.yRatio) ? rawOpts.yRatio : 0.16;
    const wRatio = Number.isFinite(rawOpts.wRatio) ? rawOpts.wRatio : 0.30;
    const hRatio = Number.isFinite(rawOpts.hRatio) ? rawOpts.hRatio : 0.66;
    const maxDim = rawOpts.maxDim ?? 320;
    const quality = rawOpts.quality ?? 0.84;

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

const QUALITY_OK = Object.freeze({ ok: true, reason: null, message: '' });
const QUALITY_ANALYSIS_MAX_DIM = 64;
const MIN_WAIVER_INK_PIXELS = 40;

/**
 * Assess portrait headshot pixel quality from either an ImageData-like object
 * (`{ data, width, height }`) or a canvas exposing `getContext('2d')`.
 *
 * Stride-samples the inspected crop onto a fixed max 64x64 analysis grid so
 * sharpness/gradient metrics are scale-invariant across camera and flatbed
 * resolutions while capping temporary RAM at ~16 KB.
 *
 * Optional `opts` (`{ xRatio, yRatio, wRatio, hRatio }`) allows inspecting a
 * sub-region (such as the US DL portrait box) without allocating a temp canvas.
 * Returns `{ ok: true, reason: null, message: '' }` cleanly when no pixel
 * buffer is available (SSR / non-canvas environments).
 *
 * @param {HTMLCanvasElement | { data: Uint8ClampedArray | Uint8Array, width: number, height: number }} input
 * @param {{ xRatio?: number, yRatio?: number, wRatio?: number, hRatio?: number }} [opts]
 * @returns {{ ok: boolean, reason: 'glare' | 'dark' | 'blurry' | null, message: string }}
 */
export function assessPortraitImageQuality(input, opts = {}) {
    if (!input || typeof input !== 'object') return { ...QUALITY_OK };

    const fullW = Number(input.width);
    const fullH = Number(input.height);
    if (!Number.isFinite(fullW) || !Number.isFinite(fullH) || fullW <= 0 || fullH <= 0) {
        return { ...QUALITY_OK };
    }

    const rawOpts = opts || {};
    const xRatio = Number.isFinite(rawOpts.xRatio) ? rawOpts.xRatio : 0;
    const yRatio = Number.isFinite(rawOpts.yRatio) ? rawOpts.yRatio : 0;
    const wRatio = Number.isFinite(rawOpts.wRatio) ? rawOpts.wRatio : 1;
    const hRatio = Number.isFinite(rawOpts.hRatio) ? rawOpts.hRatio : 1;

    const sx = Math.max(0, Math.min(fullW - 1, Math.round(fullW * xRatio)));
    const sy = Math.max(0, Math.min(fullH - 1, Math.round(fullH * yRatio)));
    const cw = Math.max(1, Math.min(fullW - sx, Math.round(fullW * wRatio)));
    const ch = Math.max(1, Math.min(fullH - sy, Math.round(fullH * hRatio)));

    let pixels = null;
    let stride = cw;
    let startX = 0;
    let startY = 0;
    let ownedPixelBuffer = null;
    let luma = null;

    try {
        if (input.data && ArrayBuffer.isView(input.data)) {
            const expectedLen = fullW * fullH * 4;
            if (input.data.length < expectedLen) return { ...QUALITY_OK };
            pixels = input.data;
            stride = fullW;
            startX = sx;
            startY = sy;
        } else if (typeof input.getContext === 'function') {
            const ctx = input.getContext('2d');
            if (!ctx || typeof ctx.getImageData !== 'function') return { ...QUALITY_OK };
            const imgData = ctx.getImageData(sx, sy, cw, ch);
            if (!imgData || !imgData.data || imgData.data.length < cw * ch * 4) return { ...QUALITY_OK };
            pixels = imgData.data;
            ownedPixelBuffer = imgData.data;
            stride = cw;
            startX = 0;
            startY = 0;
        } else {
            return { ...QUALITY_OK };
        }

        const gridW = Math.min(cw, QUALITY_ANALYSIS_MAX_DIM);
        const gridH = Math.min(ch, QUALITY_ANALYSIS_MAX_DIM);
        const gridCount = gridW * gridH;
        if (gridCount <= 0) return { ...QUALITY_OK };

        luma = new Float32Array(gridCount);
        const cx0 = Math.floor(gridW * 0.25);
        const cx1 = Math.max(cx0 + 1, Math.ceil(gridW * 0.75));
        const cy0 = Math.floor(gridH * 0.25);
        const cy1 = Math.max(cy0 + 1, Math.ceil(gridH * 0.75));

        let sumLuma = 0;
        let brightCount = 0;
        let centerCount = 0;
        let centerBrightCount = 0;

        for (let gy = 0; gy < gridH; gy += 1) {
            const srcY = gridH === ch ? gy : Math.min(ch - 1, Math.floor(((gy + 0.5) * ch) / gridH));
            const rowBase = (startY + srcY) * stride + startX;
            const outRow = gy * gridW;
            const inCenterY = gy >= cy0 && gy < cy1;
            for (let gx = 0; gx < gridW; gx += 1) {
                const srcX = gridW === cw ? gx : Math.min(cw - 1, Math.floor(((gx + 0.5) * cw) / gridW));
                const off = (rowBase + srcX) * 4;
                const yVal = 0.299 * pixels[off] + 0.587 * pixels[off + 1] + 0.114 * pixels[off + 2];
                luma[outRow + gx] = yVal;
                sumLuma += yVal;
                const isBright = yVal >= 245;
                if (isBright) brightCount += 1;
                if (inCenterY && gx >= cx0 && gx < cx1) {
                    centerCount += 1;
                    if (isBright) centerBrightCount += 1;
                }
            }
        }

        const meanLuma = sumLuma / gridCount;
        const brightRatio = brightCount / gridCount;
        const centerBrightRatio = centerCount > 0 ? centerBrightCount / centerCount : 0;

        if (meanLuma > 235 || brightRatio > 0.65 || centerBrightRatio > 0.45) {
            return {
                ok: false,
                reason: 'glare',
                message: 'ID Photo Has Heavy Glare - Consider Retaking Live Photo.',
            };
        }

        if (meanLuma < 20) {
            return {
                ok: false,
                reason: 'dark',
                message: 'ID Photo Appears Too Dark Or Blank - Consider Retaking Live Photo.',
            };
        }

        let sumSqDiff = 0;
        for (let i = 0; i < gridCount; i += 1) {
            const d = luma[i] - meanLuma;
            sumSqDiff += d * d;
        }
        const stdDev = Math.sqrt(sumSqDiff / gridCount);

        let gradSum = 0;
        let gradCount = 0;
        for (let y = 0; y < gridH; y += 1) {
            const row = y * gridW;
            for (let x = 0; x < gridW; x += 1) {
                const cur = luma[row + x];
                if (x + 1 < gridW) {
                    gradSum += Math.abs(luma[row + x + 1] - cur);
                    gradCount += 1;
                }
                if (y + 1 < gridH) {
                    gradSum += Math.abs(luma[row + gridW + x] - cur);
                    gradCount += 1;
                }
            }
        }
        const meanGrad = gradCount > 0 ? gradSum / gradCount : 0;

        if (stdDev < 12 || meanGrad < 3.5) {
            return {
                ok: false,
                reason: 'blurry',
                message: 'ID Photo Looks Blurry Or Low Contrast - Consider Retaking Live Photo.',
            };
        }

        return { ...QUALITY_OK };
    } catch (_err) {
        return { ...QUALITY_OK };
    } finally {
        wipeBuffer(luma);
        wipeBuffer(ownedPixelBuffer);
    }
}

/**
 * Encode a drawn club-waiver signature canvas into a PNG data URL payload,
 * returning `null` if the canvas is blank/empty or only has a stray tap dot
 * (< 40 inked pixels). Optionally clears or collapses the source canvas
 * cleanly in `finally`.
 *
 * @param {HTMLCanvasElement} canvas
 * @param {{ clear?: boolean, collapse?: boolean }} [options]
 * @returns {{ data: string, contentType: 'image/png' } | null}
 */
export function encodeWaiverSignatureCanvas(canvas, options = {}) {
    if (!canvas || typeof canvas !== 'object') return null;
    const width = Number(canvas.width);
    const height = Number(canvas.height);
    const { clear = false, collapse = false } = options || {};

    let ctx = null;
    let ownedPixels = null;

    try {
        if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
            return null;
        }
        if (typeof canvas.toDataURL !== 'function') return null;

        ctx = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
        if (ctx && typeof ctx.getImageData === 'function') {
            const imgData = ctx.getImageData(0, 0, width, height);
            if (!imgData || !imgData.data || imgData.data.length < width * height * 4) return null;
            const d = imgData.data;
            ownedPixels = d;
            const r0 = d[0];
            const g0 = d[1];
            const b0 = d[2];
            const a0 = d[3];
            const transparentBg = a0 <= 10;
            let inkCount = 0;
            const total = width * height * 4;
            for (let i = 0; i < total; i += 4) {
                if (transparentBg) {
                    if (d[i + 3] > 10) {
                        inkCount += 1;
                        if (inkCount >= MIN_WAIVER_INK_PIXELS) break;
                    }
                } else {
                    const diff = Math.abs(d[i] - r0) + Math.abs(d[i + 1] - g0) + Math.abs(d[i + 2] - b0);
                    if (diff > 30 || Math.abs(d[i + 3] - a0) > 10) {
                        inkCount += 1;
                        if (inkCount >= MIN_WAIVER_INK_PIXELS) break;
                    }
                }
            }
            if (inkCount < MIN_WAIVER_INK_PIXELS) return null;
        }

        const rawUrl = canvas.toDataURL('image/png');
        if (typeof rawUrl !== 'string' || !rawUrl.startsWith(PNG_DATA_URL_PREFIX)) return null;
        const body = rawUrl.slice(PNG_DATA_URL_PREFIX.length).trim();
        if (!body) return null;

        return {
            data: rawUrl,
            contentType: 'image/png',
        };
    } catch (_err) {
        return null;
    } finally {
        wipeBuffer(ownedPixels);
        if (collapse) {
            collapseCanvas(canvas);
        } else if (clear && ctx && typeof ctx.clearRect === 'function' && width > 0 && height > 0) {
            try { ctx.clearRect(0, 0, width, height); } catch (_e) { /* ignore */ }
        }
    }
}
