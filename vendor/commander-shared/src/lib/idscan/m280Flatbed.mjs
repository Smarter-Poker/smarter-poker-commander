/**
 * E-SEEK M280 / M280v2 FLATBED ID IMAGER — WEBUSB BRIDGE
 *
 * Drives the E-Seek M280 (Cypress FX2 0x28A6:0x0280) and M280v2 (Cypress FX3
 * 0x28A6:0x0282) scratch-resistant glass flatbed camera directly from Chrome /
 * Edge via WebUSB with zero companion software or macOS/Windows drivers.
 *
 * Protocol source: E-Seek M280 Command & Status Datasheet V2 and M280 Sample
 * App (V3.40.00):
 *   - Interface 0 (Vendor Specific 0xFF), Bulk IN Endpoint 0x86 (ep 6)
 *   - Control IN  0xEE (20 bytes): calibration crop rect, RGB format, tilt angle
 *   - Control OUT 0xE1: initialize camera module
 *   - Control IN  0xEA (2 bytes LE): 16-bit status (bit 3 = Capture Button, bit 4 = CamInit)
 *   - Control OUT 0xDA: start 1024x768 flatbed image capture
 *   - Bulk IN ep 6: 1024x768x2 big-endian RGB565 (or x3 RGB888) raw image frame
 *
 * Privacy contract: captured pixel buffers and canvases live strictly in tab
 * memory for the duration of local PDF417 / face OCR decoding and are wiped
 * immediately in `finally`. Zero images are ever uploaded or saved.
 *
 * Pure ESM and zero external dependencies.
 */

import { parseMrz } from './mrz.mjs';
import { assessPortraitImageQuality } from './ephemeralIdImage.mjs';

export const M280_USB_VENDOR_ID = 0x28A6;
export const M280_USB_PRODUCT_IDS = Object.freeze([0x0282, 0x0280]);
export const M280_USB_FILTERS = Object.freeze([
    { vendorId: 0x28A6, productId: 0x0282 },
    { vendorId: 0x28A6, productId: 0x0280 },
]);

export const M280_BULK_IN_ENDPOINT = 6; // Endpoint address 0x86 (IN, endpoint 6)
export const M280_RAW_WIDTH = 1024;
export const M280_RAW_HEIGHT = 768;
export const M280_CHUNK_BYTES = 512 * 24; // 12288 bytes per USB bulk transfer

export const M280_COMMANDS = Object.freeze({
    START_CAPTURE: 0xDA,
    SET_BACKLIGHT: 0xDD,
    SET_ILLUMIN: 0xE0,
    INIT_CAMERA: 0xE1,
    GET_STATE: 0xEA,
    GET_SYSINFO: 0xEB,
    GET_IMGINFO: 0xEE,
});

export const M280_STATUS_BITS = Object.freeze({
    READY_LED: 1 << 0,
    BUSY_LED: 1 << 1,
    CARD_DET: 1 << 2,
    CAPTURE_BUTTON: 1 << 3,
    CAM_INIT: 1 << 4,
    SYS_BUSY: 1 << 5,
    ENGINE_ERR: 1 << 7,
    EEPROM_ERR: 1 << 8,
    FPGA_ERR: 1 << 9,
    IMAGE_ERR: 1 << 10,
});

export const DEFAULT_M280_IMAGE_INFO = Object.freeze({
    datumX: 66,
    datumY: 102,
    cropWidth: 892,
    cropHeight: 564,
    rgbFormat: 1, // 1 = RGB565, 0 = RGB888
    angleByte: 127,
    angleDeg: 0,
    dpi: 272,
});

/** True when this browser exposes the WebUSB API (Chrome / Edge desktop). */
export function isWebUsbSupported(nav = typeof navigator !== 'undefined' ? navigator : null) {
    return Boolean(
        nav
        && nav.usb
        && typeof nav.usb.requestDevice === 'function'
        && typeof nav.usb.getDevices === 'function'
    );
}

/** Identify a WebUSB M280 device. */
export function describeFlatbedDevice(device) {
    const vid = device && typeof device.vendorId === 'number' ? device.vendorId : null;
    const pid = device && typeof device.productId === 'number' ? device.productId : null;
    if (vid === M280_USB_VENDOR_ID && pid === 0x0282) {
        return { label: 'E-Seek M280v2 Flatbed', usbVendorId: vid, usbProductId: pid, known: true };
    }
    if (vid === M280_USB_VENDOR_ID && pid === 0x0280) {
        return { label: 'E-Seek M280 Flatbed', usbVendorId: vid, usbProductId: pid, known: true };
    }
    return {
        label: (device && device.productName) ? String(device.productName) : 'USB Flatbed ID Scanner',
        usbVendorId: vid,
        usbProductId: pid,
        known: false,
    };
}

/** Translate WebUSB errors into plain-English guidance for desk staff. */
export function classifyFlatbedError(err) {
    const name = err && err.name ? String(err.name) : '';
    const msg = err && err.message ? String(err.message) : '';

    if (name === 'NotFoundError') {
        return { cancelled: true, message: '' };
    }
    if (name === 'SecurityError' || /permissions policy|access denied/i.test(msg)) {
        return {
            cancelled: false,
            message: 'USB Flatbed Access Is Blocked On This Page. Open Club Commander Over HTTPS In Chrome Or Edge.',
        };
    }
    if (name === 'InvalidStateError' || name === 'NetworkError' || /claim|already open|busy|in use|disconnected/i.test(msg)) {
        return {
            cancelled: false,
            message: 'Flatbed Scanner Is Busy Or Disconnected. Close Any Other Tab Or App Using The M280 And Try Again.',
        };
    }
    return {
        cancelled: false,
        message: 'Could Not Connect To The M280 Flatbed Scanner. Unplug And Replug The USB Cable, Then Try Again.',
    };
}

