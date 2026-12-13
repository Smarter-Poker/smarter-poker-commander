/**
 * WEB SERIAL ID SCANNER BRIDGE
 *
 * Connects directly from Chrome / Edge to USB Virtual COM (serial) ID scanners
 * such as the E-Seek M280v2 / M280 / M260 / M250 (FTDI 0x0403:0x6001) and
 * Honeywell / Zebra / IDTech readers configured in USB-COM mode — with zero
 * local middleware or companion software installed.
 *
 * Privacy contract: raw scan buffers are held in memory only while the burst
 * streams in, delivered once to the AAMVA parser, and cleared immediately on
 * flush, disconnect, or dispose. Nothing is written to storage or uploaded.
 *
 * Pure ESM and zero dependencies so both unit tests (node:test) and Next.js
 * client bundles can import it directly.
 */

export const SUPPORTED_BAUD_RATES = [9600, 19200, 38400, 57600, 115200];

// E-Seek M280v2 (FTDI FT232R) responds at 9600 8N1 out of the box, which is
// also the default across E-Seek M250/M260/M280 and most USB-COM ID readers.
export const DEFAULT_BAUD_RATE = 9600;

export const KNOWN_USB_SCANNERS = [
    { usbVendorId: 0x0403, usbProductId: 0x6001, label: 'E-Seek / FTDI ID Scanner', defaultBaudRate: 9600 },
    { usbVendorId: 0x0403, usbProductId: 0x6015, label: 'FTDI USB ID Scanner', defaultBaudRate: 9600 },
    { usbVendorId: 0x0403, label: 'FTDI USB ID Scanner', defaultBaudRate: 9600 },
    { usbVendorId: 0x0c2e, label: 'Honeywell ID Scanner', defaultBaudRate: 115200 },
    { usbVendorId: 0x05e0, label: 'Zebra / Symbol ID Scanner', defaultBaudRate: 9600 },
    { usbVendorId: 0x0acd, label: 'IDTech Card Reader', defaultBaudRate: 9600 },
    { usbVendorId: 0x0801, label: 'MagTek Card Reader', defaultBaudRate: 9600 },
    { usbVendorId: 0x1eab, label: 'Newland ID Scanner', defaultBaudRate: 9600 },
    { usbVendorId: 0x05f9, label: 'Datalogic ID Scanner', defaultBaudRate: 9600 },
];

const FRAME_TERMINATORS = /[\x03\x04]/;
const NOISE_ONLY = /^[\x00-\x20\x7F]*$/;
// Official E-Seek M200/M250/M260/M280 No-Read error codes (Serial Programming Guide Table 2.12).
const ESEEK_NO_READ_RE = /^(?:NR[0-3]?|ND)$/;
const ESEEK_PING_CMD = '\x01<TXPING:>\x04';

function toHex4(value) {
    return typeof value === 'number' ? value.toString(16).toUpperCase().padStart(4, '0') : '';
}

/** True when this browser exposes the Web Serial API (Chrome / Edge desktop). */
export function isWebSerialSupported(nav = typeof navigator !== 'undefined' ? navigator : null) {
    return Boolean(
        nav
        && nav.serial
        && typeof nav.serial.requestPort === 'function'
        && typeof nav.serial.getPorts === 'function'
    );
}

/** Normalize a requested baud rate against the supported list. */
export function normalizeBaudRate(value, fallback = DEFAULT_BAUD_RATE) {
    const parsed = Number(value);
    return SUPPORTED_BAUD_RATES.includes(parsed) ? parsed : fallback;
}

/** Identify a Web Serial port using its USB vendor/product IDs. */
export function describeSerialPort(port) {
    const info = port && typeof port.getInfo === 'function' ? (port.getInfo() || {}) : {};
    const vid = typeof info.usbVendorId === 'number' ? info.usbVendorId : null;
    const pid = typeof info.usbProductId === 'number' ? info.usbProductId : null;

    const exact = KNOWN_USB_SCANNERS.find(
        (entry) => entry.usbVendorId === vid && entry.usbProductId === pid,
    );
    const byVendor = exact || KNOWN_USB_SCANNERS.find(
        (entry) => entry.usbVendorId === vid && entry.usbProductId === undefined,
    );

    if (byVendor) {
        return {
            label: byVendor.label,
            defaultBaudRate: byVendor.defaultBaudRate,
            usbVendorId: vid,
            usbProductId: pid,
            known: true,
        };
    }

    const suffix = vid !== null && pid !== null ? ` (${toHex4(vid)}:${toHex4(pid)})` : '';
    return {
        label: `USB Serial Scanner${suffix}`,
        defaultBaudRate: DEFAULT_BAUD_RATE,
        usbVendorId: vid,
        usbProductId: pid,
        known: false,
    };
}

