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

const BASELINE_PORTRAIT_BOX = Object.freeze({
    xRatio: 0.03,
    yRatio: 0.16,
    wRatio: 0.30,
    hRatio: 0.66,
});

const PORTRAIT_SEARCH_ROIS = Object.freeze({
    default: Object.freeze({ xRatio: 0.01, yRatio: 0.10, wRatio: 0.42, hRatio: 0.80 }),
    passport: Object.freeze({ xRatio: 0.02, yRatio: 0.14, wRatio: 0.38, hRatio: 0.64 }),
    military_id: Object.freeze({ xRatio: 0.02, yRatio: 0.12, wRatio: 0.44, hRatio: 0.78 }),
    id_card: Object.freeze({ xRatio: 0.02, yRatio: 0.12, wRatio: 0.40, hRatio: 0.78 }),
});

const PORTRAIT_ANALYSIS_GRID_DIM = 64;

function clampUnit(value) {
    if (!Number.isFinite(value)) return 0;
    return Math.max(0, Math.min(1, value));
}

function resolvePortraitSearchRoi(idType) {
    const key = typeof idType === 'string' ? idType.trim().toLowerCase() : '';
    if (key === 'passport') return PORTRAIT_SEARCH_ROIS.passport;
    if (key === 'military_id') return PORTRAIT_SEARCH_ROIS.military_id;
    if (key === 'id_card') return PORTRAIT_SEARCH_ROIS.id_card;
    return PORTRAIT_SEARCH_ROIS.default;
}

function expandFaceBoxToPortrait(fx0, fy0, fx1, fy1, cardW, cardH, mode = 'face') {
    const faceW = Math.max(1, fx1 - fx0);
    const faceH = Math.max(1, fy1 - fy0);
    const cx = (fx0 + fx1) / 2;

    const minCropH = cardH * 0.36;
    const maxCropH = cardH * 0.86;
    const isWholeBust = mode === 'contrast';

    let cropH = isWholeBust
        ? faceH * 1.24
        : faceH * 2.22; // ~0.50 headroom above forehead + 1.0 face + ~0.72 shoulders below chin
    cropH = Math.max(minCropH, Math.min(maxCropH, cropH));

    // Target classic 3:4 portrait aspect ratio while ensuring full face width fits comfortably
    let cropW = isWholeBust
        ? Math.max(cropH * 0.75, faceW * 1.20)
        : Math.max(cropH * 0.75, faceW * 1.85);

    if (cropW > cropH * 0.85) {
        cropH = Math.min(maxCropH, cropW / 0.75);
        cropW = Math.min(cardW * 0.55, cropH * 0.78);
    }

    cropW = Math.max(1, Math.min(cardW, cropW));
    cropH = Math.max(1, Math.min(cardH, cropH));

    // Place face center horizontally dead-center and place top padding (headroom)
    // slightly tighter than bottom padding (shoulders).
    const topFraction = isWholeBust ? 0.45 : 0.41;
    const cropX = Math.max(0, Math.min(cardW - cropW, cx - cropW / 2));
    const cropY = Math.max(0, Math.min(cardH - cropH, fy0 - (cropH - faceH) * topFraction));

    const xRatio = clampUnit(cropX / cardW);
    const yRatio = clampUnit(cropY / cardH);
    const wRatio = clampUnit(Math.min(1 - xRatio, cropW / cardW));
    const hRatio = clampUnit(Math.min(1 - yRatio, cropH / cardH));

    if (wRatio <= 0.05 || hRatio <= 0.05) {
        return { ...BASELINE_PORTRAIT_BOX };
    }
    return { xRatio, yRatio, wRatio, hRatio };
}

function percentileIndexFromHist(hist, total, pct) {
    const target = Math.max(1, Math.round(total * pct));
    let acc = 0;
    for (let i = 0; i < hist.length; i += 1) {
        acc += hist[i];
        if (acc >= target) return i;
    }
    return hist.length - 1;
}