/** Parse 2-byte little-endian M280 CMD_GET_STATE (0xEA) status bitmask. */
export function parseM280Status(bytes) {
    const view = bytes instanceof DataView
        ? bytes
        : ArrayBuffer.isView(bytes)
            ? new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
            : null;
    const raw = view && view.byteLength >= 2 ? view.getUint16(0, true) : 0;
    return {
        raw,
        readyLed: Boolean(raw & M280_STATUS_BITS.READY_LED),
        busyLed: Boolean(raw & M280_STATUS_BITS.BUSY_LED),
        cardDetected: Boolean(raw & M280_STATUS_BITS.CARD_DET),
        captureButtonPressed: Boolean(raw & M280_STATUS_BITS.CAPTURE_BUTTON),
        cameraInitialized: Boolean(raw & M280_STATUS_BITS.CAM_INIT),
        systemBusy: Boolean(raw & M280_STATUS_BITS.SYS_BUSY),
        hasError: Boolean(
            raw & (
                M280_STATUS_BITS.ENGINE_ERR
                | M280_STATUS_BITS.EEPROM_ERR
                | M280_STATUS_BITS.FPGA_ERR
                | M280_STATUS_BITS.IMAGE_ERR
            )
        ),
    };
}

/** Parse 20-byte big-endian M280 CMD_GET_IMGINFO (0xEE) calibration packet. */
export function parseM280ImageInfo(bytes) {
    const view = bytes instanceof DataView
        ? bytes
        : ArrayBuffer.isView(bytes)
            ? new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
            : null;
    if (!view || view.byteLength < 14) {
        return { ...DEFAULT_M280_IMAGE_INFO };
    }
    const datumX = view.getUint16(0, false);
    const datumY = view.getUint16(2, false);
    const cropWidth = view.getUint16(4, false);
    const cropHeight = view.getUint16(6, false);
    const rgbFormat = view.getUint8(12) === 0 ? 0 : 1;
    const angleByte = view.getUint8(13);
    const dpi = view.byteLength >= 16 ? view.getUint16(14, false) : 272;

    const validRect = (
        cropWidth >= 200
        && cropHeight >= 150
        && datumX + cropWidth <= M280_RAW_WIDTH
        && datumY + cropHeight <= M280_RAW_HEIGHT
    );
    const safeAngleByte = angleByte === 0 ? 127 : angleByte;
    const angleDeg = safeAngleByte === 127 ? 0 : Number(((safeAngleByte - 127) * 0.1).toFixed(2));

    return {
        datumX: validRect ? datumX : DEFAULT_M280_IMAGE_INFO.datumX,
        datumY: validRect ? datumY : DEFAULT_M280_IMAGE_INFO.datumY,
        cropWidth: validRect ? cropWidth : DEFAULT_M280_IMAGE_INFO.cropWidth,
        cropHeight: validRect ? cropHeight : DEFAULT_M280_IMAGE_INFO.cropHeight,
        rgbFormat,
        angleByte: safeAngleByte,
        angleDeg,
        dpi: dpi > 50 && dpi < 2000 ? dpi : 272,
    };
}

/**
 * Decode M280 raw flatbed frame bytes into browser RGBA8888 ImageData bytes.
 *
 * M280v2 transmits 16-bit big-endian RGB565 (rgbFormat=1), confirmed against
 * E-Seek's M280 SampleApp CreateBitmap byte-swap loop.
 */
export function decodeM280PixelsToRgba(rawBytes, width = M280_RAW_WIDTH, height = M280_RAW_HEIGHT, rgbFormat = 1) {
    const src = rawBytes instanceof Uint8Array
        ? rawBytes
        : new Uint8Array(rawBytes.buffer, rawBytes.byteOffset || 0, rawBytes.byteLength);
    const pixelCount = width * height;
    const rgba = new Uint8ClampedArray(pixelCount * 4);

    if (rgbFormat === 0) {
        const maxPx = Math.min(pixelCount, Math.floor(src.length / 3));
        for (let i = 0; i < maxPx; i += 1) {
            const si = i * 3;
            const di = i * 4;
            rgba[di] = src[si];
            rgba[di + 1] = src[si + 1];
            rgba[di + 2] = src[si + 2];
            rgba[di + 3] = 255;
        }
        return rgba;
    }

    const maxPx = Math.min(pixelCount, Math.floor(src.length / 2));
    for (let i = 0; i < maxPx; i += 1) {
        const si = i * 2;
        const px = (src[si] << 8) | src[si + 1];
        const r5 = (px >> 11) & 0x1F;
        const g6 = (px >> 5) & 0x3F;
        const b5 = px & 0x1F;
        const di = i * 4;
        rgba[di] = (r5 << 3) | (r5 >> 2);
        rgba[di + 1] = (g6 << 2) | (g6 >> 4);
        rgba[di + 2] = (b5 << 3) | (b5 >> 2);
        rgba[di + 3] = 255;
    }
    return rgba;
}

/**
 * Paint a decoded M280 flatbed RGBA frame onto cropped + 180-degree canvases
 * for local PDF417 and OCR decoding. Caller MUST call `dispose()` in finally.
 */
