/**
 * Universal 15-Second Undo Mis-Tap Bus
 *
 * Allows any Commander staff surface (Waitlist Desk, Dealer Tablet, Floor Calls,
 * Table Concierge) to emit a reversible 15-second Undo toast rendered globally
 * inside CommanderPowerHost. Never fakes reversal — the registered `onUndo`
 * callback must execute a real backend restore/reversal call.
 */

export const UNDO_EVENT = 'commander-undo-action';
export const DEFAULT_UNDO_TTL_MS = 15_000;

let undoCounter = 0;

/**
 * Dispatch an undoable action toast to CommanderPowerHost.
 * @param {object} opts
 * @param {string} opts.label     - Human-readable description (e.g. "Removed Alex M. From Waitlist")
 * @param {string} [opts.detail]  - Optional secondary detail
 * @param {() => Promise<boolean | void> | boolean | void} opts.onUndo - Real backend reversal function
 * @param {number} [opts.ttlMs=15000]
 * @returns {{ id: string } | null}
 */
export function pushUndoAction({ label, detail = '', onUndo, ttlMs = DEFAULT_UNDO_TTL_MS } = {}) {
  if (typeof onUndo !== 'function' || typeof label !== 'string' || !label.trim()) {
    return null;
  }
  const id = `undo_${Date.now()}_${++undoCounter}`;
  const expiresAt = Date.now() + Math.max(3000, Math.min(60_000, Number(ttlMs) || DEFAULT_UNDO_TTL_MS));
  const payload = {
    id,
    label: label.trim(),
    detail: String(detail || '').trim(),
    onUndo,
    expiresAt,
    ttlMs: expiresAt - Date.now(),
  };

  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
    try {
      window.dispatchEvent(new CustomEvent(UNDO_EVENT, { detail: payload }));
    } catch {
      // ignore in restricted environments
    }
  }
  return { id, expiresAt };
}

export default {
  UNDO_EVENT,
  DEFAULT_UNDO_TTL_MS,
  pushUndoAction,
};