/**
 * Locate a balanced head-and-shoulders portrait crop box on a rectified ID
 * card or passport bio-data page.
 *
 * Accepts `{ rgba, width, height }`, `{ data, width, height }`, or an
 * HTMLCanvasElement exposing `getContext('2d')`. Honors a precomputed
 * `opts.faceBox` (pixel `{ x, y, width, height }` from browser FaceDetector or
 * normalized `{ xRatio, yRatio, wRatio, hRatio }`) when supplied.
 *
 * Downsamples the document-type-aware portrait search ROI onto a 64x64 grid,
 * locates face pixels via inclusive YCbCr skin chrominance (`Cb in [77, 127]`,
 * `Cr in [133, 173]`) with a foreground-vs-border contrast fallback for
 * grayscale / monochrome IDs, and expands to a ~3:4 head-and-shoulders crop
 * clamped to card bounds. Falls back to `{ xRatio: 0.03, yRatio: 0.16,
 * wRatio: 0.30, hRatio: 0.66 }` when face support is below threshold.
 *
 * @param {HTMLCanvasElement | { rgba?: Uint8ClampedArray | Uint8Array, data?: Uint8ClampedArray | Uint8Array, width: number, height: number }} input
 * @param {{ idType?: string, faceBox?: { x?: number, y?: number, width?: number, height?: number, xRatio?: number, yRatio?: number, wRatio?: number, hRatio?: number } }} [opts]
 * @returns {{ xRatio: number, yRatio: number, wRatio: number, hRatio: number }}
 */