export function renderM280FrameToCanvases(rgba, width, height, info = DEFAULT_M280_IMAGE_INFO) {
    if (typeof document === 'undefined') return null;

    let fullCanvas = null;
    let croppedCanvas = null;
    let rotated180Canvas = null;
    const rgbaCopy = new Uint8ClampedArray(rgba);

    try {
        fullCanvas = document.createElement('canvas');
        fullCanvas.width = width;
        fullCanvas.height = height;
        const fullCtx = fullCanvas.getContext('2d');
        const imgData = new ImageData(rgbaCopy, width, height);
        fullCtx.putImageData(imgData, 0, 0);
        // Zero the intermediate RGBA buffer once painted to fullCanvas, while
        // keeping the rendered canvases intact until the caller calls dispose().
        try { rgbaCopy.fill(0); } catch (_err) { /* ignore */ }
        try { if (rgba && typeof rgba.fill === 'function') rgba.fill(0); } catch (_err) { /* ignore */ }

        const cropW = info.cropWidth || DEFAULT_M280_IMAGE_INFO.cropWidth;
        const cropH = info.cropHeight || DEFAULT_M280_IMAGE_INFO.cropHeight;
        const sx = info.datumX ?? DEFAULT_M280_IMAGE_INFO.datumX;
        const sy = info.datumY ?? DEFAULT_M280_IMAGE_INFO.datumY;
        const angleRad = ((info.angleDeg || 0) * Math.PI) / 180;

        croppedCanvas = document.createElement('canvas');
        croppedCanvas.width = cropW;
        croppedCanvas.height = cropH;
        const cropCtx = croppedCanvas.getContext('2d');
        cropCtx.fillStyle = '#FFFFFF';
        cropCtx.fillRect(0, 0, cropW, cropH);

        if (angleRad !== 0) {
            cropCtx.save();
            cropCtx.translate(cropW / 2, cropH / 2);
            cropCtx.rotate(angleRad);
            cropCtx.drawImage(fullCanvas, -(sx + cropW / 2), -(sy + cropH / 2));
            cropCtx.restore();
        } else {
            cropCtx.drawImage(fullCanvas, sx, sy, cropW, cropH, 0, 0, cropW, cropH);
        }

        rotated180Canvas = document.createElement('canvas');
        rotated180Canvas.width = cropW;
        rotated180Canvas.height = cropH;
        const rotCtx = rotated180Canvas.getContext('2d');
        rotCtx.translate(cropW, cropH);
        rotCtx.rotate(Math.PI);
        rotCtx.drawImage(croppedCanvas, 0, 0);

        const dispose = () => {
            try { if (rgba && typeof rgba.fill === 'function') rgba.fill(0); } catch (_err) { /* ignore */ }
            for (const c of [fullCanvas, croppedCanvas, rotated180Canvas]) {
                try { if (c) { c.width = 0; c.height = 0; } } catch (_err) { /* ignore */ }
            }
        };

        return { croppedCanvas, rotated180Canvas, fullCanvas, dispose };
    } catch (err) {
        try { rgbaCopy.fill(0); } catch (_e) { /* ignore */ }
        try { if (rgba && typeof rgba.fill === 'function') rgba.fill(0); } catch (_e) { /* ignore */ }
        for (const c of [fullCanvas, croppedCanvas, rotated180Canvas]) {
            try { if (c) { c.width = 0; c.height = 0; } } catch (_e) { /* ignore */ }
        }
        throw err;
    }
}

/**
 * Build a 2x bilinear-upscaled, contrast-stretched grayscale canvas from a region
 * of a flatbed card canvas. The M280v2 native 272 DPI (892x564) color frame is
 * sharp optically, but 2x grayscale + portrait-free text-zone cropping dramatically
 * improves both Tesseract card-face OCR and ZXing PDF417 barcode decoding.
 * Pass `channel: 'green'` to isolate red-ink fields (such as Illinois `4d DLN`):
 * red ink absorbs green light strongly while the card background stays bright.
 * Caller MUST dispose the returned canvas (width = 0, height = 0).
 */
export function buildEnhancedFlatbedCanvas(
    sourceCanvas,
    { xRatio = 0, yRatio = 0, wRatio = 1, hRatio = 1, scale = 2, pctLow = 0, pctHigh = 0, channel = 'luma' } = {},
) {
    if (typeof document === 'undefined' || !sourceCanvas) return null;
    const sw = Number(sourceCanvas.width) || 0;
    const sh = Number(sourceCanvas.height) || 0;
    if (sw < 16 || sh < 16) return null;

    const sx = Math.max(0, Math.min(sw - 1, Math.round(sw * xRatio)));
    const sy = Math.max(0, Math.min(sh - 1, Math.round(sh * yRatio)));
    const cw = Math.max(1, Math.min(sw - sx, Math.round(sw * wRatio)));
    const ch = Math.max(1, Math.min(sh - sy, Math.round(sh * hRatio)));

    const srcCtx = typeof sourceCanvas.getContext === 'function' ? sourceCanvas.getContext('2d') : null;
    if (!srcCtx || typeof srcCtx.getImageData !== 'function') return null;

    let data = null;
    let lum = null;
    let grayCanvas = null;
    let grayRgba = null;
    let outCanvas = null;
    let returningGray = false;

    try {
        const srcImg = srcCtx.getImageData(sx, sy, cw, ch);
        data = srcImg.data;
        const pixelCount = cw * ch;
        lum = new Uint8Array(pixelCount);
        const hist = new Uint32Array(256);
        const useGreenChannel = channel === 'green';

        for (let i = 0; i < pixelCount; i += 1) {
            const off = i * 4;
            const y = useGreenChannel
                ? data[off + 1]
                : Math.max(0, Math.min(255, Math.round(0.299 * data[off] + 0.587 * data[off + 1] + 0.114 * data[off + 2])));
            lum[i] = y;
            hist[y] += 1;
        }

        let pLow = 0;
        let pHigh = 255;
        if (pctLow > 0 || pctHigh > 0) {
            let acc = 0;
            const lowTarget = pixelCount * pctLow;
            for (let i = 0; i < 256; i += 1) {
                acc += hist[i];
                if (acc >= lowTarget) { pLow = i; break; }
            }
            acc = 0;
            const highTarget = pixelCount * pctHigh;
            for (let i = 255; i >= 0; i -= 1) {
                acc += hist[i];
                if (acc >= highTarget) { pHigh = i; break; }
            }
        } else {
            while (pLow < 255 && hist[pLow] === 0) pLow += 1;
            while (pHigh > 0 && hist[pHigh] === 0) pHigh -= 1;
        }
        const span = Math.max(1, pHigh - pLow);

        grayCanvas = document.createElement('canvas');
        grayCanvas.width = cw;
        grayCanvas.height = ch;
        const grayCtx = grayCanvas.getContext('2d');
        grayRgba = new Uint8ClampedArray(pixelCount * 4);
        for (let i = 0; i < pixelCount; i += 1) {
            const v = Math.max(0, Math.min(255, Math.round(((lum[i] - pLow) * 255) / span)));
            const off = i * 4;
            grayRgba[off] = v;
            grayRgba[off + 1] = v;
            grayRgba[off + 2] = v;
            grayRgba[off + 3] = 255;
        }
        grayCtx.putImageData(new ImageData(grayRgba, cw, ch), 0, 0);

        if (!scale || scale <= 1) {
            returningGray = true;
            return grayCanvas;
        }

        outCanvas = document.createElement('canvas');
        outCanvas.width = Math.round(cw * scale);
        outCanvas.height = Math.round(ch * scale);
        const outCtx = outCanvas.getContext('2d');
        outCtx.imageSmoothingEnabled = true;
        outCtx.imageSmoothingQuality = 'high';
        outCtx.drawImage(grayCanvas, 0, 0, outCanvas.width, outCanvas.height);

        return outCanvas;
    } catch (err) {
        if (outCanvas) {
            try { outCanvas.width = 0; outCanvas.height = 0; } catch (_e) { /* ignore */ }
        }
        throw err;
    } finally {
        try { if (data && typeof data.fill === 'function') data.fill(0); } catch (_e) { /* ignore */ }
        try { if (lum && typeof lum.fill === 'function') lum.fill(0); } catch (_e) { /* ignore */ }
        try { if (grayRgba && typeof grayRgba.fill === 'function') grayRgba.fill(0); } catch (_e) { /* ignore */ }
        if (grayCanvas && !returningGray) {
            try { grayCanvas.width = 0; grayCanvas.height = 0; } catch (_e) { /* ignore */ }
        }
    }
}

