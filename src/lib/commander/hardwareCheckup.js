/**
 * 5-Minute Room Hardware Checkup Diagnostic Suite
 *
 * Pure deterministic evaluator for pre-opening poker room hardware & network
 * readiness across 5 operational pillars:
 *  1. network_realtime     — Network & Realtime Latency (< 300ms pass, < 800ms warn, else fail)
 *  2. display_tv_sync      — Wall Display & TV Sync Check
 *  3. thermal_printer      — Direct ESC/POS Thermal Receipt Printer (WebUSB / WebSerial / Browser Print)
 *  4. barcode_nfc_scanner  — ID Barcode & Web NFC Reader Readiness
 *  5. offline_idb_storage  — Offline IndexedDB Queue & Local Persistence Check
 *
 * 100% pure & SSR/Node safe (never touches browser globals directly).
 */

export const HARDWARE_CHECKUP_STEPS = Object.freeze([
  Object.freeze({
    id: 'network_realtime',
    title: 'Network & Realtime Latency',
    category: 'Connectivity',
    weight: 25,
    description: 'Probes Live Commander API Latency And Realtime Channel Health (< 300ms Pass, < 800ms Warn).',
    remediation: 'Connect The Desk Station To Wired Ethernet Or Dedicated 5GHz Room Wi-Fi And Allow Outbound WSS.',
  }),
  Object.freeze({
    id: 'display_tv_sync',
    title: 'Wall Display & TV Sync Check',
    category: 'Displays',
    weight: 20,
    description: 'Confirms Paired Wall Displays And Table Tablets Report Active 2-Minute Heartbeats.',
    remediation: 'Open Displays Hub To Trigger Remote Reload All Displays Or Verify HDMI And Kiosk Browser Power.',
  }),
  Object.freeze({
    id: 'thermal_printer',
    title: 'Direct ESC/POS Thermal Receipt Printer',
    category: 'Printing',
    weight: 20,
    description: 'Reports Existing Printer Connections And Supported Print Interfaces Without Sending A Test Print.',
    remediation: 'Connect The Desk Printer In Print Settings And Verify A Test Print Before Opening The Room.',
  }),
  Object.freeze({
    id: 'barcode_nfc_scanner',
    title: 'ID Barcode & Web NFC Reader Readiness',
    category: 'Check-In',
    weight: 15,
    description: 'Reports NFC, Camera, And Keyboard Input Support; A Successful Scan Requires Separate Verification.',
    remediation: 'Use The Hardware Scanner Diagnostics In Settings To Verify A Scan On This Terminal.',
  }),
  Object.freeze({
    id: 'offline_idb_storage',
    title: 'Offline IndexedDB Queue & Local Persistence',
    category: 'Continuity',
    weight: 20,
    description: 'Inspects Storage Capabilities And Pending Queue Counts Without Writing Or Replaying Queued Actions.',
    remediation: 'Disable Private/Incognito Browsing And Enable Site Storage Permissions So Offline Queues Persist.',
  }),
]);

const VALID_STATUSES = new Set(['pass', 'warn', 'fail', 'pending']);

/**
 * Classifies live network/API round-trip latency in milliseconds.
 * < 300ms -> 'pass', < 800ms -> 'warn', >= 800ms or error -> 'fail'.
 * @param {number | null | undefined} latencyMs
 * @param {boolean} [ok]
 * @returns {'pass' | 'warn' | 'fail'}
 */
export function classifyNetworkLatency(latencyMs, ok = true) {
  if (!ok) return 'fail';
  const ms = Number(latencyMs);
  if (!Number.isFinite(ms) || ms < 0) return 'fail';
  if (ms < 300) return 'pass';
  if (ms < 800) return 'warn';
  return 'fail';
}