export function locatePortraitFaceBox(input, opts = {}) {
    if (!input || typeof input !== 'object') return { ...BASELINE_PORTRAIT_BOX };
    const fullW = Number(input.width);
    const fullH = Number(input.height);
    if (!Number.isFinite(fullW) || !Number.isFinite(fullH) || fullW < 16 || fullH < 16) {
        return { ...BASELINE_PORTRAIT_BOX };
    }

    const rawOpts = opts || {};

    // 1. Honor precomputed browser FaceDetector / caller faceBox directly.
    const fb = rawOpts.faceBox;
    if (fb && typeof fb === 'object') {
        if (
            Number.isFinite(fb.x) && Number.isFinite(fb.y)
            && Number.isFinite(fb.width) && Number.isFinite(fb.height)
            && fb.width > 0 && fb.height > 0
        ) {
            const fx0 = Math.max(0, Math.min(fullW - 1, fb.x));
            const fy0 = Math.max(0, Math.min(fullH - 1, fb.y));
            const fx1 = Math.max(fx0 + 1, Math.min(fullW, fb.x + fb.width));
            const fy1 = Math.max(fy0 + 1, Math.min(fullH, fb.y + fb.height));
            return expandFaceBoxToPortrait(fx0, fy0, fx1, fy1, fullW, fullH, 'face');
        }
        if (
            Number.isFinite(fb.xRatio) && Number.isFinite(fb.yRatio)
            && Number.isFinite(fb.wRatio) && Number.isFinite(fb.hRatio)
            && fb.wRatio > 0 && fb.hRatio > 0
        ) {
            const fx0 = clampUnit(fb.xRatio) * fullW;
            const fy0 = clampUnit(fb.yRatio) * fullH;
            const fx1 = Math.min(fullW, fx0 + clampUnit(fb.wRatio) * fullW);
            const fy1 = Math.min(fullH, fy0 + clampUnit(fb.hRatio) * fullH);
            if (fx1 > fx0 && fy1 > fy0) {
                return expandFaceBoxToPortrait(fx0, fy0, fx1, fy1, fullW, fullH, 'face');
            }
        }
    }

    const roi = resolvePortraitSearchRoi(rawOpts.idType);
    const roiX = Math.max(0, Math.min(fullW - 1, Math.round(fullW * roi.xRatio)));
    const roiY = Math.max(0, Math.min(fullH - 1, Math.round(fullH * roi.yRatio)));
    const roiW = Math.max(1, Math.min(fullW - roiX, Math.round(fullW * roi.wRatio)));
    const roiH = Math.max(1, Math.min(fullH - roiY, Math.round(fullH * roi.hRatio)));

    let pixels = null;
    let stride = roiW;
    let startX = 0;
    let startY = 0;
    let ownedPixelBuffer = null;
    let gridR = null;
    let gridG = null;
    let gridB = null;
    let gridLuma = null;
    let skinXHist = null;
    let skinYHist = null;
    let contrastXHist = null;
    let contrastYHist = null;

    try {
        const directBuf = ArrayBuffer.isView(input.rgba)
            ? input.rgba
            : ArrayBuffer.isView(input.data)
                ? input.data
                : null;

        if (directBuf) {
            const expectedLen = fullW * fullH * 4;
            if (directBuf.length < expectedLen) return { ...BASELINE_PORTRAIT_BOX };
            pixels = directBuf;
            stride = fullW;
            startX = roiX;
            startY = roiY;
        } else if (typeof input.getContext === 'function') {
            const ctx = input.getContext('2d');
            if (!ctx || typeof ctx.getImageData !== 'function') return { ...BASELINE_PORTRAIT_BOX };
            const imgData = ctx.getImageData(roiX, roiY, roiW, roiH);
            if (!imgData || !imgData.data || imgData.data.length < roiW * roiH * 4) {
                return { ...BASELINE_PORTRAIT_BOX };
            }
            pixels = imgData.data;
            ownedPixelBuffer = imgData.data;
            stride = roiW;
            startX = 0;
            startY = 0;
        } else {
            return { ...BASELINE_PORTRAIT_BOX };
        }

        const gridW = Math.min(roiW, PORTRAIT_ANALYSIS_GRID_DIM);
        const gridH = Math.min(roiH, PORTRAIT_ANALYSIS_GRID_DIM);
        const gridCount = gridW * gridH;
        if (gridCount < 16) return { ...BASELINE_PORTRAIT_BOX };

        gridR = new Uint8Array(gridCount);
        gridG = new Uint8Array(gridCount);
        gridB = new Uint8Array(gridCount);
        gridLuma = new Float32Array(gridCount);
        skinXHist = new Uint16Array(gridW);
        skinYHist = new Uint16Array(gridH);

        let skinCount = 0;
        let skinSumX = 0;
        let skinSumY = 0;

        for (let gy = 0; gy < gridH; gy += 1) {
            const srcY = gridH === roiH ? gy : Math.min(roiH - 1, Math.floor(((gy + 0.5) * roiH) / gridH));
            const rowBase = (startY + srcY) * stride + startX;
            const outRow = gy * gridW;
            for (let gx = 0; gx < gridW; gx += 1) {
                const srcX = gridW === roiW ? gx : Math.min(roiW - 1, Math.floor(((gx + 0.5) * roiW) / gridW));
                const off = (rowBase + srcX) * 4;
                const r = pixels[off];
                const g = pixels[off + 1];
                const b = pixels[off + 2];
                const idx = outRow + gx;
                gridR[idx] = r;
                gridG[idx] = g;
                gridB[idx] = b;

                const yVal = 0.299 * r + 0.587 * g + 0.114 * b;
                gridLuma[idx] = yVal;

                // Inclusive ITU-R BT.601 YCbCr skin chrominance band (Cb in [77, 127], Cr in [133, 173])
                const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
                const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
                if (cb >= 77 && cb <= 127 && cr >= 133 && cr <= 173 && yVal >= 25 && yVal <= 245) {
                    skinCount += 1;
                    skinSumX += gx;
                    skinSumY += gy;
                    skinXHist[gx] += 1;
                    skinYHist[gy] += 1;
                }
            }
        }

        const skinRatio = skinCount / gridCount;
        if (skinCount >= 12 && skinRatio >= 0.025 && skinRatio <= 0.80) {
            const p5X = percentileIndexFromHist(skinXHist, skinCount, 0.05);
            const p95X = percentileIndexFromHist(skinXHist, skinCount, 0.95);
            const p5Y = percentileIndexFromHist(skinYHist, skinCount, 0.05);
            const p95Y = percentileIndexFromHist(skinYHist, skinCount, 0.95);
            const centroidX = skinSumX / skinCount;
            const centroidY = skinSumY / skinCount;
            // Recover full span from 5th..95th percentile extent (immune to stray border flecks)
            const spanX = Math.max(2, (p95X - p5X + 1) * 1.11);
            const spanY = Math.max(2, (p95Y - p5Y + 1) * 1.11);
            const gx0 = Math.max(0, centroidX - spanX / 2);
            const gx1 = Math.min(gridW, centroidX + spanX / 2);
            const gy0 = Math.max(0, centroidY - spanY / 2);
            const gy1 = Math.min(gridH, centroidY + spanY / 2);

            const fx0 = roiX + (gx0 / gridW) * roiW;
            const fx1 = roiX + (gx1 / gridW) * roiW;
            const fy0 = roiY + (gy0 / gridH) * roiH;
            const fy1 = roiY + (gy1 / gridH) * roiH;
            return expandFaceBoxToPortrait(fx0, fy0, fx1, fy1, fullW, fullH, 'face');
        }

        // 2. Grayscale / monochrome fallback: locate subject via foreground-vs-border contrast.
        const borderBand = Math.max(1, Math.min(3, Math.floor(Math.min(gridW, gridH) * 0.06)));
        let bgR = 0;
        let bgG = 0;
        let bgB = 0;
        let bgLuma = 0;
        let bgCount = 0;

        for (let gy = 0; gy < gridH; gy += 1) {
            const isBorderY = gy < borderBand || gy >= gridH - borderBand;
            const outRow = gy * gridW;
            for (let gx = 0; gx < gridW; gx += 1) {
                if (!isBorderY && gx >= borderBand && gx < gridW - borderBand) continue;
                const idx = outRow + gx;
                bgR += gridR[idx];
                bgG += gridG[idx];
                bgB += gridB[idx];
                bgLuma += gridLuma[idx];
                bgCount += 1;
            }
        }
        if (bgCount === 0) return { ...BASELINE_PORTRAIT_BOX };
        bgR /= bgCount;
        bgG /= bgCount;
        bgB /= bgCount;
        bgLuma /= bgCount;

        contrastXHist = new Uint16Array(gridW);
        contrastYHist = new Uint16Array(gridH);
        let contrastCount = 0;
        let contrastSumX = 0;
        let contrastSumY = 0;
        let interiorCount = 0;

        for (let gy = borderBand; gy < gridH - borderBand; gy += 1) {
            const outRow = gy * gridW;
            for (let gx = borderBand; gx < gridW - borderBand; gx += 1) {
                const idx = outRow + gx;
                interiorCount += 1;
                const lumaDiff = Math.abs(gridLuma[idx] - bgLuma);
                const rgbDiff = Math.abs(gridR[idx] - bgR) + Math.abs(gridG[idx] - bgG) + Math.abs(gridB[idx] - bgB);
                if (lumaDiff >= 24 || rgbDiff >= 48) {
                    contrastCount += 1;
                    contrastSumX += gx;
                    contrastSumY += gy;
                    contrastXHist[gx] += 1;
                    contrastYHist[gy] += 1;
                }
            }
        }

        const contrastRatio = interiorCount > 0 ? contrastCount / interiorCount : 0;
        if (contrastCount >= 16 && contrastRatio >= 0.04 && contrastRatio <= 0.80) {
            const p5X = percentileIndexFromHist(contrastXHist, contrastCount, 0.05);
            const p95X = percentileIndexFromHist(contrastXHist, contrastCount, 0.95);
            const p5Y = percentileIndexFromHist(contrastYHist, contrastCount, 0.05);
            const p95Y = percentileIndexFromHist(contrastYHist, contrastCount, 0.95);
            const centroidX = contrastSumX / contrastCount;
            const centroidY = contrastSumY / contrastCount;
            const spanX = Math.max(2, (p95X - p5X + 1) * 1.11);
            const spanY = Math.max(2, (p95Y - p5Y + 1) * 1.11);
            const gx0 = Math.max(0, centroidX - spanX / 2);
            const gx1 = Math.min(gridW, centroidX + spanX / 2);
            const gy0 = Math.max(0, centroidY - spanY / 2);
            const gy1 = Math.min(gridH, centroidY + spanY / 2);

            const fx0 = roiX + (gx0 / gridW) * roiW;
            const fx1 = roiX + (gx1 / gridW) * roiW;
            const fy0 = roiY + (gy0 / gridH) * roiH;
            const fy1 = roiY + (gy1 / gridH) * roiH;
            return expandFaceBoxToPortrait(fx0, fy0, fx1, fy1, fullW, fullH, 'contrast');
        }

        return { ...BASELINE_PORTRAIT_BOX };
    } catch (_err) {
        return { ...BASELINE_PORTRAIT_BOX };
    } finally {
        wipeBuffer(ownedPixelBuffer);
        wipeBuffer(gridR);
        wipeBuffer(gridG);
        wipeBuffer(gridB);
        wipeBuffer(gridLuma);
        wipeBuffer(skinXHist);
        wipeBuffer(skinYHist);
        wipeBuffer(contrastXHist);
        wipeBuffer(contrastYHist);
    }
}

