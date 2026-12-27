/**
 * Blocking Strict TypeScript Financial, Tax, Presence, Bag & Auth Contracts (P3-09)
 *
 * Compiled with `tsconfig.strict.json` (`strict: true`, `strictNullChecks: true`,
 * `noImplicitAny: true`) as part of `npm run typecheck`.
 */

/** Branded integer cents type preventing float dollars/cents confusion. */
export type CageCents = number & { readonly __brand: 'CageCents' };

export type StaffRole = 'owner' | 'manager' | 'cashier' | 'floor' | 'brush' | 'td' | 'dealer' | 'security';

export interface VerifiedStaffSession {
  readonly staffId: string;
  readonly userId: string | null;
  readonly venueId: number;
  readonly role: StaffRole;
  readonly displayName: string;
  readonly issuedAtMs: number;
  readonly expiresAtMs: number;
  readonly trainingOnly: boolean;
}

export type StaffGuardResult =
  | { readonly ok: true; readonly staff: VerifiedStaffSession }
  | { readonly ok: false; readonly status: 401 | 403; readonly code: string; readonly error: string };

export interface PkoBountySplitResult {
  readonly totalBountyCents: CageCents;
  readonly instantAwardCents: CageCents;
  readonly addedToHeadCents: CageCents;
  readonly oddCentAwardedInstant: boolean;
}

export const TITLE31_CTR_THRESHOLD_CENTS: CageCents = 1_000_000 as CageCents; // $10,000.00
export const TITLE31_MTL_THRESHOLD_CENTS: CageCents = 300_000 as CageCents;   // $3,000.00
export const IRS_W2G_NET_THRESHOLD_CENTS: CageCents = 500_000 as CageCents;   // $5,000.00 net poker tournament threshold

export interface Title31CashEvent {
  readonly id: string;
  readonly direction: 'cash_in' | 'cash_out';
  readonly amountCents: CageCents;
  readonly occurredAtMs: number;
}

export interface Rolling24hTitle31Assessment {
  readonly windowStartMs: number;
  readonly windowEndMs: number;
  readonly totalCashInCents: CageCents;
  readonly totalCashOutCents: CageCents;
  readonly requiresCtrCashIn: boolean;
  readonly requiresCtrCashOut: boolean;
  readonly requiresMtlLog: boolean;
  readonly requiresTinBeforeRelease: boolean;
}

export type SignedTokenPrefix = 'TBLPRES1' | 'BAG1';

export interface TablePresenceClaims {
  readonly prefix: 'TBLPRES1';
  readonly venueId: number;
  readonly tableNumber: number;
  readonly tableId: string | null;
  readonly issuedAtSec: number;
  readonly expiresAtSec: number;
}

export interface BagCustodyClaims {
  readonly prefix: 'BAG1';
  readonly venueId: number;
  readonly tournamentId: string;
  readonly entryId: string;
  readonly verifiedChips: number;
  readonly bagSeal: string;
  readonly expiresAtSec: number;
}

export type HmacVerificationResult<TClaims> =
  | { readonly valid: true; readonly claims: TClaims; readonly remainingTtlSec: number }
  | {
      readonly valid: false;
      readonly reason: 'malformed_token' | 'wrong_prefix' | 'bad_signature' | 'expired' | 'venue_mismatch';
    };

/** Convert exact integer cents into a branded `CageCents` value or throw on float/negative/NaN. */
export function toCageCents(rawCents: number): CageCents {
  if (!Number.isSafeInteger(rawCents) || rawCents < 0) {
    throw new RangeError(`CageCents Must Be A Non-Negative Safe Integer, Received: ${String(rawCents)}`);
  }
  return rawCents as CageCents;
}

/** Add two branded `CageCents` balances safely without floating-point drift. */
export function addCageCents(left: CageCents, right: CageCents): CageCents {
  return toCageCents(left + right);
}

/**
 * Compute an exact 50/50 Progressive Knockout (PKO) bounty split in integer cents.
 * Invariant: `instantAwardCents + addedToHeadCents === totalBountyCents`.
 * Under TDA odd-unit rules, any single odd cent is awarded immediately to the
 * eliminating player's instant payout (`Math.ceil`), never lost or duplicated.
 */
export function computeStrictPkoBountySplit(totalBountyCents: CageCents): PkoBountySplitResult {
  const safeTotal = toCageCents(totalBountyCents);
  const addedHalf = Math.floor(safeTotal / 2);
  const instantHalf = safeTotal - addedHalf;
  return {
    totalBountyCents: safeTotal,
    instantAwardCents: toCageCents(instantHalf),
    addedToHeadCents: toCageCents(addedHalf),
    oddCentAwardedInstant: instantHalf !== addedHalf,
  };
}

/**
 * Evaluate FinCEN Title 31 rolling 24-hour cash-in and cash-out aggregation
 * strictly in integer cents (cash-in and cash-out aggregate separately per 31 CFR 1021.311).
 */