/** Pick the best previously authorized port (preferring known ID scanner VIDs). */
export function selectPreferredPort(ports) {
    if (!Array.isArray(ports) || ports.length === 0) return null;
    const known = ports.find((p) => describeSerialPort(p).known);
    return known || ports[0];
}

/** Turn Web Serial DOMExceptions into plain, actionable staff messages. */
export function classifySerialError(err) {
    const name = err && err.name ? String(err.name) : '';
    const msg = err && err.message ? String(err.message) : '';

    if (name === 'NotFoundError') {
        return { cancelled: true, message: '' };
    }
    if (name === 'SecurityError' || /permissions policy/i.test(msg)) {
        return {
            cancelled: false,
            message: 'USB Scanner Access Is Blocked On This Page. Open Club Commander Over HTTPS In Chrome Or Edge.',
        };
    }
    if (name === 'InvalidStateError' || name === 'NetworkError' || /already open|busy|in use|failed to open/i.test(msg)) {
        return {
            cancelled: false,
            message: 'Scanner Port Is Busy Or Disconnected. Close Any Other Tab Or App Using The Scanner And Try Again.',
        };
    }
    return {
        cancelled: false,
        message: 'Could Not Connect To The USB Scanner. Unplug And Replug The Cable, Then Try Again.',
    };
}

/**
 * PII-free signal quality check for unrecognized raw serial frames.
 *
 * When a USB-COM scanner is wired at a different baud rate (for example 115200
 * while opened at 9600), incoming bytes arrive as garbled high-bit framing
 * errors. Detecting a low printable-ASCII ratio tells staff immediately to
 * switch baud rate without ever logging or persisting personal ID text.
 */
export function diagnoseRawScanPayload(raw) {
    if (!raw || typeof raw !== 'string') {
        return { byteLength: 0, printableRatio: 0, likelyBaudMismatch: false, isNoRead: false, suggestion: '' };
    }
    const stripped = raw.replace(/[\x00-\x20\x7F]+/g, '').toUpperCase();
    if (ESEEK_NO_READ_RE.test(stripped)) {
        const isMag = stripped === 'NR' || stripped === 'ND';
        return {
            byteLength: raw.length,
            printableRatio: 1,
            likelyBaudMismatch: false,
            isNoRead: true,
            suggestion: isMag
                ? 'MagStripe Could Not Read Card - Swipe Smoothly With The Magnetic Stripe Facing The Reader Head.'
                : 'Barcode Slot Could Not Read Card - Flip The ID So The Back Barcode Faces The Sensor And Slide Smoothly.',
        };
    }
    const byteLength = raw.length;
    let printable = 0;
    for (let i = 0; i < byteLength; i += 1) {
        const code = raw.charCodeAt(i);
        if (
            (code >= 0x20 && code <= 0x7E)
            || code === 0x02 || code === 0x03 || code === 0x04
            || code === 0x09 || code === 0x0A || code === 0x0D
            || code === 0x1C || code === 0x1D || code === 0x1E
        ) {
            printable += 1;
        }
    }
    const printableRatio = byteLength > 0 ? printable / byteLength : 0;
    const likelyBaudMismatch = byteLength >= 8 && printableRatio < 0.65;
    const suggestion = likelyBaudMismatch
        ? `Received ${byteLength} Bytes Of Unreadable Data - Scanner Baud Rate Likely Does Not Match. Try Switching Between 9600 And 115200.`
        : 'Scanner Data Received But Not Recognized As An ID. Try Scanning The Back Barcode Or MagStripe Again.';
    return { byteLength, printableRatio, likelyBaudMismatch, isNoRead: false, suggestion };
}

/**
 * Accumulates chunked text from a serial reader into complete scan payloads.
 *
 * At 9600 baud, a 500-byte PDF417 AAMVA record arrives over ~520ms in small
 * USB packets. Flushing on ETX/EOT or after an idle pause (default 350ms)
 * ensures the full record arrives before parsing, then clears the buffer.
 */