function resolveStepResult(step, rawInput) {
  if (typeof rawInput === 'string') {
    const normalized = rawInput.trim().toLowerCase();
    const status = VALID_STATUSES.has(normalized) ? normalized : 'pending';
    return { status, detail: defaultDetailForStatus(step.id, status) };
  }

  const input = rawInput && typeof rawInput === 'object' ? rawInput : null;
  if (!input) {
    return { status: 'pending', detail: 'Not Yet Tested' };
  }

  const explicitStatus = typeof input.status === 'string' ? input.status.trim().toLowerCase() : '';
  if (VALID_STATUSES.has(explicitStatus)) {
    return {
      status: explicitStatus,
      detail: typeof input.detail === 'string' && input.detail.trim()
        ? input.detail.trim()
        : defaultDetailForStatus(step.id, explicitStatus),
    };
  }

  switch (step.id) {
    case 'network_realtime': {
      const ok = input.ok !== false;
      const status = classifyNetworkLatency(input.latencyMs, ok);
      const ms = Number(input.latencyMs);
      const detail = input.detail || (
        !ok
          ? 'Health Endpoint Unreachable Or Degraded'
          : Number.isFinite(ms)
            ? `${Math.round(ms)}ms API Round-Trip Latency`
            : 'Latency Measurement Unavailable'
      );
      return { status, detail };
    }

    case 'display_tv_sync': {
      const total = Number(input.totalDisplays ?? input.total ?? 0);
      const online = Number(input.onlineCount ?? input.online ?? 0);
      const offline = Number(input.offlineCount ?? input.offline ?? Math.max(0, total - online));
      const realtimeError = input.realtimeStatus === 'error';

      if (realtimeError || (total > 0 && online === 0 && offline > 0)) {
        return {
          status: 'fail',
          detail: input.detail || (realtimeError
            ? 'Realtime Sync Disconnected'
            : `All ${offline} Paired Displays Offline`),
        };
      }
      if (total > 0 && offline === 0) {
        return {
          status: 'pass',
          detail: input.detail || `${online} Of ${total} Displays Online & Synced`,
        };
      }
      if (total > 0 && offline > 0) {
        return {
          status: 'warn',
          detail: input.detail || `${online} Online · ${offline} Offline`,
        };
      }
      return {
        status: 'warn',
        detail: input.detail || 'No Wall Displays Paired Yet',
      };
    }

    case 'thermal_printer': {
      if (input.probeError) {
        return { status: 'fail', detail: 'Printer Connection Check Failed; Connection Not Verified' };
      }
      if (input.connected === true) {
        return { status: 'pass', detail: 'Printer Connection Reported; Test Print Not Performed' };
      }
      const webUsb = Boolean(input.webUsb);
      const webSerial = Boolean(input.webSerial);
      const browserPrint = input.browserPrint === true;
      if (webUsb || webSerial) {
        const modes = [webUsb ? 'WebUSB' : null, webSerial ? 'WebSerial' : null].filter(Boolean).join(' & ');
        return {
          status: 'warn',
          detail: input.detail || `${modes} Supported; Printer Connection Not Verified`,
        };
      }
      if (browserPrint) {
        return {
          status: 'warn',
          detail: input.detail || 'Browser Print Available; Printer Connection Not Verified',
        };
      }
      return {
        status: 'fail',
        detail: input.detail || 'No Print Interface Detected',
      };
    }

    case 'barcode_nfc_scanner': {
      const webNfc = Boolean(input.webNfc);
      const mediaDevices = Boolean(input.mediaDevices);
      const keyboardInput = input.keyboardInput === true;
      if (webNfc || mediaDevices || keyboardInput) {
        const caps = [
          webNfc ? 'Web NFC' : null,
          mediaDevices ? 'Camera API' : null,
          keyboardInput ? 'Keyboard Input' : null,
        ].filter(Boolean).join(' + ');
        return {
          status: 'warn',
          detail: input.detail || `${caps} Supported; Scanner Not Verified`,
        };
      }
      return {
        status: 'fail',
        detail: input.detail || 'No Barcode Or NFC Input Detected',
      };
    }

    case 'offline_idb_storage': {
      if (input.probeError) {
        return { status: 'fail', detail: 'Offline Queue Check Failed; Persistent Writes Not Verified' };
      }
      const idbAvailable = Boolean(input.idbAvailable);
      const localStorageAvailable = Boolean(input.localStorageAvailable);
      const pendingCount = Number(input.pendingCount ?? 0);
      if (idbAvailable) {
        return {
          status: 'warn',
          detail: input.detail || `IndexedDB API Available (${pendingCount} Queued); Persistent Writes Not Verified`,
        };
      }
      if (localStorageAvailable) {
        return {
          status: 'warn',
          detail: input.detail || `LocalStorage Fallback Available (${pendingCount} Queued); Persistent Writes Not Verified`,
        };
      }
      return {
        status: 'fail',
        detail: input.detail || 'Offline Storage Blocked Or Unavailable',
      };
    }

    default:
      return { status: 'pending', detail: 'Not Yet Tested' };
  }
}