export function evaluateRolling24hTitle31(
  events: readonly Title31CashEvent[],
  nowMs: number,
  proposedEvent: { readonly direction: 'cash_in' | 'cash_out'; readonly amountCents: CageCents } | null = null
): Rolling24hTitle31Assessment {
  const windowStartMs = nowMs - 24 * 60 * 60 * 1000;
  let cashIn = 0;
  let cashOut = 0;

  for (const ev of events) {
    if (ev.occurredAtMs < windowStartMs || ev.occurredAtMs > nowMs) continue;
    const amt = toCageCents(ev.amountCents);
    if (ev.direction === 'cash_in') {
      cashIn += amt;
    } else {
      cashOut += amt;
    }
  }

  if (proposedEvent !== null) {
    const proposedAmt = toCageCents(proposedEvent.amountCents);
    if (proposedEvent.direction === 'cash_in') {
      cashIn += proposedAmt;
    } else {
      cashOut += proposedAmt;
    }
  }

  const totalCashInCents = toCageCents(cashIn);
  const totalCashOutCents = toCageCents(cashOut);
  const requiresCtrCashIn = totalCashInCents > TITLE31_CTR_THRESHOLD_CENTS;
  const requiresCtrCashOut = totalCashOutCents > TITLE31_CTR_THRESHOLD_CENTS;
  const requiresMtlLog =
    totalCashInCents >= TITLE31_MTL_THRESHOLD_CENTS || totalCashOutCents >= TITLE31_MTL_THRESHOLD_CENTS;

  return {
    windowStartMs,
    windowEndMs: nowMs,
    totalCashInCents,
    totalCashOutCents,
    requiresCtrCashIn,
    requiresCtrCashOut,
    requiresMtlLog,
    requiresTinBeforeRelease: requiresCtrCashIn || requiresCtrCashOut,
  };
}

/**
 * Validate structural & temporal claims of a `TBLPRES1` rotating table-presence token
 * after cryptographic HMAC comparison succeeds.
 */
export function validateTablePresenceEnvelope(params: {
  readonly rawPrefix: string;
  readonly signatureMatched: boolean;
  readonly expectedVenueId: number;
  readonly claims: TablePresenceClaims | null;
  readonly nowSec: number;
}): HmacVerificationResult<TablePresenceClaims> {
  if (params.rawPrefix !== 'TBLPRES1') {
    return { valid: false, reason: 'wrong_prefix' };
  }
  if (!params.signatureMatched) {
    return { valid: false, reason: 'bad_signature' };
  }
  if (params.claims === null || params.claims.tableNumber <= 0 || params.claims.venueId <= 0) {
    return { valid: false, reason: 'malformed_token' };
  }
  if (params.claims.venueId !== params.expectedVenueId) {
    return { valid: false, reason: 'venue_mismatch' };
  }
  const remainingTtlSec = params.claims.expiresAtSec - params.nowSec;
  if (remainingTtlSec <= 0) {
    return { valid: false, reason: 'expired' };
  }
  return {
    valid: true,
    claims: params.claims,
    remainingTtlSec,
  };
}

/**
 * Validate structural & temporal claims of a `BAG1` tournament bag custody token
 * after cryptographic HMAC comparison succeeds.
 */
export function validateBagCustodyEnvelope(params: {
  readonly rawPrefix: string;
  readonly signatureMatched: boolean;
  readonly expectedVenueId: number;
  readonly claims: BagCustodyClaims | null;
  readonly nowSec: number;
}): HmacVerificationResult<BagCustodyClaims> {
  if (params.rawPrefix !== 'BAG1') {
    return { valid: false, reason: 'wrong_prefix' };
  }
  if (!params.signatureMatched) {
    return { valid: false, reason: 'bad_signature' };
  }
  if (
    params.claims === null ||
    !params.claims.tournamentId ||
    !params.claims.entryId ||
    params.claims.verifiedChips < 0
  ) {
    return { valid: false, reason: 'malformed_token' };
  }
  if (params.claims.venueId !== params.expectedVenueId) {
    return { valid: false, reason: 'venue_mismatch' };
  }
  const remainingTtlSec = params.claims.expiresAtSec - params.nowSec;
  if (remainingTtlSec <= 0) {
    return { valid: false, reason: 'expired' };
  }
  return {
    valid: true,
    claims: params.claims,
    remainingTtlSec,
  };
}

/**
 * Strict role & venue authorization guard for staff sessions, blocking expired
 * sessions, cross-venue escalation, and `trainingOnly` accounts on financial mutations.
 */
export function evaluateStrictStaffSessionGuard(params: {
  readonly session: VerifiedStaffSession | null;
  readonly requiredVenueId: number;
  readonly allowedRoles: readonly StaffRole[];
  readonly allowTrainingOnly?: boolean;
  readonly nowMs: number;
}): StaffGuardResult {
  const { session, requiredVenueId, allowedRoles, allowTrainingOnly = false, nowMs } = params;
  if (session === null || !session.staffId) {
    return { ok: false, status: 401, code: 'STAFF_AUTH_REQUIRED', error: 'Active Staff Session Is Required' };
  }
  if (session.expiresAtMs <= nowMs) {
    return { ok: false, status: 401, code: 'STAFF_SESSION_EXPIRED', error: 'Staff Session Expired' };
  }
  if (session.venueId !== requiredVenueId) {
    return { ok: false, status: 403, code: 'CROSS_VENUE_FORBIDDEN', error: 'Staff Session Belongs To Another Venue' };
  }
  if (session.trainingOnly && !allowTrainingOnly) {
    return {
      ok: false,
      status: 403,
      code: 'TRAINING_CERTIFICATION_REQUIRED',
      error: 'Training-Only Staff Cannot Execute Live Financial Mutations',
    };
  }
  if (!allowedRoles.includes(session.role)) {
    return { ok: false, status: 403, code: 'INSUFFICIENT_STAFF_ROLE', error: 'Insufficient Staff Role For Action' };
  }
  return { ok: true, staff: session };
}