/**
 * Merge fields from complementary flatbed OCR passes (for example the right-side
 * portrait-free text block at PSM 6 + the full 2x contrast-stretched card at PSM 3).
 * Never overwrites a populated field from the primary pass, and recomputes `ok`
 * using the exact AAMVA face-identity threshold (DOB + last name or ID number).
 */
const FLATBED_PORTRAIT_REGION = Object.freeze({
    xRatio: 0.03,
    yRatio: 0.16,
    wRatio: 0.30,
    hRatio: 0.66,
});

export function mergeFlatbedFaceResults(...results) {
    const valid = results.filter((r) => r && typeof r === 'object' && r.fields && typeof r.fields === 'object');
    if (!valid.length) {
        return { ok: false, fields: {}, meta: { source: 'face' }, confidence: 0 };
    }

    // Check-digit-validated MRZ (passport / TD1 travel ID) is authoritative over
    // heuristic VIZ passes that only see part of the card face.
    const mrzHit = valid.find((r) => r.ok && r.meta && r.meta.source === 'mrz');
    if (mrzHit) {
        const meta = { ...mrzHit.meta };
        for (const r of valid) {
            if (r === mrzHit || !r.meta || typeof r.meta !== 'object') continue;
            if ((meta.engineConfidence === null || meta.engineConfidence === undefined) && Number.isFinite(r.meta.engineConfidence)) {
                meta.engineConfidence = r.meta.engineConfidence;
            }
        }
        return {
            ok: true,
            fields: { ...mrzHit.fields },
            meta,
            confidence: Number.isFinite(mrzHit.confidence) ? mrzHit.confidence : 100,
        };
    }

    const mergedFields = {};
    const bestMeta = { source: 'face' };
    let maxConfidence = 0;

    for (const r of valid) {
        if (Number.isFinite(r.confidence) && r.confidence > maxConfidence) {
            maxConfidence = r.confidence;
        }
        if (r.meta && typeof r.meta === 'object') {
            for (const [mk, mv] of Object.entries(r.meta)) {
                if (mv === null || mv === undefined || mv === '') continue;
                if (bestMeta[mk] === null || bestMeta[mk] === undefined || bestMeta[mk] === '') {
                    bestMeta[mk] = mv;
                }
            }
        }
        for (const [k, v] of Object.entries(r.fields)) {
            if (v === '' || v === null || v === undefined) continue;
            if (!(k in mergedFields)) mergedFields[k] = v;
        }
    }

    let score = 0;
    if (mergedFields.last_name) score += 22;
    if (mergedFields.first_name) score += 22;
    if (mergedFields.date_of_birth) score += 26;
    if (mergedFields.id_number) score += 18;
    if (mergedFields.id_expiry) score += 8;
    if (mergedFields.id_state) score += 4;
    const confidence = Math.max(maxConfidence, Math.min(100, score));
    const ok = Boolean(
        (mergedFields.date_of_birth && (mergedFields.last_name || mergedFields.id_number))
        || (mergedFields.first_name && mergedFields.last_name && mergedFields.id_number)
    );

    return {
        ok,
        fields: mergedFields,
        meta: bestMeta,
        confidence,
    };
}

/**
 * Decode an M280 flatbed capture: tries PDF417 barcode (back of ID, 1x + 2x
 * contrast-stretched + 180 deg + full) first, then falls back to multi-pass 2x
 * grayscale card-face OCR (right portrait-free text zone at PSM 6 merged with
 * full 2x contrast-stretched card at PSM 3, with 180 deg fallback).
 * Always wipes pixel buffers and canvases in `finally`.
 */