function defaultDetailForStatus(stepId, status) {
  if (status === 'pass') return 'Check Passed';
  if (status === 'warn') return 'Passed With Advisory';
  if (status === 'fail') return 'Action Required';
  return stepId ? 'Not Yet Tested' : 'Pending';
}

/**
 * Evaluates raw or pre-classified hardware checkup probe results into a normalized
 * readiness score (0-100), overall operational status, and per-check breakdown.
 *
 * @param {Record<string, string | object>} [results]
 * @returns {{
 *   readinessScore: number,
 *   status: 'ready' | 'degraded' | 'action_required',
 *   passedCount: number,
 *   warnCount: number,
 *   failedCount: number,
 *   totalCount: number,
 *   items: Array<{
 *     id: string,
 *     title: string,
 *     category: string,
 *     weight: number,
 *     status: 'pass' | 'warn' | 'fail' | 'pending',
 *     points: number,
 *     detail: string,
 *     remediation: string | null
 *   }>
 * }}
 */
export function evaluateHardwareCheckup(results = {}) {
  const inputMap = results && typeof results === 'object' ? results : {};
  let totalPoints = 0;
  let totalWeight = 0;
  let passedCount = 0;
  let warnCount = 0;
  let failedCount = 0;
  let pendingCount = 0;

  const items = HARDWARE_CHECKUP_STEPS.map((step) => {
    totalWeight += step.weight;
    const resolved = resolveStepResult(step, inputMap[step.id]);
    let points = 0;

    if (resolved.status === 'pass') {
      points = step.weight;
      passedCount += 1;
    } else if (resolved.status === 'warn') {
      points = Math.round(step.weight * 0.5);
      warnCount += 1;
    } else if (resolved.status === 'fail') {
      points = 0;
      failedCount += 1;
    } else {
      points = 0;
      pendingCount += 1;
    }

    totalPoints += points;

    return {
      id: step.id,
      title: step.title,
      category: step.category,
      weight: step.weight,
      status: resolved.status,
      points,
      detail: resolved.detail,
      remediation: resolved.status === 'pass' ? null : step.remediation,
    };
  });

  const readinessScore = totalWeight > 0
    ? Math.max(0, Math.min(100, Math.round((totalPoints / totalWeight) * 100)))
    : 0;

  let status = 'ready';
  if (failedCount > 0 || readinessScore < 60) {
    status = 'action_required';
  } else if (warnCount > 0 || pendingCount > 0 || readinessScore < 90) {
    status = 'degraded';
  }

  return {
    readinessScore,
    status,
    passedCount,
    warnCount,
    failedCount,
    totalCount: HARDWARE_CHECKUP_STEPS.length,
    items,
  };
}

export default {
  HARDWARE_CHECKUP_STEPS,
  classifyNetworkLatency,
  evaluateHardwareCheckup,
};