export function createScanStreamAccumulator({ onFrame, idleMs = 350, maxBytes = 16384 } = {}) {
    let buffer = '';
    let timer = null;

    const clearTimer = () => {
        if (timer !== null) {
            clearTimeout(timer);
            timer = null;
        }
    };

    const emitIfUseful = (raw) => {
        if (!raw || NOISE_ONLY.test(raw)) return;
        const compact = raw.replace(/[\x00-\x20\x7F]+/g, '').toUpperCase();
        if (raw.length < 4 && !ESEEK_NO_READ_RE.test(compact)) return;
        if (typeof onFrame === 'function') onFrame(raw);
    };

    const flush = () => {
        clearTimer();
        if (!buffer) return;
        const payload = buffer;
        buffer = '';
        emitIfUseful(payload);
    };

    const push = (chunk) => {
        if (!chunk || typeof chunk !== 'string') return;
        buffer += chunk;
        if (buffer.length > maxBytes) {
            buffer = buffer.slice(-maxBytes);
        }

        // Flush any explicitly terminated frames (ETX 0x03 / EOT 0x04) immediately.
        while (FRAME_TERMINATORS.test(buffer)) {
            const idx = buffer.search(FRAME_TERMINATORS);
            const frame = buffer.slice(0, idx);
            buffer = buffer.slice(idx + 1);
            emitIfUseful(frame);
        }

        clearTimer();
        if (buffer) {
            timer = setTimeout(flush, idleMs);
        }
    };

    const clear = () => {
        clearTimer();
        buffer = '';
    };

    return { push, flush, clear, dispose: clear };
}

/**
 * Stateful Web Serial scanner controller for a single connected USB ID reader.
 */