export async function decodeM280FlatbedFrame(
    rawFrame,
    { decodePdf417FromCandidates, parseAamva, readLicenceFace, hasFaceReader } = {},
) {
    const rendered = renderM280FrameToCanvases(
        rawFrame?.rgba,
        rawFrame?.width || M280_RAW_WIDTH,
        rawFrame?.height || M280_RAW_HEIGHT,
        rawFrame?.info || DEFAULT_M280_IMAGE_INFO,
    );
    if (!rendered) {
        try {
            if (rawFrame?.rgba && typeof rawFrame.rgba.fill === 'function') rawFrame.rgba.fill(0);
        } catch (_err) { /* ignore */ }
        return { ok: false, detectedSide: 'unknown', reason: 'no-canvas' };
    }

    const tempCanvases = [];
    const track = (canvas) => {
        if (canvas) tempCanvases.push(canvas);
        return canvas;
    };

    const buildScanResult = (res, sourceCanvas, orientation) => {
        const meta = res.meta || {};
        const fields = res.fields || {};
        const isTd1Back = Boolean(
            meta.source === 'mrz'
            && (meta.format === 'TD1' || fields.id_type === 'id_card'),
        );
        if (isTd1Back) {
            return {
                ok: true,
                mode: 'mrz',
                detectedSide: 'back',
                orientation,
                fields,
                meta,
                confidence: res.confidence,
            };
        }
        const isPassport = Boolean(
            meta.format === 'TD3'
            || fields.id_type === 'passport'
            || meta.source === 'mrz',
        );
        const portraitQuality = assessPortraitImageQuality(sourceCanvas, FLATBED_PORTRAIT_REGION);
        return {
            ok: true,
            mode: 'face',
            detectedSide: isPassport ? 'passport' : 'front',
            orientation,
            fields,
            meta,
            confidence: res.confidence,
            portraitQuality,
        };
    };

    try {
        const full2x = track(
            buildEnhancedFlatbedCanvas(rendered.croppedCanvas, { scale: 2, pctLow: 0.02, pctHigh: 0.02 }),
        );

        if (typeof decodePdf417FromCandidates === 'function' && typeof parseAamva === 'function') {
            const pdfCandidates = [
                { label: 'flatbed-crop', source: rendered.croppedCanvas },
                ...(full2x ? [{ label: 'flatbed-crop-2x', source: full2x }] : []),
                { label: 'flatbed-180', source: rendered.rotated180Canvas },
                { label: 'flatbed-full', source: rendered.fullCanvas },
            ];
            const pdfResult = await decodePdf417FromCandidates(pdfCandidates);
            if (pdfResult && pdfResult.ok && pdfResult.value) {
                const parsed = parseAamva(pdfResult.value);
                if (parsed && parsed.ok && parsed.fields && Object.keys(parsed.fields).length) {
                    return {
                        ok: true,
                        mode: 'barcode',
                        detectedSide: 'back',
                        fields: parsed.fields,
                        meta: parsed.meta || {},
                    };
                }
                const mrzFromCode = parseMrz(pdfResult.value);
                if (mrzFromCode && mrzFromCode.ok && Object.keys(mrzFromCode.fields).length) {
                    const rotated = pdfResult.label === 'flatbed-180';
                    const orientation = rotated ? 'rotated180' : 'upright';
                    const sourceCanvas = rotated ? rendered.rotated180Canvas : rendered.croppedCanvas;
                    return buildScanResult(mrzFromCode, sourceCanvas, orientation);
                }
            }
        }

        if (typeof readLicenceFace === 'function' && (!hasFaceReader || hasFaceReader())) {
            const extractMrzFallback = (res) => {
                if (!res || typeof res !== 'object') return null;
                const raw = typeof res.rawText === 'string' ? res.rawText : (typeof res.text === 'string' ? res.text : '');
                if (!raw) return null;
                const mrz = parseMrz(raw);
                return mrz.ok ? mrz : null;
            };

            const readOrientation = async (baseCanvas, enhancedFullCanvas) => {
                const rightZone2x = track(
                    buildEnhancedFlatbedCanvas(baseCanvas, {
                        xRatio: 0.28,
                        wRatio: 0.72,
                        scale: 2,
                        pctLow: 0,
                        pctHigh: 0,
                    }),
                );
                const fullEnhanced = enhancedFullCanvas || track(
                    buildEnhancedFlatbedCanvas(baseCanvas, { scale: 2, pctLow: 0.02, pctHigh: 0.02 }),
                );
                const passRight = rightZone2x
                    ? await readLicenceFace(rightZone2x, { psm: '6' })
                    : null;
                const passFull = await readLicenceFace(fullEnhanced || baseCanvas, { psm: '3' });
                let merged = mergeFlatbedFaceResults(
                    passRight,
                    passFull,
                    extractMrzFallback(passFull),
                    extractMrzFallback(passRight),
                );

                const hasParsedFaceFields = (res) => Boolean(
                    res
                    && res.fields
                    && Object.keys(res.fields).some(
                        (k) => k !== 'id_type' && res.fields[k] !== '' && res.fields[k] !== null && res.fields[k] !== undefined,
                    ),
                );
                const hadPartialText = hasParsedFaceFields(passRight) || hasParsedFaceFields(passFull);

                // Targeted red-ink green-channel 2x pass on the upper-right header
                // zone whenever id_number is missing after luma OCR (e.g. Illinois
                // red-ink 4d DLN) and this orientation showed real card text.
                if (!merged.fields.id_number && (merged.ok || hadPartialText)) {
                    const redInkZone2x = track(
                        buildEnhancedFlatbedCanvas(baseCanvas, {
                            xRatio: 0.24,
                            yRatio: 0.0,
                            wRatio: 0.76,
                            hRatio: 0.48,
                            scale: 2,
                            pctLow: 0.01,
                            pctHigh: 0.01,
                            channel: 'green',
                        }),
                    );
                    if (redInkZone2x) {
                        const passRedInk = await readLicenceFace(redInkZone2x, { psm: '6' });
                        merged = mergeFlatbedFaceResults(merged, passRedInk, extractMrzFallback(passRedInk));
                    }
                }

                // Dedicated full-width bottom-band 2x grayscale MRZ pass so left-edge
                // TD1/TD3 MRZ characters are never clipped by passRight (xRatio: 0.28).
                if (!merged.ok) {
                    const mrzZone2x = track(
                        buildEnhancedFlatbedCanvas(baseCanvas, {
                            xRatio: 0,
                            yRatio: 0.56,
                            wRatio: 1,
                            hRatio: 0.44,
                            scale: 2,
                            pctLow: 0.02,
                            pctHigh: 0.02,
                        }),
                    );
                    if (mrzZone2x) {
                        const passMrz = await readLicenceFace(mrzZone2x, { psm: '6', mrz: true });
                        merged = mergeFlatbedFaceResults(merged, passMrz, extractMrzFallback(passMrz));
                    }
                }

                return merged;
            };

            const upright = await readOrientation(rendered.croppedCanvas, full2x);
            if (upright.ok && Object.keys(upright.fields).length) {
                return buildScanResult(upright, rendered.croppedCanvas, 'upright');
            }

            const flipped = await readOrientation(rendered.rotated180Canvas, null);
            if (flipped.ok && Object.keys(flipped.fields).length) {
                return buildScanResult(flipped, rendered.rotated180Canvas, 'rotated180');
            }
        }

        return { ok: false, detectedSide: 'unknown', reason: 'no-id-detected' };
    } finally {
        for (const c of tempCanvases) {
            try { c.width = 0; c.height = 0; } catch (_err) { /* ignore */ }
        }
        rendered.dispose();
    }
}

