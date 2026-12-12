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

    const fullCanvas = document.createElement('canvas');
    fullCanvas.width = width;
    fullCanvas.height = height;
    const fullCtx = fullCanvas.getContext('2d');
    const imgData = new ImageData(new Uint8ClampedArray(rgba), width, height);
    fullCtx.putImageData(imgData, 0, 0);

    const cropW = info.cropWidth || DEFAULT_M280_IMAGE_INFO.cropWidth;
    const cropH = info.cropHeight || DEFAULT_M280_IMAGE_INFO.cropHeight;
    const sx = info.datumX ?? DEFAULT_M280_IMAGE_INFO.datumX;
    const sy = info.datumY ?? DEFAULT_M280_IMAGE_INFO.datumY;
    const angleRad = ((info.angleDeg || 0) * Math.PI) / 180;

    const croppedCanvas = document.createElement('canvas');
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

    const rotated180Canvas = document.createElement('canvas');
    rotated180Canvas.width = cropW;
    rotated180Canvas.height = cropH;
    const rotCtx = rotated180Canvas.getContext('2d');
    rotCtx.translate(cropW, cropH);
    rotCtx.rotate(Math.PI);
    rotCtx.drawImage(croppedCanvas, 0, 0);

    const dispose = () => {
        try { rgba.fill(0); } catch (_err) { /* ignore */ }
        for (const c of [fullCanvas, croppedCanvas, rotated180Canvas]) {
            try { c.width = 0; c.height = 0; } catch (_err) { /* ignore */ }
        }
    };

    return { croppedCanvas, rotated180Canvas, fullCanvas, dispose };
}

/**
 * Decode an M280 flatbed capture: tries PDF417 barcode (back of ID, 0 & 180 deg)
 * first, then falls back to printed card-face OCR (front of ID, 0 & 180 deg).
 * Always wipes pixel canvases in `finally`.
 */
export async function decodeM280FlatbedFrame(
    rawFrame,
    { decodePdf417FromCandidates, parseAamva, readLicenceFace, hasFaceReader } = {},
) {
    const rendered = renderM280FrameToCanvases(
        rawFrame.rgba,
        rawFrame.width || M280_RAW_WIDTH,
        rawFrame.height || M280_RAW_HEIGHT,
        rawFrame.info || DEFAULT_M280_IMAGE_INFO,
    );
    if (!rendered) {
        return { ok: false, reason: 'no-canvas' };
    }

    try {
        if (typeof decodePdf417FromCandidates === 'function' && typeof parseAamva === 'function') {
            const pdfResult = await decodePdf417FromCandidates([
                { label: 'flatbed-crop', source: rendered.croppedCanvas },
                { label: 'flatbed-180', source: rendered.rotated180Canvas },
                { label: 'flatbed-full', source: rendered.fullCanvas },
            ]);
            if (pdfResult && pdfResult.ok && pdfResult.value) {
                const parsed = parseAamva(pdfResult.value);
                if (parsed && parsed.ok && parsed.fields && Object.keys(parsed.fields).length) {
                    return {
                        ok: true,
                        mode: 'barcode',
                        fields: parsed.fields,
                        meta: parsed.meta || {},
                    };
                }
            }
        }

        if (typeof readLicenceFace === 'function' && (!hasFaceReader || hasFaceReader())) {
            const firstFace = await readLicenceFace(rendered.croppedCanvas);
            if (firstFace && firstFace.ok && firstFace.fields && Object.keys(firstFace.fields).length) {
                return {
                    ok: true,
                    mode: 'face',
                    fields: firstFace.fields,
                    meta: firstFace.meta || {},
                    confidence: firstFace.confidence,
                };
            }
            const flippedFace = await readLicenceFace(rendered.rotated180Canvas);
            if (flippedFace && flippedFace.ok && flippedFace.fields && Object.keys(flippedFace.fields).length) {
                return {
                    ok: true,
                    mode: 'face',
                    fields: flippedFace.fields,
                    meta: flippedFace.meta || {},
                    confidence: flippedFace.confidence,
                };
            }
        }

        return { ok: false, reason: 'no-id-detected' };
    } finally {
        rendered.dispose();
    }
}

/**
 * Stateful WebUSB controller for an E-Seek M280 / M280v2 flatbed scanner.
 */
