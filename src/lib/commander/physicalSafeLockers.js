/**
 * Physical Numbered Safe-Deposit / Chip Lockers (`Box #1` - `Box #200`)
 * Dual-Key Custody & Monthly Rental Billing Engine (Phase 3 - Item #5)
 *
 * Enforces:
 *  - Deterministic `Box #1`..`Box #200` numbering & tier validation (`standard`, `large`, `vip_vault`)
 *  - >90-day inactivity dormancy flag (`evaluateSafeLockerDormancy`)
 *  - Dual-key open custody invariant: EITHER two distinct staff IDs (`staff_id !== witness_staff_id`)
 *    OR verified patron QR + active government ID (`qr_and_id` with non-expired ID check)
 *  - Monthly rental cycle advance via pure `businessDate` helpers
 */
import { addDaysToKey, businessDateKey, isDateKey } from './businessDate';

export const LOCKER_DORMANT_DAYS = 90;
export const MAX_LOCKER_BANK_SIZE = 200;
export const VALID_LOCKER_TIERS = Object.freeze(['standard', 'large', 'vip_vault']);
export const VALID_LOCKER_STATUSES = Object.freeze([
  'available',
  'assigned',
  'delinquent_hold',
  'dormant_review',
  'maintenance',
]);

const DAY_MS = 24 * 60 * 60 * 1000;

/** @param {unknown} numOrLabel */
export function formatSafeLockerNumber(numOrLabel) {
  const raw = String(numOrLabel ?? '').trim();
  const digits = raw.replace(/\D/g, '');
  if (digits) {
    const n = Number(digits);
    if (Number.isInteger(n) && n >= 1 && n <= 9999) {
      return `Box #${n}`;
    }
  }
  return raw.slice(0, 32);
}

/**
 * Generate a contiguous bank of physical lockers (e.g. `Box #1` through `Box #50`, capped at 200).
 * @param {Record<string, any>} [opts]
 */
export function buildProvisionedLockerBank({
  venueId = null,
  startNumber = 1,
  count = 25,
  tierSize = 'standard',
  monthlyRateCents = 5000,
} = {}) {
  const vid = Number(venueId);
  if (!Number.isInteger(vid) || vid <= 0) {
    throw new Error('Valid Venue ID Is Required To Provision Safe Lockers');
  }
  const start = Math.trunc(Number(startNumber) || 1);
  const qty = Math.trunc(Number(count) || 0);
  if (start < 1 || qty < 1 || start + qty - 1 > MAX_LOCKER_BANK_SIZE) {
    throw new Error(`Safe Locker Bank Must Stay Within Box #1 Through Box #${MAX_LOCKER_BANK_SIZE}`);
  }
  const tier = VALID_LOCKER_TIERS.includes(tierSize) ? tierSize : 'standard';
  const rate = Math.max(0, Math.round(Number(monthlyRateCents) || 0));

  const rows = [];
  for (let n = start; n < start + qty; n += 1) {
    rows.push({
      venue_id: vid,
      locker_number: formatSafeLockerNumber(n),
      tier_size: tier,
      status: 'available',
      monthly_rate_cents: rate,
    });
  }
  return rows;
}

/**
 * Evaluate >90-day inactivity dormancy and billing delinquency on a locker row.
 * @param {any} locker
 * @param {Record<string, any>} [opts]
 */
export function evaluateSafeLockerDormancy(locker, { now = new Date(), timeZone = undefined } = {}) {
  if (!locker || typeof locker !== 'object') {
    return { is_dormant: false, days_since_access: 0, is_billing_due: false };
  }
  const assignedStatuses = new Set(['assigned', 'delinquent_hold', 'dormant_review']);
  if (!assignedStatuses.has(String(locker.status || ''))) {
    return { is_dormant: false, days_since_access: 0, is_billing_due: false };
  }

  const nowDate = now instanceof Date ? now : new Date(now);
  const nowMs = nowDate.getTime();
  const anchorIso = locker.last_accessed_at || locker.assigned_at || locker.created_at || null;
  const anchorMs = anchorIso ? new Date(anchorIso).getTime() : NaN;
  const daysSinceAccess = Number.isFinite(anchorMs) && anchorMs <= nowMs
    ? Math.floor((nowMs - anchorMs) / DAY_MS)
    : 0;

  const todayKey = businessDateKey(nowDate, timeZone);
  const nextBill = typeof locker.next_billing_date === 'string' ? locker.next_billing_date.trim() : '';
  const isBillingDue = Boolean(isDateKey(nextBill) && todayKey && nextBill <= todayKey);

  return {
    is_dormant: daysSinceAccess > LOCKER_DORMANT_DAYS || locker.status === 'dormant_review',
    days_since_access: daysSinceAccess,
    is_billing_due: isBillingDue,
  };
}