export function createSerialScanner({
    serial = typeof navigator !== 'undefined' ? navigator.serial : null,
    onPayload,
    onStatusChange,
    onError,
    idleMs = 350,
} = {}) {
    let activePort = null;
    let activeReader = null;
    let readingLoop = null;
    let closing = false;
    const ackWaiters = new Set();
    let state = {
        status: 'disconnected', // 'disconnected' | 'connecting' | 'connected'
        deviceLabel: '',
        baudRate: DEFAULT_BAUD_RATE,
        usbVendorId: null,
        usbProductId: null,
    };

    const accumulator = createScanStreamAccumulator({
        idleMs,
        onFrame: (payload) => {
            if (typeof onPayload === 'function') onPayload(payload);
        },
    });

    const emitState = (next) => {
        state = { ...state, ...next };
        if (typeof onStatusChange === 'function') onStatusChange({ ...state });
    };

    const handleHardwareDisconnect = (event) => {
        if (!activePort) return;
        if (event && event.target && event.target !== activePort) return;
        disconnect().catch(() => {});
    };

    if (serial && typeof serial.addEventListener === 'function') {
        serial.addEventListener('disconnect', handleHardwareDisconnect);
    }

    const startReadLoop = async (port) => {
        const decoder = new TextDecoder('utf-8', { fatal: false });
        try {
            while (!closing && port.readable) {
                const reader = port.readable.getReader();
                activeReader = reader;
                try {
                    while (!closing) {
                        const { value, done } = await reader.read();
                        if (done) break;
                        if (value && value.byteLength) {
                            if (ackWaiters.size > 0) {
                                for (let i = 0; i < value.byteLength; i += 1) {
                                    if (value[i] === 0x06 || value[i] === 0x15) {
                                        const isAck = value[i] === 0x06;
                                        for (const resolve of Array.from(ackWaiters)) {
                                            ackWaiters.delete(resolve);
                                            resolve(isAck);
                                        }
                                        break;
                                    }
                                }
                            }
                            const text = decoder.decode(value, { stream: true });
                            if (text) accumulator.push(text);
                        }
                    }
                } finally {
                    try { reader.releaseLock(); } catch (_err) { /* already released */ }
                    if (activeReader === reader) activeReader = null;
                }
            }
        } catch (err) {
            if (!closing) {
                const classified = classifySerialError(err);
                if (!classified.cancelled && typeof onError === 'function') {
                    onError(classified.message);
                }
            }
        } finally {
            const tail = decoder.decode();
            if (tail && !closing) accumulator.push(tail);
            accumulator.clear();
            if (!closing && activePort === port) {
                activePort = null;
                emitState({
                    status: 'disconnected',
                    deviceLabel: '',
                    usbVendorId: null,
                    usbProductId: null,
                });
            }
        }
    };

    const openPort = async (port, requestedBaudRate, { silent = false } = {}) => {
        const info = describeSerialPort(port);
        const baudRate = normalizeBaudRate(requestedBaudRate, info.defaultBaudRate);

        await disconnect();
        closing = false;
        emitState({
            status: 'connecting',
            deviceLabel: info.label,
            baudRate,
            usbVendorId: info.usbVendorId,
            usbProductId: info.usbProductId,
        });

        try {
            // Only open if not already opened by a previous handle.
            if (!port.readable) {
                await port.open({
                    baudRate,
                    dataBits: 8,
                    stopBits: 1,
                    parity: 'none',
                    flowControl: 'none',
                });
            }
            if (typeof port.setSignals === 'function') {
                await port.setSignals({ dataTerminalReady: true, requestToSend: true }).catch(() => {});
            }
            activePort = port;
            emitState({
                status: 'connected',
                deviceLabel: info.label,
                baudRate,
                usbVendorId: info.usbVendorId,
                usbProductId: info.usbProductId,
            });
            readingLoop = startReadLoop(port);
            return { ok: true, state: { ...state } };
        } catch (err) {
            activePort = null;
            emitState({
                status: 'disconnected',
                deviceLabel: '',
                usbVendorId: null,
                usbProductId: null,
            });
            const classified = classifySerialError(err);
            if (!silent && !classified.cancelled && typeof onError === 'function') {
                onError(classified.message);
            }
            return { ok: false, cancelled: classified.cancelled, error: classified.message };
        }
    };

    const connect = async ({ port = null, baudRate = null } = {}) => {
        if (!serial || typeof serial.requestPort !== 'function') {
            const msg = 'Direct USB Scanner Connection Requires Chrome Or Edge.';
            if (typeof onError === 'function') onError(msg);
            return { ok: false, cancelled: false, error: msg };
        }
        try {
            const chosen = port || await serial.requestPort();
            return await openPort(chosen, baudRate);
        } catch (err) {
            const classified = classifySerialError(err);
            if (!silent && !classified.cancelled && typeof onError === 'function') {
                onError(classified.message);
            }
            return { ok: false, cancelled: classified.cancelled, error: classified.message };
        }
    };

    const reconnectAuthorized = async ({ baudRate = null } = {}) => {
        if (activePort && state.status === 'connected') {
            return { ok: true, alreadyConnected: true, state: { ...state } };
        }
        if (!serial || typeof serial.getPorts !== 'function') return { ok: false, none: true };
        try {
            const ports = await serial.getPorts();
            const chosen = selectPreferredPort(ports);
            if (!chosen) return { ok: false, none: true };
            // Background auto-reconnect must stay quiet when a previously-authorized
            // USB/Bluetooth serial port is unplugged, busy in another tab, or operating
            // in Bluetooth HID keyboard mode; explicit connect() still reports errors.
            return await openPort(chosen, baudRate, { silent: true });
        } catch (_err) {
            return { ok: false, none: true };
        }
    };

    const changeBaudRate = async (nextBaudRate) => {
        const baudRate = normalizeBaudRate(nextBaudRate, state.baudRate);
        if (!activePort) {
            emitState({ baudRate });
            return { ok: true, state: { ...state } };
        }
        const port = activePort;
        await disconnect();
        return openPort(port, baudRate);
    };

    const disconnect = async () => {
        closing = true;
        accumulator.clear();
        const reader = activeReader;
        const loop = readingLoop;
        const port = activePort;
        activeReader = null;
        readingLoop = null;
        activePort = null;

        if (reader) {
            try { await reader.cancel(); } catch (_err) { /* already cancelled */ }
        }
        if (loop) {
            try { await loop; } catch (_err) { /* already settled */ }
        }
        if (port && typeof port.close === 'function') {
            try { await port.close(); } catch (_err) { /* already closed */ }
        }
        emitState({
            status: 'disconnected',
            deviceLabel: '',
            usbVendorId: null,
            usbProductId: null,
        });
    };

    const dispose = async () => {
        if (serial && typeof serial.removeEventListener === 'function') {
            serial.removeEventListener('disconnect', handleHardwareDisconnect);
        }
        await disconnect();
        accumulator.dispose();
    };

    const sendCommand = async (commandText) => {
        if (!activePort || !activePort.writable) {
            return { ok: false, error: 'Scanner Port Is Not Writable.' };
        }
        const writer = activePort.writable.getWriter();
        try {
            const bytes = new TextEncoder().encode(String(commandText || ''));
            await writer.write(bytes);
            return { ok: true };
        } catch (err) {
            const classified = classifySerialError(err);
            return { ok: false, error: classified.message };
        } finally {
            try { writer.releaseLock(); } catch (_err) { /* already released */ }
        }
    };

    const pingESeek = async (timeoutMs = 700) => {
        if (!activePort || !activePort.writable) {
            return { ok: false, ack: false, error: 'USB Slot Scanner Is Not Connected.' };
        }
        return new Promise(async (resolve) => {
            let settled = false;
            const finish = (ack, error = '') => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                ackWaiters.delete(onReply);
                resolve({ ok: ack, ack, error });
            };
            const onReply = (isAck) => finish(Boolean(isAck));
            const timer = setTimeout(() => finish(false, 'No Ping Reply From Slot Reader (Check Baud Rate Or Cable).'), timeoutMs);
            ackWaiters.add(onReply);
            const sent = await sendCommand(ESEEK_PING_CMD);
            if (!sent.ok) finish(false, sent.error);
        });
    };

    return {
        connect,
        reconnectAuthorized,
        changeBaudRate,
        sendCommand,
        pingESeek,
        disconnect,
        dispose,
        getState: () => ({ ...state }),
    };
}

