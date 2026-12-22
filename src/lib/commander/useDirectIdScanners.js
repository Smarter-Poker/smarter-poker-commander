/**
 * The ID scanners that talk to the browser directly (2026-12-22): the M280
 * flatbed glass over WebUSB, and slot readers over Web Serial. Keyboard-type
 * scanners are not here; they type, and arrive through hardwareWedge.js.
 *
 * Both sessions are shared by the whole tab. The subscriber with the highest
 * priority gets a scan: Add Member and the Scan Or Enter ID window use 10, a
 * page waiting in the background uses 1.
 *
 * No ID detail is logged or stored here. Telemetry records only success, the
 * method and the timing.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  isWebSerialSupported,
  getSharedSerialScanner,
  normalizeBaudRate,
  DEFAULT_BAUD_RATE,
} from '@smarter-poker/commander-shared/lib/idscan/serialScanner.mjs';
import { isWebUsbSupported, getSharedFlatbedScanner } from '@smarter-poker/commander-shared/lib/idscan/m280Flatbed.mjs';
import { applyFlatbedAutoTrigger } from './flatbedAutoTrigger';
import { recordScannerTelemetryEvent, scanClockNow } from './scannerHealthTelemetry';
import { readFlatbedId } from './flatbedIdScan';

const BAUD_KEY = 'commander_id_scanner_baud';
const OFFLINE = Object.freeze({ status: 'disconnected', deviceLabel: '' });

function savedBaudRate() {
  try {
    return normalizeBaudRate(window.localStorage.getItem(BAUD_KEY), DEFAULT_BAUD_RATE);
  } catch {
    return DEFAULT_BAUD_RATE;
  }
}

export const isScannerLive = (state) => state?.status === 'connected' || state?.status === 'scanning';

/**
 * @param {object} o
 * @param {boolean} o.active        subscribe only while true
 * @param {number}  o.priority
 * @param {(raw: string) => void} o.onPayload           text from a slot reader
 * @param {(result: object) => void} o.onFlatbedResult  a readFlatbedId() result (never 'busy')
 * @param {(message: string) => void} [o.onDeviceError]
 * @param {() => boolean} [o.keepUnreadFront]           see readFlatbedId
 */
export default function useDirectIdScanners({
  active, priority, onPayload, onFlatbedResult, onDeviceError, keepUnreadFront,
}) {
  const [support, setSupport] = useState({ usb: false, serial: false, checked: false });
  const [flatbed, setFlatbed] = useState(OFFLINE);
  const [serial, setSerial] = useState(OFFLINE);
  const [decoding, setDecoding] = useState(false);
  const busyRef = useRef(false);
  const mountedRef = useRef(true);
  const handlers = useRef({});
  handlers.current = { onPayload, onFlatbedResult, onDeviceError, keepUnreadFront };

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const scanFlatbed = useCallback(async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setDecoding(true);
    const startedAt = scanClockNow();
    const log = (ev) => recordScannerTelemetryEvent({ scanner_type: 'eseek_m280', capture_ms: scanClockNow() - startedAt, ...ev });
    try {
      const result = await readFlatbedId(getSharedFlatbedScanner(), {
        keepUnreadFront: Boolean(handlers.current.keepUnreadFront?.()),
      });
      if (result.reason === 'busy') return;
      if (result.reason === 'hardware') log({ hardware_error: true, error_code: result.error });
      else if (!result.ok) log({ success: false, method: 'barcode', error_code: 'no_id_detected' });
      else log({ success: true, method: result.method || 'ocr' });
      if (mountedRef.current) handlers.current.onFlatbedResult?.(result);
    } catch {
      log({ hardware_error: true, error_code: 'flatbed_read_failed' });
      if (mountedRef.current) {
        handlers.current.onFlatbedResult?.({ ok: false, reason: 'hardware', error: 'The Flatbed Scan Did Not Finish. Try Again.' });
      }
    } finally {
      busyRef.current = false;
      if (mountedRef.current) setDecoding(false);
    }
  }, []);

  useEffect(() => {
    if (!active) return undefined;
    const usb = isWebUsbSupported();
    const canSerial = isWebSerialSupported();
    setSupport({ usb, serial: canSerial, checked: true });
    const undo = [];
    const report = (scannerType) => (msg) => {
      if (!msg) return;
      recordScannerTelemetryEvent({ hardware_error: true, method: 'barcode', scanner_type: scannerType, error_code: msg });
      handlers.current.onDeviceError?.(msg);
    };
    if (usb) {
      const session = getSharedFlatbedScanner();
      undo.push(session.subscribe({
        priority,
        onStatusChange: setFlatbed,
        onError: report('eseek_m280'),
        onCaptureButton: scanFlatbed,
        // Hands-free: an ID placed on the glass scans itself.
        onCardDetected: scanFlatbed,
      }));
      applyFlatbedAutoTrigger(session);
      session.reconnectAuthorized().catch(() => {});
    }
    if (canSerial) {
      const session = getSharedSerialScanner();
      undo.push(session.subscribe({
        priority,
        onPayload: (payload) => handlers.current.onPayload?.(payload),
        onStatusChange: setSerial,
        onError: report('usb_serial'),
      }));
      session.reconnectAuthorized({ baudRate: savedBaudRate() }).catch(() => {});
    }
    return () => { undo.forEach((off) => off()); };
  }, [active, priority, scanFlatbed]);

  // Pairing must start from a click, so these are called straight from buttons.
  const connectFlatbed = useCallback(() => getSharedFlatbedScanner().connect(), []);
  const connectSerial = useCallback(() => getSharedSerialScanner().connect({ baudRate: savedBaudRate() }), []);

  return { support, flatbed, serial, decoding, scanFlatbed, connectFlatbed, connectSerial };
}