/**
 * Validate dual-key custody before opening an assigned physical safe locker:
 *  - Delinquent-hold lockers cannot be opened until rental hold is cleared (unless manager override with witness).
 *  - Requires EITHER:
 *      (a) Two distinct staff members (`staffId !== witnessStaffId`), OR
 *      (b) Verified patron QR scan + active non-expired government ID (`patronQrVerified && patronIdActive`).
 * @param {Record<string, any>} [opts]
 */
export function validateDualKeyLockerAccess({
  locker = null,
  staffId = null,
  witnessStaffId = null,
  patronVerifiedMethod = 'qr_and_id',
  patronQrVerified = false,
  patronIdActive = false,
  allowDelinquentManagerOverride = false,
} = {}) {
  if (!locker || typeof locker !== 'object') {
    return { ok: false, code: 'LOCKER_NOT_FOUND', error: 'Physical Safe Locker Record Not Found' };
  }
  if (locker.status === 'available' || !locker.member_id) {
    return { ok: false, code: 'LOCKER_UNASSIGNED', error: 'Cannot Open An Unassigned Locker Under Patron Custody' };
  }
  if (locker.status === 'maintenance') {
    return { ok: false, code: 'LOCKER_MAINTENANCE', error: 'Locker Is Under Physical Maintenance Lockout' };
  }
  if (locker.status === 'delinquent_hold' && !allowDelinquentManagerOverride) {
    return {
      ok: false,
      code: 'LOCKER_DELINQUENT_HOLD',
      error: 'Locker Rental Is Delinquent - Collect Monthly Rental Or Provide Dual-Staff Manager Override',
    };
  }

  const cleanStaffId = String(staffId || '').trim();
  const cleanWitnessId = witnessStaffId ? String(witnessStaffId).trim() : '';

  if (!cleanStaffId) {
    return { ok: false, code: 'STAFF_REQUIRED', error: 'Primary Cage Or Floor Staff ID Is Required' };
  }

  if (cleanWitnessId && cleanWitnessId === cleanStaffId) {
    return {
      ok: false,
      code: 'SAME_STAFF_DUAL_KEY_FORBIDDEN',
      error: 'Dual-Key Witness Staff Must Be A Different Employee Than Primary Staff',
    };
  }

  const hasTwoDistinctStaff = Boolean(cleanWitnessId && cleanWitnessId !== cleanStaffId);
  const hasVerifiedPatronDualKey = Boolean(patronQrVerified && patronIdActive);

  if (!hasTwoDistinctStaff && !hasVerifiedPatronDualKey) {
    return {
      ok: false,
      code: 'DUAL_KEY_VERIFICATION_REQUIRED',
      error: 'Dual-Key Access Requires Either A Second Witness Staff Member Or Verified Patron QR + Active Government ID',
    };
  }

  const method = hasTwoDistinctStaff && hasVerifiedPatronDualKey
    ? 'dual_staff_and_patron_qr_id'
    : hasTwoDistinctStaff
      ? 'dual_staff_witness'
      : String(patronVerifiedMethod || 'qr_and_id').slice(0, 40);

  return {
    ok: true,
    patron_verified_method: method,
    witness_staff_id: hasTwoDistinctStaff ? cleanWitnessId : null,
  };
}

/**
 * Advance a locker's `next_billing_date` by 30 calendar days from current cycle (or today).
 * @param {string | null} [currentBillingDate]
 * @param {Record<string, any>} [opts]
 */
export function computeNextLockerBillingDate(currentBillingDate = null, { now = new Date(), timeZone = undefined } = {}) {
  const todayKey = businessDateKey(now, timeZone) || '';
  const baseKey = currentBillingDate && isDateKey(currentBillingDate) && currentBillingDate >= todayKey
    ? currentBillingDate
    : todayKey;
  return addDaysToKey(baseKey, 30);
}
