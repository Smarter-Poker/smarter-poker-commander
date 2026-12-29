// @ts-check
/**
 * Floor Hardware Fleet Telemetry Reporter (Phase 6 - P6-03)
 *
 * Periodic 60-second client heartbeat that reads `navigator.getBattery()` when
 * available plus optional Star CloudPRNT / thermal printer status and posts to
 * `POST /api/system/hardware-fleet`.
 *
 * Strictly SSR-safe and non-throwing so it can be wired into print stations,
 * table tablets, and floor kiosks without risking unhandled rejections.
 */

export const DEFAULT_HEARTBEAT_INTERVAL_MS = 60000;

/**
 * @typedef {Object} BatterySample
 * @property {number | null} battery_pct
 * @property {boolean} is_charging
 */

/**
 * @typedef {Object} HardwareHeartbeatOptions
 * @property {number | string | null | undefined} venueId
 * @property {string} deviceKey
 * @property {string} [label]
 * @property {string} [deviceType]
 * @property {string | (() => string)} [printerStatus]
 * @property {boolean | (() => boolean)} [scannerConnected]
 * @property {string} [appVersion]
 * @property {((url: string, init?: RequestInit) => Promise<Response>) | null} [fetchImpl]
 * @property {Navigator | null} [navigatorRef]
 */

/**
 * @typedef {HardwareHeartbeatOptions & { intervalMs?: number }} HardwareReporterOptions
 */

/**
 * Read battery level and charging state via the Web Battery Status API when
 * available. Always resolves cleanly and never throws.
 *
 * @param {Navigator | null | undefined} [navigatorRef]
 * @returns {Promise<BatterySample>}
 */
export async function readBatterySample(navigatorRef) {
  try {
    const nav = navigatorRef !== undefined
      ? navigatorRef
      : (typeof navigator !== 'undefined' ? navigator : null);
    if (!nav || typeof (/** @type {any} */ (nav)).getBattery !== 'function') {
      return { battery_pct: null, is_charging: false };
    }
    const battery = await (/** @type {any} */ (nav)).getBattery();
    const rawLevel = Number(battery?.level);
    const batteryPct = Number.isFinite(rawLevel)
      ? Math.max(0, Math.min(100, Math.round(rawLevel * 100)))
      : null;
    return {
      battery_pct: batteryPct,
      is_charging: battery?.charging === true,
    };
  } catch {
    return { battery_pct: null, is_charging: false };
  }
}

/**
 * Build a sanitized hardware fleet heartbeat payload.
 *
 * @param {HardwareHeartbeatOptions} options
 * @param {BatterySample} battery
 */
export function buildHardwareHeartbeatPayload(options, battery) {
  const venueNum = Number(options.venueId);
  const rawPrinter = typeof options.printerStatus === 'function'
    ? options.printerStatus()
    : options.printerStatus;
  const rawScanner = typeof options.scannerConnected === 'function'
    ? options.scannerConnected()
    : options.scannerConnected;

  return {
    venue_id: Number.isInteger(venueNum) && venueNum > 0 ? venueNum : null,
    device_key: String(options.deviceKey || '').trim().slice(0, 128),
    label: String(options.label || options.deviceKey || 'Floor Device').trim().slice(0, 120),
    device_type: String(options.deviceType || 'tablet').trim().slice(0, 40),
    battery_pct: battery.battery_pct,
    is_charging: battery.is_charging === true,
    printer_status: String(rawPrinter || 'ready').trim().toLowerCase() || 'ready',
    scanner_connected: rawScanner === true,
    app_version: String(options.appVersion || process.env.NEXT_PUBLIC_APP_VERSION || 'commander-web').trim().slice(0, 64),
  };
}

/**
 * Send one hardware telemetry heartbeat to `POST /api/system/hardware-fleet`.
 * SSR-safe and non-throwing: returns `{ ok: boolean, skipped?: boolean }`.
 *
 * @param {HardwareHeartbeatOptions} options
 * @returns {Promise<{ ok: boolean, skipped?: boolean, status?: number }>}
 */
export async function sendHardwareFleetHeartbeat(options) {
  try {
    if (!options || !options.deviceKey) {
      return { ok: false, skipped: true };
    }
    const venueNum = Number(options.venueId);
    if (!Number.isInteger(venueNum) || venueNum <= 0) {
      return { ok: false, skipped: true };
    }
    if (typeof window === 'undefined' && !options.fetchImpl) {
      return { ok: false, skipped: true };
    }

    const battery = await readBatterySample(options.navigatorRef);
    const payload = buildHardwareHeartbeatPayload(options, battery);
    if (!payload.device_key || !payload.venue_id) {
      return { ok: false, skipped: true };
    }

    const requester = options.fetchImpl || (typeof fetch === 'function' ? fetch : null);
    if (!requester) {
      return { ok: false, skipped: true };
    }
    /** @type {Record<string, string>} */
    const headers = { 'Content-Type': 'application/json' };
    try {
      if (typeof localStorage !== 'undefined') {
        const staffSession = localStorage.getItem('commander_staff');
        if (staffSession) headers['x-staff-session'] = staffSession;
      }
    } catch { /* ignore storage access errors */ }

    const response = await requester('/api/system/hardware-fleet', {
      method: 'POST',
      headers,
      credentials: 'same-origin',
      body: JSON.stringify(payload),
    });

    return { ok: Boolean(response && response.ok), status: response?.status };
  } catch {
    return { ok: false };
  }
}

/**
 * Start a 60-second hardware fleet heartbeat loop. Sends an immediate initial
 * heartbeat and repeats every `intervalMs` (default 60,000 ms).
 * Returns a cleanup function that stops the interval. SSR-safe and non-throwing.
 *
 * @param {HardwareReporterOptions} options
 * @returns {() => void}
 */
export function startHardwareFleetReporter(options) {
  if (typeof window === 'undefined' && !options?.fetchImpl) {
    return () => {};
  }
  const intervalMs = Math.max(
    5000,
    Number(options?.intervalMs) || DEFAULT_HEARTBEAT_INTERVAL_MS
  );
  let stopped = false;

  const beat = () => {
    if (stopped) return;
    void sendHardwareFleetHeartbeat(options);
  };

  beat();
  const timerId = setInterval(beat, intervalMs);

  return () => {
    stopped = true;
    clearInterval(timerId);
  };
}