/**
 * Apply bounded contrast stretch and gamma auto-leveling to an RGBA portrait
 * buffer without mutating the caller's input buffer.
 *
 * Computes a 256-bin luminance histogram (ignoring a 2% outer border) to find
 * the 2nd/98th percentiles and mean luma. Only adjusts when needed (`span < 210`
 * or `meanLuma < 105` or `meanLuma > 180`), clamping linear gain `<= 1.65` and
 * gamma in `[0.68, 1.35]`, with luma-preserving chroma scaling and soft
 * highlight rolloff above 235.
 *
 * @param {Uint8ClampedArray | Uint8Array} rgba
 * @param {number} width
 * @param {number} height
 * @param {{ maxGain?: number, minGamma?: number, maxGamma?: number }} [opts]
 * @returns {Uint8ClampedArray | null}
 */
export function autoLevelPortraitRgba(rgba, width, height, opts = {}) {
    const w = Number(width);
    const h = Number(height);
    if (!ArrayBuffer.isView(rgba) || !Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
        return null;
    }
    const expectedLen = w * h * 4;
    if (rgba.length < expectedLen) return null;

    const out = new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, expectedLen).slice();
    if (w < 4 || h < 4) return out;

    const rawOpts = opts || {};
    const maxGain = Number.isFinite(rawOpts.maxGain) && rawOpts.maxGain >= 1
        ? Math.min(rawOpts.maxGain, 1.65)
        : 1.65;
    const minGamma = Number.isFinite(rawOpts.minGamma) ? Math.max(0.68, Math.min(1, rawOpts.minGamma)) : 0.68;
    const maxGamma = Number.isFinite(rawOpts.maxGamma) ? Math.min(1.35, Math.max(1, rawOpts.maxGamma)) : 1.35;

    let hist = null;
    let lut = null;

    try {
        hist = new Uint32Array(256);
        const bx = Math.floor(w * 0.02);
        const by = Math.floor(h * 0.02);
        const x0 = bx;
        const x1 = Math.max(x0 + 1, w - bx);
        const y0 = by;
        const y1 = Math.max(y0 + 1, h - by);

        let sampleCount = 0;
        let sumLuma = 0;
        for (let y = y0; y < y1; y += 1) {
            const rowBase = y * w;
            for (let x = x0; x < x1; x += 1) {
                const off = (rowBase + x) * 4;
                const yVal = 0.299 * out[off] + 0.587 * out[off + 1] + 0.114 * out[off + 2];
                const bin = yVal <= 0 ? 0 : yVal >= 255 ? 255 : Math.round(yVal);
                hist[bin] += 1;
                sumLuma += yVal;
                sampleCount += 1;
            }
        }
        if (sampleCount === 0) return out;

        const lowTarget = Math.max(1, Math.floor(sampleCount * 0.02));
        const highTarget = Math.max(1, Math.ceil(sampleCount * 0.98));
        let acc = 0;
        let p2 = 0;
        let p98 = 255;
        let foundLow = false;
        for (let i = 0; i < 256; i += 1) {
            acc += hist[i];
            if (!foundLow && acc >= lowTarget) {
                p2 = i;
                foundLow = true;
            }
            if (acc >= highTarget) {
                p98 = i;
                break;
            }
        }

        const span = p98 - p2;
        const meanLuma = sumLuma / sampleCount;

        // Leave blank / uniform frames and already well-exposed portraits untouched.
        if (span < 8) return out;
        const needsLevel = span < 210 || meanLuma < 105 || meanLuma > 180;
        if (!needsLevel) return out;

        // Bounded linear contrast stretch (gain <= 1.65) anchored smoothly without clipping.
        let gain = 1;
        let offset = p2;
        if (span < 210) {
            const targetLow = 8;
            const targetSpan = 239; // [8..247]
            gain = Math.min(maxGain, Math.max(1, targetSpan / Math.max(1, span)));
            const stretchedSpan = span * gain;
            const slack = Math.max(0, targetSpan - stretchedSpan);
            const headroomWeight = p2 / Math.max(1, p2 + (255 - p98));
            offset = targetLow + slack * headroomWeight;
        }

        const postLinearMean = Math.max(1, Math.min(254, (meanLuma - p2) * gain + offset));

        // Bounded gamma lift / tame in [0.68, 1.35].
        let gamma = 1;
        if (meanLuma < 105 && postLinearMean < 126) {
            const rawGamma = Math.log(126 / 255) / Math.log(Math.max(4, postLinearMean) / 255);
            gamma = Math.max(minGamma, Math.min(1, rawGamma));
        } else if (meanLuma > 180 && postLinearMean > 158) {
            const rawGamma = Math.log(158 / 255) / Math.log(Math.min(250, postLinearMean) / 255);
            gamma = Math.max(1, Math.min(maxGamma, rawGamma));
        }

        // Build 256-entry luminance transfer LUT with soft highlight rolloff above 235.
        lut = new Float32Array(256);
        for (let i = 0; i < 256; i += 1) {
            let yLin = (i - p2) * gain + offset;
            if (yLin < 0) yLin = 0;
            // Preserve highlight headroom before rolloff
            if (yLin > 255) yLin = 255 + (yLin - 255) * 0.5;
            let yOut = gamma === 1
                ? yLin
                : Math.pow(Math.min(1, yLin / 255), gamma) * 255;
            if (yOut > 235) {
                const excess = yOut - 235;
                yOut = 235 + (20 * excess) / (excess + 20);
            }
            lut[i] = Math.max(0, Math.min(255, yOut));
        }

        // Apply LUT with luma-preserving chroma scaling (exact hue preservation, zero cast on grayscale).
        const pixelCount = w * h;
        for (let i = 0; i < pixelCount; i += 1) {
            const off = i * 4;
            const r = out[off];
            const g = out[off + 1];
            const b = out[off + 2];
            const yIn = 0.299 * r + 0.587 * g + 0.114 * b;
            const bin = yIn <= 0 ? 0 : yIn >= 255 ? 255 : Math.round(yIn);
            const yTarget = lut[bin];

            const dr = r - yIn;
            const dg = g - yIn;
            const db = b - yIn;

            let chromaScale = 1;
            if (yIn > 4) {
                chromaScale = Math.sqrt(yTarget / yIn);
                chromaScale = Math.max(0.75, Math.min(1.35, chromaScale));
            }
            // Gently compress chroma in bright highlights above 225 to prevent neon clipping.
            if (yTarget > 225) {
                const hiAtten = Math.max(0.35, 1 - ((yTarget - 225) / 45));
                chromaScale *= hiAtten;
            }

            out[off] = Math.max(0, Math.min(255, Math.round(yTarget + dr * chromaScale)));
            out[off + 1] = Math.max(0, Math.min(255, Math.round(yTarget + dg * chromaScale)));
            out[off + 2] = Math.max(0, Math.min(255, Math.round(yTarget + db * chromaScale)));
        }

        return out;
    } finally {
        wipeBuffer(hist);
        wipeBuffer(lut);
    }
}

