/** One retry key per money operation, and automatic on-reload recovery for lost answers across Buy-In, Cage Ops, Add Time, and Membership. */
import { useState, useRef, useEffect, useCallback } from 'react';
import { ATTEMPT_UNKNOWN_TEXT, createMoneyAttempts } from '../../../lib/commander/moneyAttempt';
import { generateCashierUuid, loadCashierUtils } from './cashierPageBasics';
import { resendMoneyAttempt } from './cashierMoneyRequest';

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
  setSelectedPlayer,
  receiptOptions,
  onPrintFailed,
  fetchData,
}) {
  // A money operation whose answer was lost: { key, label, slotKey? }, kept across a reload.
  const [unconfirmed, setUnconfirmed] = useState(null);
  const unconfirmedRef = useRef(null);
  // The same operation with its frozen request, while this page is still open.
  const [networkRetryAttempt, setNetworkRetryAttempt] = useState(null);
  const [retryingNetworkAttempt, setRetryingNetworkAttempt] = useState(false);
  const retryingRef = useRef(false);
  // A press whose answer was lost keeps its key, so pressing again never records it twice.
  const moneyAttemptsRef = useRef(null);
  if (!moneyAttemptsRef.current) moneyAttemptsRef.current = createMoneyAttempts(() => `cashier_${generateCashierUuid()}`);

  const unconfirmedSlot = venueId ? `commander.cashier.unconfirmed.${venueId}` : null;

  const showUnconfirmed = useCallback((attempt) => {
    unconfirmedRef.current = attempt;
    setUnconfirmed(attempt);
  }, []);

  const rememberUnconfirmed = useCallback((attempt) => {
    showUnconfirmed(attempt);
    try {
      if (unconfirmedSlot && !attempt.slotKey) sessionStorage.setItem(unconfirmedSlot, JSON.stringify({ key: attempt.key, label: attempt.label }));
    } catch { /* the notice still shows until a reload */ }
  }, [unconfirmedSlot, showUnconfirmed]);

  /**
   * One operation is settled or dismissed. Only the notice, the retry and the
   * saved slot of THAT key are cleared: another sale is no answer to it.
   */
  const clearAttempt = useCallback((key) => {
    setNetworkRetryAttempt((prev) => (prev?.key === key ? null : prev));
    const shown = unconfirmedRef.current;
    if (!key || shown?.key !== key) return;
    try {
      if (shown.slotKey) sessionStorage.removeItem(shown.slotKey);
      else if (unconfirmedSlot) sessionStorage.removeItem(unconfirmedSlot);
    } catch { /* ignore */ }
    showUnconfirmed(findPendingSessionMoneyAttempt(venueId));
  }, [unconfirmedSlot, venueId, showUnconfirmed]);

  /** An attempt to retry, or (null, key) once the operation under that key is settled. */
  const offerNetworkRetry = useCallback((attempt, settledKey) => {
    if (attempt) setNetworkRetryAttempt(attempt);
    else clearAttempt(settledKey);
  }, [clearAttempt]);

  /** The offer to retry is put away; the notice and the key stay until an answer settles them. */
  const dismissNetworkRetry = useCallback(() => setNetworkRetryAttempt(null), []);

  useEffect(() => {
    if (!unconfirmedSlot) return;
    try {
      const saved = JSON.parse(sessionStorage.getItem(unconfirmedSlot));
      if (saved?.key && saved?.label) {
        showUnconfirmed(saved);
        return;
      }
    } catch { /* nothing saved in primary slot */ }
    showUnconfirmed(findPendingSessionMoneyAttempt(venueId));
  }, [unconfirmedSlot, venueId, showUnconfirmed]);

  // After a press: an operation still owed an answer is remembered, a settled one clears its own notice.
  const trackAttempt = (known, label, key) => {
    if (!known) rememberUnconfirmed({ key, label });
    else if (!moneyAttemptsRef.current.isOpen(key)) clearAttempt(key);
  };

  // The server has it: close the open money windows and release any sessionStorage slot so it cannot be entered twice.
  const attemptRecorded = (attempt) => {
    moneyAttemptsRef.current.confirm(attempt.key);
    if (attempt?.slotKey) {
      try { sessionStorage.removeItem(attempt.slotKey); } catch { /* ignore */ }
    }
    clearAttempt(attempt.key);
    setShowBuyIn(false);
    setCageOpMode(null);
    setShowAddTime?.(false);
    setShowMembership?.(false);
    setMessage({ type: 'success', text: `${attempt.label} Is Recorded` });
    fetchData();
  };

  /** Retry Same Attempt: the frozen request and nothing else, whatever is on the screen now. */
  const retryNetworkAttempt = async () => {
    const attempt = networkRetryAttempt;
    if (!attempt?.request || retryingRef.current) return;
    retryingRef.current = true;
    setRetryingNetworkAttempt(true);
    try {
      const result = await resendMoneyAttempt(attempt, { venueId });
      if (result.outcome === 'unknown') {
        setMessage({ type: 'error', text: ATTEMPT_UNKNOWN_TEXT });
        return;
      }
      if (result.outcome === 'refused') {
        moneyAttemptsRef.current.confirm(attempt.key);
        if (attempt.slotKey) {
          try { sessionStorage.removeItem(attempt.slotKey); } catch { /* ignore */ }
        }
        clearAttempt(attempt.key);
        setMessage({ type: 'error', text: result.message });
        return;
      }
      attemptRecorded(attempt);
      const { json, transaction } = result;
      if (json?.prepaid_settled) {
        setSelectedPlayer?.((prev) => (prev?.id === json.prepaid_member_id ? { ...prev, time_balance_minutes: json.prepaid_balance } : prev));
      } else if (json?.membership_settled) {
        setSelectedPlayer?.((prev) => (prev?.id === json.membership_member_id ? { ...prev, ...json.membership } : prev));
      }
      if (!transaction?.id || transaction.voided_at) return;
      const { autoPrintThermalReceipt } = await loadCashierUtils();
      const printTx = { ...transaction, ...attempt.receipt, split_transactions: json.split_transactions };
      onPrintFailed?.(await autoPrintThermalReceipt(printTx, receiptOptions) ? null : printTx);
    } finally {
      retryingRef.current = false;
      setRetryingNetworkAttempt(false);
    }
  };

  return {
    unconfirmed, moneyAttemptsRef, clearAttempt, trackAttempt, attemptRecorded,
    networkRetryAttempt, retryingNetworkAttempt, offerNetworkRetry, dismissNetworkRetry, retryNetworkAttempt,
  };
}
