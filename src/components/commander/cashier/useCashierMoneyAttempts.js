/** One retry key per money operation, and automatic on-reload recovery for lost answers across Buy-In, Cage Ops, Add Time, and Membership. */
import { useState, useRef, useEffect, useCallback } from 'react';
import { createMoneyAttempts } from '../../../lib/commander/moneyAttempt';
import { generateCashierUuid } from './cashierPageBasics';

const PREPAID_PREFIX = 'commander.prepaid.';
const MEMBERSHIP_PREFIX = 'commander.membership.';

/**
 * Discover any unconfirmed Add Time (`commander.prepaid.[venueId,...]`) or
 * Update Membership (`commander.membership.[venueId,...]`) slot left in
 * sessionStorage after a browser reload or dropped connection.
 */
export function findPendingSessionMoneyAttempt(venueId, storage = typeof sessionStorage !== 'undefined' ? sessionStorage : null) {
  if (!venueId || !storage) return null;
  try {
    const venueStr = String(venueId);
    for (let i = 0; i < storage.length; i += 1) {
      const slotKey = storage.key(i);
      if (!slotKey) continue;
      if (slotKey.startsWith(PREPAID_PREFIX)) {
        const meta = JSON.parse(slotKey.slice(PREPAID_PREFIX.length));
        if (Array.isArray(meta) && String(meta[0]) === venueStr) {
          const operation = String(storage.getItem(slotKey) || '').trim();
          if (operation) {
            return { key: `prepaid_${operation}`, label: 'Table Time Purchase', slotKey };
          }
        }
      } else if (slotKey.startsWith(MEMBERSHIP_PREFIX)) {
        const meta = JSON.parse(slotKey.slice(MEMBERSHIP_PREFIX.length));
        if (Array.isArray(meta) && String(meta[0]) === venueStr) {
          const saved = JSON.parse(storage.getItem(slotKey) || 'null');
          const operation = String(saved?.operation || '').trim();
          if (operation) {
            return { key: `membership_${operation}`, label: 'Membership Update', slotKey };
          }
        }
      }
    }
  } catch {
    /* unreadable storage entry */
  }
  return null;
}

export function useCashierMoneyAttempts({
  venueId,
  setMessage,
  setShowBuyIn,
  setCageOpMode,
  setShowAddTime,
  setShowMembership,
  fetchData,
}) {
  // A money operation whose answer was lost: { key, label, slotKey? }, kept across a reload.
  const [unconfirmed, setUnconfirmed] = useState(null);
  // A press whose answer was lost keeps its key, so pressing again never records it twice.
  const moneyAttemptsRef = useRef(null);
  if (!moneyAttemptsRef.current) moneyAttemptsRef.current = createMoneyAttempts(() => `cashier_${generateCashierUuid()}`);

  const unconfirmedSlot = venueId ? `commander.cashier.unconfirmed.${venueId}` : null;

  const rememberUnconfirmed = useCallback((attempt) => {
    setUnconfirmed((prev) => {
      if (!attempt && prev?.slotKey) {
        try { sessionStorage.removeItem(prev.slotKey); } catch { /* ignore */ }
      }
      return attempt;
    });
    try {
      if (!unconfirmedSlot) return;
      if (attempt && !attempt.slotKey) sessionStorage.setItem(unconfirmedSlot, JSON.stringify(attempt));
      else if (!attempt) sessionStorage.removeItem(unconfirmedSlot);
    } catch { /* the notice still shows until a reload */ }
  }, [unconfirmedSlot]);

  useEffect(() => {
    if (!unconfirmedSlot) return;
    try {
      const saved = JSON.parse(sessionStorage.getItem(unconfirmedSlot));
      if (saved?.key && saved?.label) {
        setUnconfirmed(saved);
        return;
      }
    } catch { /* nothing saved in primary slot */ }
    const discovered = findPendingSessionMoneyAttempt(venueId);
    setUnconfirmed(discovered);
  }, [unconfirmedSlot, venueId]);

  // After a press: an unknown outcome is remembered, a known one clears the notice.
  const trackAttempt = (known, label) => {
    const key = moneyAttemptsRef.current.openKey();
    if (!known && key) rememberUnconfirmed({ key, label });
    else if (known) rememberUnconfirmed(null);
  };

  // The server has it: close the open money windows and release any sessionStorage slot so it cannot be entered twice.
  const attemptRecorded = (attempt) => {
    moneyAttemptsRef.current.confirm(attempt.key);
    if (attempt?.slotKey) {
      try { sessionStorage.removeItem(attempt.slotKey); } catch { /* ignore */ }
    }
    rememberUnconfirmed(null);
    setShowBuyIn(false);
    setCageOpMode(null);
    setShowAddTime?.(false);
    setShowMembership?.(false);
    setMessage({ type: 'success', text: `${attempt.label} Is Recorded` });
    fetchData();
  };

  return { unconfirmed, moneyAttemptsRef, rememberUnconfirmed, trackAttempt, attemptRecorded };
}