/**
 * Stateful WebUSB controller for an E-Seek M280 / M280v2 flatbed scanner.
 */
export function createM280FlatbedScanner({
    usb = typeof navigator !== 'undefined' ? navigator.usb : null,
    pollMs = 250,
    autoTrigger = false,
    autoTriggerSettleMs = 500,
    onStatusChange,
    onError,
    onCaptureButton,
    onCardDetected,
} = {}) {
    let activeDevice = null;
    let pollTimer = null;
    let capturing = false;
    let lastButtonState = false;
    let autoTriggerEnabled = Boolean(autoTrigger);
    const settleMs = Number.isFinite(autoTriggerSettleMs) && autoTriggerSettleMs >= 0
        ? autoTriggerSettleMs
        : 500;
    let cardTriggerArmed = false;
    let cardPresentSinceMs = null;
    let imageInfo = { ...DEFAULT_M280_IMAGE_INFO };
    let state = {
        status: 'disconnected', // 'disconnected' | 'connecting' | 'connected' | 'scanning'
        deviceLabel: '',
        usbVendorId: null,
        usbProductId: null,
        cameraReady: false,
        cardDetected: false,
        hasError: false,
        lastStatusRaw: 0,
    };

    const emitState = (next) => {
        state = { ...state, ...next };
        if (typeof onStatusChange === 'function') onStatusChange({ ...state });
    };

    const stopPolling = () => {
        if (pollTimer !== null) {
            clearInterval(pollTimer);
            pollTimer = null;
        }
        cardPresentSinceMs = null;
        cardTriggerArmed = false;
    };

    const setAutoTrigger = (enabled) => {
        const next = Boolean(enabled);
        if (next === autoTriggerEnabled) return;
        autoTriggerEnabled = next;
        cardPresentSinceMs = null;
        if (!next) {
            cardTriggerArmed = false;
        } else if (state.cardDetected) {
            // Card already resting on the glass when enabling auto-trigger:
            // require a lift before firing so toggling never causes a surprise scan.
            cardTriggerArmed = false;
        } else {
            cardTriggerArmed = true;
        }
    };

    const ctrlIn = async (device, request, length, value = 0, index = 0) => {
        const res = await device.controlTransferIn(
            { requestType: 'vendor', recipient: 'device', request, value, index },
            length,
        );
        if (!res || res.status !== 'ok' || !res.data) {
            throw new Error(`USB controlTransferIn 0x${request.toString(16)} failed (${res && res.status})`);
        }
        return res.data;
    };

    const ctrlOut = async (device, request, value = 0, index = 0) => {
        const res = await device.controlTransferOut(
            { requestType: 'vendor', recipient: 'device', request, value, index },
        );
        if (!res || res.status !== 'ok') {
            throw new Error(`USB controlTransferOut 0x${request.toString(16)} failed (${res && res.status})`);
        }
    };

    const startPolling = (cardAlreadyPresent = false) => {
        stopPolling();
        // If a card is already resting on the glass at connect time, stay disarmed
        // until the operator lifts it (prevents surprise capture on connect).
        cardTriggerArmed = !cardAlreadyPresent;
        cardPresentSinceMs = null;
        if (!pollMs || pollMs <= 0) return;
        let pollInFlight = false;
        pollTimer = setInterval(async () => {
            if (!activeDevice || capturing || pollInFlight) return;
            pollInFlight = true;
            try {
                const data = await ctrlIn(activeDevice, M280_COMMANDS.GET_STATE, 2);
                const status = parseM280Status(data);
                if (
                    status.cameraInitialized !== state.cameraReady
                    || status.cardDetected !== state.cardDetected
                    || status.hasError !== state.hasError
                    || status.raw !== state.lastStatusRaw
                ) {
                    emitState({
                        cameraReady: status.cameraInitialized,
                        cardDetected: status.cardDetected,
                        hasError: status.hasError,
                        lastStatusRaw: status.raw,
                    });
                }
                const pressedNow = status.captureButtonPressed;
                let buttonFired = false;
                if (pressedNow && !lastButtonState && status.cameraInitialized && !status.systemBusy) {
                    lastButtonState = true;
                    buttonFired = true;
                    cardTriggerArmed = false;
                    cardPresentSinceMs = null;
                    if (typeof onCaptureButton === 'function') onCaptureButton();
                } else if (!pressedNow) {
                    lastButtonState = false;
                }

                if (!status.cardDetected) {
                    cardPresentSinceMs = null;
                    cardTriggerArmed = true;
                } else if (
                    !buttonFired
                    && !capturing
                    && autoTriggerEnabled
                    && cardTriggerArmed
                    && status.cameraInitialized
                    && !status.systemBusy
                    && !status.hasError
                ) {
                    const now = Date.now();
                    if (cardPresentSinceMs === null) {
                        cardPresentSinceMs = now;
                    }
                    if (now - cardPresentSinceMs >= settleMs) {
                        cardTriggerArmed = false;
                        cardPresentSinceMs = null;
                        if (typeof onCardDetected === 'function') onCardDetected();
                    }
                } else if (status.systemBusy || status.hasError || !status.cameraInitialized || !autoTriggerEnabled) {
                    cardPresentSinceMs = null;
                }
            } catch (_err) {
                // Transient poll miss or disconnect handled by disconnect listener
            } finally {
                pollInFlight = false;
            }
        }, pollMs);
    };

    const handleHardwareDisconnect = (event) => {
        if (!activeDevice) return;
        if (event && event.device && event.device !== activeDevice) return;
        disconnect().catch(() => {});
    };

    if (usb && typeof usb.addEventListener === 'function') {
        usb.addEventListener('disconnect', handleHardwareDisconnect);
    }

    const openDevice = async (device, { silent = false } = {}) => {
        const info = describeFlatbedDevice(device);
        await disconnect();
        emitState({
            status: 'connecting',
            deviceLabel: info.label,
            usbVendorId: info.usbVendorId,
            usbProductId: info.usbProductId,
            cameraReady: false,
            cardDetected: false,
            hasError: false,
            lastStatusRaw: 0,
        });

        try {
            if (!device.opened) {
                await device.open();
            }
            if (!device.configuration) {
                await device.selectConfiguration(1);
            }
            await device.claimInterface(0);

            try {
                const rawImgInfo = await ctrlIn(device, M280_COMMANDS.GET_IMGINFO, 20);
                imageInfo = parseM280ImageInfo(rawImgInfo);
            } catch (_err) {
                imageInfo = { ...DEFAULT_M280_IMAGE_INFO };
            }

            await ctrlOut(device, M280_COMMANDS.INIT_CAMERA, 0, 0);

            let ready = false;
            let initialStatus = null;
            for (let attempt = 0; attempt < 25; attempt += 1) {
                const stData = await ctrlIn(device, M280_COMMANDS.GET_STATE, 2);
                const parsed = parseM280Status(stData);
                initialStatus = parsed;
                if (parsed.cameraInitialized) {
                    ready = true;
                    break;
                }
                await new Promise((r) => setTimeout(r, 100));
            }

            activeDevice = device;
            lastButtonState = false;
            const initiallyPresent = Boolean(initialStatus && initialStatus.cardDetected);
            emitState({
                status: 'connected',
                deviceLabel: info.label,
                usbVendorId: info.usbVendorId,
                usbProductId: info.usbProductId,
                cameraReady: ready,
                cardDetected: initiallyPresent,
                hasError: Boolean(initialStatus && initialStatus.hasError),
                lastStatusRaw: initialStatus ? initialStatus.raw : 0,
            });
            startPolling(initiallyPresent);
            return { ok: true, state: { ...state }, imageInfo: { ...imageInfo } };
        } catch (err) {
            try { await device.close(); } catch (_closeErr) { /* ignore */ }
            activeDevice = null;
            emitState({
                status: 'disconnected',
                deviceLabel: '',
                usbVendorId: null,
                usbProductId: null,
                cameraReady: false,
                cardDetected: false,
                hasError: false,
                lastStatusRaw: 0,
            });
            const classified = classifyFlatbedError(err);
            if (!silent && !classified.cancelled && typeof onError === 'function') {
                onError(classified.message);
            }
            return { ok: false, cancelled: classified.cancelled, error: classified.message };
        }
    };

    const connect = async ({ device = null } = {}) => {
        if (!usb || typeof usb.requestDevice !== 'function') {
            const msg = 'Direct M280 Flatbed Scanning Requires Chrome Or Edge.';
            if (typeof onError === 'function') onError(msg);
            return { ok: false, cancelled: false, error: msg };
        }
        try {
            const chosen = device || await usb.requestDevice({ filters: M280_USB_FILTERS });
            return await openDevice(chosen);
        } catch (err) {
            const classified = classifyFlatbedError(err);
            if (!classified.cancelled && typeof onError === 'function') {
                onError(classified.message);
            }
            return { ok: false, cancelled: classified.cancelled, error: classified.message };
        }
    };

    const reconnectAuthorized = async () => {
        if (activeDevice && (state.status === 'connected' || state.status === 'scanning')) {
            return { ok: true, alreadyConnected: true, state: { ...state }, imageInfo: { ...imageInfo } };
        }
        if (!usb || typeof usb.getDevices !== 'function') return { ok: false, none: true };
        try {
            const devices = await usb.getDevices();
            const chosen = Array.isArray(devices)
                ? devices.find((d) => d && d.vendorId === M280_USB_VENDOR_ID && M280_USB_PRODUCT_IDS.includes(d.productId))
                : null;
            if (!chosen) return { ok: false, none: true };
            return await openDevice(chosen, { silent: true });
        } catch (_err) {
            return { ok: false, none: true };
        }
    };

    const captureRawFrame = async () => {
        if (!activeDevice) {
            return { ok: false, error: 'Flatbed Scanner Is Not Connected.' };
        }
        if (capturing) {
            return { ok: false, busy: true, error: 'Flatbed Capture Already In Progress.' };
        }
        capturing = true;
        cardTriggerArmed = false;
        cardPresentSinceMs = null;
        emitState({ status: 'scanning' });
        const startedAt = Date.now();
        let rawBuffer = null;
        try {
            const bytesPerPixel = imageInfo.rgbFormat === 0 ? 3 : 2;
            const totalBytes = M280_RAW_WIDTH * M280_RAW_HEIGHT * bytesPerPixel;
            rawBuffer = new Uint8Array(totalBytes);

            await ctrlOut(activeDevice, M280_COMMANDS.START_CAPTURE, 0, 0);

            let offset = 0;
            let emptyReads = 0;
            while (offset < totalBytes) {
                const want = Math.min(M280_CHUNK_BYTES, totalBytes - offset);
                const xfer = await activeDevice.transferIn(M280_BULK_IN_ENDPOINT, want);
                if (!xfer || xfer.status === 'stall') {
                    if (typeof activeDevice.clearHalt === 'function') {
                        await activeDevice.clearHalt('in', M280_BULK_IN_ENDPOINT).catch(() => {});
                    }
                    throw new Error('Flatbed USB Transfer Stalled');
                }
                if (xfer.data && xfer.data.byteLength > 0) {
                    const chunk = new Uint8Array(xfer.data.buffer, xfer.data.byteOffset, xfer.data.byteLength);
                    const copyLen = Math.min(chunk.length, totalBytes - offset);
                    rawBuffer.set(chunk.subarray(0, copyLen), offset);
                    offset += copyLen;
                    emptyReads = 0;
                } else {
                    emptyReads += 1;
                    if (emptyReads >= 5) throw new Error('Flatbed Returned Incomplete Image');
                }
            }

            const rgba = decodeM280PixelsToRgba(rawBuffer, M280_RAW_WIDTH, M280_RAW_HEIGHT, imageInfo.rgbFormat);
            return {
                ok: true,
                rgba,
                width: M280_RAW_WIDTH,
                height: M280_RAW_HEIGHT,
                info: { ...imageInfo },
                elapsedMs: Date.now() - startedAt,
            };
        } catch (err) {
            const classified = classifyFlatbedError(err);
            const msg = classified.message || 'Flatbed Capture Failed. Check The USB Cable And Try Again.';
            if (typeof onError === 'function') onError(msg);
            return { ok: false, error: msg };
        } finally {
            if (rawBuffer) {
                try { rawBuffer.fill(0); } catch (_err) { /* ignore */ }
                rawBuffer = null;
            }
            capturing = false;
            if (activeDevice) emitState({ status: 'connected' });
        }
    };

    const disconnect = async () => {
        stopPolling();
        capturing = false;
        lastButtonState = false;
        const dev = activeDevice;
        activeDevice = null;
        if (dev) {
            try { await dev.releaseInterface(0); } catch (_err) { /* ignore */ }
            try { await dev.close(); } catch (_err) { /* ignore */ }
        }
        emitState({
            status: 'disconnected',
            deviceLabel: '',
            usbVendorId: null,
            usbProductId: null,
            cameraReady: false,
            cardDetected: false,
            hasError: false,
            lastStatusRaw: 0,
        });
    };

    const dispose = async () => {
        if (usb && typeof usb.removeEventListener === 'function') {
            usb.removeEventListener('disconnect', handleHardwareDisconnect);
        }
        await disconnect();
    };

    return {
        connect,
        reconnectAuthorized,
        captureRawFrame,
        setAutoTrigger,
        disconnect,
        dispose,
        getState: () => ({ ...state }),
        getImageInfo: () => ({ ...imageInfo }),
    };
}