/**
 * Shared browser-tab Web Serial session with priority payload routing.
 *
 * A single serial port can only be opened once per tab; opening it inside both
 * the Members page toolbar and AddMemberModal would fail with "Port Is Busy".
 * This coordinator keeps ONE live connection across the whole tab, broadcasts
 * connection status/errors/activity to every subscriber, and routes each
 * scanned ID payload exclusively to the highest-priority active subscriber
 * (e.g. AddMemberModal at priority 10 beats the Members list at priority 1).
 */
export function createSharedSerialSession({
    serial = typeof navigator !== 'undefined' ? navigator.serial : null,
    idleMs = 350,
} = {}) {
    const subscribers = new Set();
    let lastActivity = null;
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

    const notifyActivity = (activity) => {
        lastActivity = activity;
        for (const sub of Array.from(subscribers)) {
            if (typeof sub.onActivity === 'function') {
                try { sub.onActivity({ ...activity }); } catch (_err) { /* isolate subscriber */ }
            }
        }
    };

    const scanner = createSerialScanner({
        serial,
        idleMs,
        onPayload: (payload) => {
            const diag = diagnoseRawScanPayload(payload);
            notifyActivity({
                byteLength: diag.byteLength,
                printableRatio: diag.printableRatio,
                likelyBaudMismatch: diag.likelyBaudMismatch,
                at: Date.now(),
            });

            // Deliver to the highest-priority subscriber that registered onPayload.
            let target = null;
            for (const sub of subscribers) {
                if (typeof sub.onPayload !== 'function') continue;
                if (!target || sub.priority >= target.priority) target = sub;
            }
            if (target) {
                target.onPayload(payload, diag);
            }
        },
        onStatusChange: (nextState) => {
            if (nextState.status === 'connected') lastError = '';
            notifyStatus(nextState);
        },
        onError: notifyError,
    });

    const subscribe = ({ onPayload, onStatusChange, onError, onActivity, priority = 0 } = {}) => {
        const entry = { onPayload, onStatusChange, onError, onActivity, priority };
        subscribers.add(entry);
        if (typeof onStatusChange === 'function') {
            onStatusChange(scanner.getState());
        }
        if (lastError && typeof onError === 'function') {
            onError(lastError);
        }
        if (lastActivity && typeof onActivity === 'function') {
            onActivity({ ...lastActivity });
        }
        return () => {
            subscribers.delete(entry);
        };
    };

    return {
        subscribe,
        connect: (opts) => {
            lastError = '';
            return scanner.connect(opts);
        },
        reconnectAuthorized: (opts) => {
            const cur = scanner.getState();
            if (cur.status === 'connected' || cur.status === 'connecting') {
                return Promise.resolve({ ok: true, state: cur, reused: true });
            }
            return scanner.reconnectAuthorized(opts);
        },
        changeBaudRate: (rate) => scanner.changeBaudRate(rate),
        sendCommand: (cmd) => scanner.sendCommand(cmd),
        pingESeek: (timeoutMs) => scanner.pingESeek(timeoutMs),
        disconnect: () => {
            lastError = '';
            return scanner.disconnect();
        },
        dispose: () => {
            subscribers.clear();
            return scanner.dispose();
        },
        getState: () => scanner.getState(),
        getLastActivity: () => (lastActivity ? { ...lastActivity } : null),
    };
}

let sharedSessionSingleton = null;

/** Singleton Web Serial session shared across Club Commander surfaces in one browser tab. */
export function getSharedSerialScanner() {
    if (!sharedSessionSingleton) {
        sharedSessionSingleton = createSharedSerialSession();
    }
    return sharedSessionSingleton;
}