export function createM280FlatbedScanner({
    usb = typeof navigator !== 'undefined' ? navigator.usb : null,
    pollMs = 250,
    onStatusChange,
    onError,
    onCaptureButton,
} = {}) {
    let activeDevice = null;
    let pollTimer = null;
    let capturing = false;
    let lastButtonState = false;
    let imageInfo = { ...DEFAULT_M280_IMAGE_INFO };
    let state = {
        status: 'disconnected', // 'disconnected' | 'connecting' | 'connected' | 'scanning'
        deviceLabel: '',
        usbVendorId: null,
        usbProductId: null,
        cameraReady: false,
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

    const startPolling = () => {
        stopPolling();
        if (!pollMs || pollMs <= 0) return;
        pollTimer = setInterval(async () => {
            if (!activeDevice || capturing) return;
            try {
                const data = await ctrlIn(activeDevice, M280_COMMANDS.GET_STATE, 2);
                const status = parseM280Status(data);
                if (status.cameraInitialized !== state.cameraReady) {
                    emitState({ cameraReady: status.cameraInitialized });
                }
                const pressedNow = status.captureButtonPressed;
                if (pressedNow && !lastButtonState && status.cameraInitialized && !status.systemBusy) {
                    lastButtonState = true;
                    if (typeof onCaptureButton === 'function') onCaptureButton();
                } else if (!pressedNow) {
                    lastButtonState = false;
                }
            } catch (_err) {
                // Transient poll miss or disconnect handled by disconnect listener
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

    const openDevice = async (device) => {
        const info = describeFlatbedDevice(device);
        await disconnect();
        emitState({
            status: 'connecting',
            deviceLabel: info.label,
            usbVendorId: info.usbVendorId,
            usbProductId: info.usbProductId,
            cameraReady: false,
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
            for (let attempt = 0; attempt < 25; attempt += 1) {
                const stData = await ctrlIn(device, M280_COMMANDS.GET_STATE, 2);
                const parsed = parseM280Status(stData);
                if (parsed.cameraInitialized) {
                    ready = true;
                    break;
                }
                await new Promise((r) => setTimeout(r, 100));
            }

            activeDevice = device;
            lastButtonState = false;
            emitState({
                status: 'connected',
                deviceLabel: info.label,
                usbVendorId: info.usbVendorId,
                usbProductId: info.usbProductId,
                cameraReady: ready,
            });
            startPolling();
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
            });
            const classified = classifyFlatbedError(err);
            if (!classified.cancelled && typeof onError === 'function') {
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
        if (!usb || typeof usb.getDevices !== 'function') return { ok: false, none: true };
        try {
            const devices = await usb.getDevices();
            const chosen = Array.isArray(devices)
                ? devices.find((d) => d && d.vendorId === M280_USB_VENDOR_ID && M280_USB_PRODUCT_IDS.includes(d.productId))
                : null;
            if (!chosen) return { ok: false, none: true };
            return await openDevice(chosen);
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
        emitState({ status: 'scanning' });
        const startedAt = Date.now();
        try {
            const bytesPerPixel = imageInfo.rgbFormat === 0 ? 3 : 2;
            const totalBytes = M280_RAW_WIDTH * M280_RAW_HEIGHT * bytesPerPixel;
            const rawBuffer = new Uint8Array(totalBytes);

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
            rawBuffer.fill(0);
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
        disconnect,
        dispose,
        getState: () => ({ ...state }),
        getImageInfo: () => ({ ...imageInfo }),
    };
}

/**
 * Shared browser-tab WebUSB session for the E-Seek M280 / M280v2 flatbed.
 * Routes physical hardware Capture Button presses to the highest-priority
 * active subscriber (AddMemberModal priority 10 > MembersPage priority 1).
 */
export function createSharedFlatbedSession({
    usb = typeof navigator !== 'undefined' ? navigator.usb : null,
    pollMs = 250,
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

    const scanner = createM280FlatbedScanner({
        usb,
        pollMs,
        onStatusChange: (nextState) => {
            if (nextState.status === 'connected' || nextState.status === 'scanning') lastError = '';
            notifyStatus(nextState);
        },
        onError: notifyError,
        onCaptureButton: () => {
            let target = null;
            for (const sub of subscribers) {
                if (typeof sub.onCaptureButton !== 'function') continue;
                if (!target || sub.priority >= target.priority) target = sub;
            }
            if (target) target.onCaptureButton();
        },
    });

    const subscribe = ({ onStatusChange, onError, onCaptureButton, priority = 0 } = {}) => {
        const entry = { onStatusChange, onError, onCaptureButton, priority };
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
