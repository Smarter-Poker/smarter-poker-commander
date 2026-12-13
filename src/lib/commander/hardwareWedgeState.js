/**
 * Lightweight shared burst-state and event-name module for Hardware Wedge detection.
 *
 * Kept separate from the full parser/detector in `hardwareWedge.js` so pages that
 * only listen for `HARDWARE_SCAN_EVENT` or guard shortcuts via `isHardwareWedgeBurstActive`
 * (like `/commander/cashier`) add ~0 kB to their First-Load JS bundle.
 */

export const HARDWARE_SCAN_EVENT = 'commander-hardware-scan';

let activeBurstUntilTs = 0;

export function markHardwareWedgeBurstUntil(untilTs) {
  activeBurstUntilTs = untilTs;
  if (typeof window !== 'undefined') window.__commanderWedgeBurstUntil = untilTs;
}

/**
 * True while a capture-phase hardware wedge burst (>= 2 rapid characters) is in flight.
 * Bubble-phase single-key page shortcuts (/, n, c, b, o, t, ?) check this so an incoming
 * Socket Mobile S740 QR or URL scan never triggers unrelated modals or waitlist calls.
 */
export function isHardwareWedgeBurstActive(now = Date.now()) {
  const winUntil = typeof window !== 'undefined' ? Number(window.__commanderWedgeBurstUntil || 0) : 0;
  return now <= Math.max(activeBurstUntilTs, winUntil);
}

export function resetHardwareWedgeBurstStateForTests() {
  activeBurstUntilTs = 0;
  if (typeof window !== 'undefined') window.__commanderWedgeBurstUntil = 0;
}
