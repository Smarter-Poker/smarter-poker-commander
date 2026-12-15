/**
 * Dealer Down vs. Time-Clock Reconciliation Engine (2026-12-15)
 *
 * Pure helper (zero Node/DB imports) that cross-checks `commander_time_clock`
 * shifts against `commander_dealer_rotations` downs to flag missed scans before
 * payroll or toke-pool close:
 *   1. STILL_DEALING_AFTER_CLOCK_OUT: dealer has an open rotation after clocking out
 *   2. SHIFT_WITHOUT_DOWNS: dealer clocked in >= 3 hours with zero scanned downs
 */

export const DEFAULT_MIN_SHIFT_MINUTES_WITHOUT_DOWN = 180;

function toMs(val) {
  if (!val) return NaN;
  const n = new Date(val).getTime();
  return Number.isFinite(n) ? n : NaN;
}

export function reconcileDealerDownsAndShifts({
  shifts = [],
  rotations = [],
  nowMs = Date.now(),
  minShiftMinutesWithoutDown = DEFAULT_MIN_SHIFT_MINUTES_WITHOUT_DOWN,
} = {}) {
  const shiftList = Array.isArray(shifts) ? shifts : [];
  const rotList = Array.isArray(rotations) ? rotations : [];
  const anomalies = [];

  for (const shift of shiftList) {
    if (!shift) continue;
    const staffId = shift.staff_id ? String(shift.staff_id) : null;
    const staffName = String(shift.staff_name || shift.display_name || 'Dealer').trim();
    const clockInMs = toMs(shift.clock_in);
    const clockOutMs = toMs(shift.clock_out);
    if (!Number.isFinite(clockInMs)) continue;

    const matchingRots = rotList.filter((r) => {
      if (!r) return false;
      if (staffId && r.staff_id && String(r.staff_id) === staffId) return true;
      if (staffId && r.dealer_id && shift.dealer_id && String(r.dealer_id) === String(shift.dealer_id)) return true;
      const rName = String(r.dealer_name || '').trim().toLowerCase();
      return Boolean(rName && staffName && rName === staffName.toLowerCase());
    });

    // 1. Open rotation still running after dealer clocked out
    if (Number.isFinite(clockOutMs)) {
      const openAfterOut = matchingRots.find((r) => !r.ended_at && toMs(r.started_at) <= clockOutMs + 5 * 60 * 1000);
      if (openAfterOut) {
        anomalies.push({
          type: 'STILL_DEALING_AFTER_CLOCK_OUT',
          staffId,
          dealerName: staffName,
          tableNumber: openAfterOut.table_number ?? null,
          shiftId: shift.id || null,
          rotationId: openAfterOut.id || null,
          message: `${staffName} Still Active At Table ${openAfterOut.table_number ?? '?'} After Clocking Out`,
        });
      }
    }

    // 2. Long shift (>= 3h) with zero scanned downs during the shift window
    const effectiveEndMs = Number.isFinite(clockOutMs) ? clockOutMs : nowMs;
    const shiftMinutes = Math.max(0, Math.floor((effectiveEndMs - clockInMs) / 60000));
    if (shiftMinutes >= minShiftMinutesWithoutDown) {
      const downsInShift = matchingRots.filter((r) => {
        const startMs = toMs(r.started_at);
        return Number.isFinite(startMs) && startMs >= clockInMs - 15 * 60 * 1000 && startMs <= effectiveEndMs + 15 * 60 * 1000;
      });
      if (downsInShift.length === 0) {
        const hours = (shiftMinutes / 60).toFixed(1);
        anomalies.push({
          type: 'SHIFT_WITHOUT_DOWNS',
          staffId,
          dealerName: staffName,
          tableNumber: null,
          shiftId: shift.id || null,
          rotationId: null,
          shiftMinutes,
          message: `${staffName} Clocked In ${hours}h With Zero Scanned Downs`,
        });
      }
    }
  }

  return {
    anomalies,
    checkedShifts: shiftList.length,
    checkedRotations: rotList.length,
  };
}