/**
 * Crop the ID portrait headshot region from a rectified front ID canvas or
 * RGBA crop (`{ data, width, height }`) with smart face-centering and bounded
 * lighting auto-level (both enabled by default and opt-outtable via `opts`),
 * then encode as a compact JPEG data URL (`data:image/jpeg;base64,...`) fit
 * within 320x320 max at quality 0.84. Collapses every temporary canvas and
 * wipes copied pixel buffers in finally.
 *
 * @param {HTMLCanvasElement | { data: Uint8ClampedArray, width: number, height: number }} sourceCanvas
 * @param {{ xRatio?: number, yRatio?: number, wRatio?: number, hRatio?: number, idType?: string, faceBox?: object, smartCenter?: boolean, autoLevel?: boolean, maxDim?: number, quality?: number }} [opts]
 * @returns {string | null}
 */
export function encodeIdPortraitPhoto(sourceCanvas, opts = {}) {
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') return null;
    if (!sourceCanvas) return null;
    const width = Number(sourceCanvas.width);
    const height = Number(sourceCanvas.height);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 16 || height < 16) return null;

    const rawOpts = opts || {};
    const hasExplicitCrop = (
        Number.isFinite(rawOpts.xRatio)
        || Number.isFinite(rawOpts.yRatio)
        || Number.isFinite(rawOpts.wRatio)
        || Number.isFinite(rawOpts.hRatio)
    );
    const smartCenter = rawOpts.smartCenter !== false && !hasExplicitCrop;
    const autoLevel = rawOpts.autoLevel !== false;

    let cropBox = BASELINE_PORTRAIT_BOX;
    if (hasExplicitCrop) {
        cropBox = {
            xRatio: Number.isFinite(rawOpts.xRatio) ? rawOpts.xRatio : BASELINE_PORTRAIT_BOX.xRatio,
            yRatio: Number.isFinite(rawOpts.yRatio) ? rawOpts.yRatio : BASELINE_PORTRAIT_BOX.yRatio,
            wRatio: Number.isFinite(rawOpts.wRatio) ? rawOpts.wRatio : BASELINE_PORTRAIT_BOX.wRatio,
            hRatio: Number.isFinite(rawOpts.hRatio) ? rawOpts.hRatio : BASELINE_PORTRAIT_BOX.hRatio,
        };
    } else if (smartCenter) {
        cropBox = locatePortraitFaceBox(sourceCanvas, {
            idType: rawOpts.idType,
            faceBox: rawOpts.faceBox,
        });
    }

    const maxDim = rawOpts.maxDim ?? 320;
    const quality = rawOpts.quality ?? 0.84;

    const sx = Math.max(0, Math.min(width - 1, Math.round(width * cropBox.xRatio)));
    const sy = Math.max(0, Math.min(height - 1, Math.round(height * cropBox.yRatio)));
    const cw = Math.max(1, Math.min(width - sx, Math.round(width * cropBox.wRatio)));
    const ch = Math.max(1, Math.min(height - sy, Math.round(height * cropBox.hRatio)));
    const target = computeTargetSize(cw, ch, maxDim);

    let srcCanvas = null;
    let outCanvas = null;
    let rgbaCopy = null;
    let portraitPixels = null;
    let leveledRgba = null;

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

        if (autoLevel && typeof outCtx.getImageData === 'function' && typeof outCtx.putImageData === 'function') {
            const imgData = outCtx.getImageData(0, 0, target.width, target.height);
            if (imgData && imgData.data && imgData.data.length >= target.width * target.height * 4) {
                portraitPixels = imgData.data;
                leveledRgba = autoLevelPortraitRgba(portraitPixels, target.width, target.height);
                if (leveledRgba) {
                    outCtx.putImageData(makeImageData(outCtx, leveledRgba, target.width, target.height), 0, 0);
                }
            }
        }

        const base64 = extractJpegBase64(outCanvas, quality);
        if (!base64) return null;
        return `${JPEG_DATA_URL_PREFIX}${base64}`;
    } catch (_err) {
        return null;
    } finally {
        wipeBuffer(leveledRgba);
        wipeBuffer(portraitPixels);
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