/**
 * Shared browser-tab WebUSB session for the E-Seek M280 / M280v2 flatbed.
 * Routes physical hardware Capture Button presses and hands-free card-detected
 * auto-triggers to the highest-priority active subscriber (AddMemberModal
 * priority 10 > MembersPage priority 1).
 */
export function createSharedFlatbedSession({
    usb = typeof navigator !== 'undefined' ? navigator.usb : null,
    pollMs = 250,
    autoTrigger = false,
    autoTriggerSettleMs = 500,
} = {}) {
    const subscribers = new Set();
    let lastError = '';

    const notifyStatus = (nextState) => {
        for (const sub of Array.from(subscribers)) {
            if (typeof sub.onStatusChange === 'function') {
                try { sub.onStatusChange({ ...nextState }); } catch (_err) { /* isolate subscriber */ }
            }
        }
    };

    const notifyError = (message) => {
        lastError = message || '';
        for (const sub of Array.from(subscribers)) {
            if (typeof sub.onError === 'function') {
                try { sub.onError(lastError); } catch (_err) { /* isolate subscriber */ }
            }
        }
    };

    const routeHighestPriority = (callbackKey) => {
        let target = null;
        for (const sub of subscribers) {
            if (typeof sub[callbackKey] !== 'function') continue;
            if (!target || sub.priority >= target.priority) target = sub;
        }
        if (target) target[callbackKey]();
    };

    const scanner = createM280FlatbedScanner({
        usb,
        pollMs,
        autoTrigger,
        autoTriggerSettleMs,
        onStatusChange: (nextState) => {
            if (nextState.status === 'connected' || nextState.status === 'scanning') lastError = '';
            notifyStatus(nextState);
        },
        onError: notifyError,
        onCaptureButton: () => routeHighestPriority('onCaptureButton'),
        onCardDetected: () => routeHighestPriority('onCardDetected'),
    });

    const subscribe = ({ onStatusChange, onError, onCaptureButton, onCardDetected, priority = 0 } = {}) => {
        const entry = { onStatusChange, onError, onCaptureButton, onCardDetected, priority };
        subscribers.add(entry);
        if (typeof onStatusChange === 'function') onStatusChange(scanner.getState());
        if (lastError && typeof onError === 'function') onError(lastError);
        return () => { subscribers.delete(entry); };
    };

    return {
        subscribe,
        connect: (opts) => {
            lastError = '';
            return scanner.connect(opts);
        },
        reconnectAuthorized: () => {
            const cur = scanner.getState();
            if (cur.status === 'connected' || cur.status === 'connecting' || cur.status === 'scanning') {
                return Promise.resolve({ ok: true, state: cur, reused: true });
            }
            return scanner.reconnectAuthorized();
        },
        captureRawFrame: () => scanner.captureRawFrame(),
        setAutoTrigger: (enabled) => scanner.setAutoTrigger(enabled),
        disconnect: () => {
            lastError = '';
            return scanner.disconnect();
        },
        dispose: () => {
            subscribers.clear();
            return scanner.dispose();
        },
        getState: () => scanner.getState(),
        getImageInfo: () => scanner.getImageInfo(),
    };
}

let sharedFlatbedSingleton = null;

/** Singleton WebUSB flatbed session shared across Club Commander surfaces in one tab. */
export function getSharedFlatbedScanner() {
    if (!sharedFlatbedSingleton) {
        sharedFlatbedSingleton = createSharedFlatbedSession();
    }
    return sharedFlatbedSingleton;
}
