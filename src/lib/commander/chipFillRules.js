/**
 * The rules of a chip fill, credit or runner ticket. Pure: no I/O.
 * Moved out of pages/api/cashier/fills.js (2026-12-18) so the server and the
 * practice cashier (practice/) obey one copy.
 */
import { roundMoney } from './cageReport';

export const VALID_TICKET_TYPES = ['table_fill', 'table_credit', 'chip_runner'];
export const VALID_FILL_STATUSES = [
  'requested',
  'dispatched',
  'in_transit',
  'verified_signed',
  'cancelled',
];
export const FILL_STATUS_TRANSITIONS = {
  requested: ['dispatched', 'cancelled'],
  dispatched: ['in_transit', 'cancelled'],
  in_transit: ['verified_signed', 'cancelled'],
  verified_signed: [],
  cancelled: [],
};
export const DUAL_SIGNOFF_THRESHOLD = 1000;

export const MIN_TICKET_AMOUNT = 0.01;
export const MAX_TICKET_AMOUNT = 500000;
export const MAX_STORED_TICKETS = 250;

export function sanitizeBreakdown(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const clean = {};
  for (const [k, v] of Object.entries(raw)) {
    const qty = Number(v);
    if (Number.isFinite(qty) && qty > 0) {
      clean[String(k).slice(0, 24)] = Math.round(qty);
    }
  }
  return Object.keys(clean).length > 0 ? clean : null;
}

/**
 * Pure state-machine transition helper for Chip Fill / Credit / Runner tickets.
 * Enforces strict linear progression:
 *   requested -> dispatched -> in_transit -> verified_signed (or cancelled)
 * Requires `coSignPinVerified === true` for `verified_signed` on amounts >= $1,000.
 *
 * @param {object} ticket
 * @param {string} nextStatus
 * @param {{ actorName?: string, coSignPinVerified?: boolean, coSignActor?: string, note?: string }} [options]
 * @returns {{ ok: boolean, ticket?: object, error?: string }}
 */
export function advanceFillTicket(
  ticket,
  nextStatus,
  { actorName = 'Staff', coSignPinVerified = false, coSignActor = '', note = '' } = {}
) {
  if (!ticket || typeof ticket !== 'object') {
    return { ok: false, error: 'Fill Ticket Is Required' };
  }

  const currentStatus = String(ticket.status || 'requested').trim().toLowerCase();
  const targetStatus = String(nextStatus || '').trim().toLowerCase();

  if (!VALID_FILL_STATUSES.includes(targetStatus)) {
    return { ok: false, error: 'Invalid Target Fill Status' };
  }

  const allowedNext = FILL_STATUS_TRANSITIONS[currentStatus] || [];
  if (!allowedNext.includes(targetStatus)) {
    return {
      ok: false,
      error: `Cannot Transition Ticket From ${currentStatus} To ${targetStatus}`,
    };
  }

  const amount = roundMoney(ticket.amount);
  const requiresCoSign = amount >= DUAL_SIGNOFF_THRESHOLD;
  if (targetStatus === 'verified_signed' && requiresCoSign && coSignPinVerified !== true) {
    return {
      ok: false,
      error: 'Dual-Custody Manager PIN Verification Required For Amounts $1,000 Or More',
    };
  }

  const nowIso = new Date().toISOString();
  const cleanActor = String(actorName || 'Staff').trim().slice(0, 120) || 'Staff';
  const cleanCoSignActor = String(coSignActor || '').trim().slice(0, 120);
  const cleanNote = String(note || '').trim().slice(0, 300);

  const historyEntry = {
    at: nowIso,
    from: currentStatus,
    to: targetStatus,
    actor: cleanActor,
    ...(targetStatus === 'verified_signed' ? { co_sign_verified: Boolean(coSignPinVerified) } : {}),
    ...(cleanCoSignActor ? { co_sign_actor: cleanCoSignActor } : {}),
    ...(cleanNote ? { note: cleanNote } : {}),
  };

  const nextTicket = {
    ...ticket,
    status: targetStatus,
    requires_co_sign: requiresCoSign,
    co_sign_verified:
      targetStatus === 'verified_signed'
        ? Boolean(coSignPinVerified)
        : Boolean(ticket.co_sign_verified),
    co_sign_actor:
      targetStatus === 'verified_signed' && cleanCoSignActor
        ? cleanCoSignActor
        : (ticket.co_sign_actor || null),
    updated_at: nowIso,
    updated_by: cleanActor,
    ...(targetStatus === 'dispatched' ? { dispatched_at: nowIso, dispatched_by: cleanActor } : {}),
    ...(targetStatus === 'in_transit' ? { in_transit_at: nowIso, in_transit_by: cleanActor } : {}),
    ...(targetStatus === 'verified_signed' ? { verified_signed_at: nowIso, signed_by: cleanActor } : {}),
    ...(targetStatus === 'cancelled' ? { cancelled_at: nowIso, cancelled_by: cleanActor } : {}),
    history: [
      ...(Array.isArray(ticket.history) ? ticket.history : []),
      historyEntry,
    ],
  };

  return { ok: true, ticket: nextTicket };
}
