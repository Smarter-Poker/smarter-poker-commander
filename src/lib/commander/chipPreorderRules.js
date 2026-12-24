/**
 * The rules of a chip pre-order. Pure: no I/O.
 * Moved out of pages/api/cashier/chip-preorder.js (2026-12-18) so the server
 * and the practice cashier (practice/) obey one copy.
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const MAX_PREORDER_TOTAL = 250000;
export const CHIP_PREORDER_STAGES = Object.freeze(['requested', 'racked', 'delivered', 'cancelled']);

const ALLOWED_TRANSITIONS = Object.freeze({
  requested: new Set(['racked', 'delivered', 'cancelled']),
  racked: new Set(['delivered', 'cancelled']),
  delivered: new Set([]),
  cancelled: new Set([]),
});

export function normalizeDenominations(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const d5 = Math.max(0, Math.min(2000, Math.floor(Number(src['5'] ?? src.red_5 ?? 0) || 0)));
  const d25 = Math.max(0, Math.min(2000, Math.floor(Number(src['25'] ?? src.green_25 ?? 0) || 0)));
  const d100 = Math.max(0, Math.min(2000, Math.floor(Number(src['100'] ?? src.black_100 ?? 0) || 0)));
  return { '5': d5, '25': d25, '100': d100 };
}

export function computeDenominationTotal(denominations = {}) {
  const norm = normalizeDenominations(denominations);
  return norm['5'] * 5 + norm['25'] * 25 + norm['100'] * 100;
}

export function validateChipPreorderTransition(fromStage, toStage) {
  const from = String(fromStage || 'requested').trim().toLowerCase();
  const to = String(toStage || '').trim().toLowerCase();
  if (!CHIP_PREORDER_STAGES.includes(to)) {
    return { ok: false, error: 'Stage Must Be Requested, Racked, Delivered, Or Cancelled' };
  }
  if (from === to) return { ok: true };
  const allowed = ALLOWED_TRANSITIONS[from];
  if (!allowed || !allowed.has(to)) {
    return { ok: false, error: `Cannot Transition Chip Pre-Order From ${from} To ${to}` };
  }
  return { ok: true };
}

/** A member id as stored on a pre-order (lower case), or null when it is not one. */
export function normalizePreorderMemberId(value) {
  return typeof value === 'string' && UUID_RE.test(value.trim()) ? value.trim().toLowerCase() : null;
}

/** The counts above the queue. */
export function summarizePreorders(orders) {
  return {
    total_orders: orders.length,
    requested_count: orders.filter((o) => o.stage === 'requested').length,
    racked_count: orders.filter((o) => o.stage === 'racked').length,
    delivered_count: orders.filter((o) => o.stage === 'delivered').length,
    total_value: orders
      .filter((o) => o.stage === 'requested' || o.stage === 'racked')
      .reduce((sum, o) => sum + (Number(o.total_amount) || 0), 0),
  };
}
