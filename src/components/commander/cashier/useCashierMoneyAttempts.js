/** One retry key per money operation, and the notice for one whose answer was lost. */
import { useState, useRef, useEffect } from 'react';
import { createMoneyAttempts } from '../../../lib/commander/moneyAttempt';
import { generateCashierUuid } from './cashierPageBasics';

export function useCashierMoneyAttempts({ venueId, setMessage, setShowBuyIn, setCageOpMode, fetchData }) {
  // A money operation whose answer was lost: { key, label }, kept across a reload.
  const [unconfirmed, setUnconfirmed] = useState(null);
  // A press whose answer was lost keeps its key, so pressing again never records it twice.
  const moneyAttemptsRef = useRef(null);
  if (!moneyAttemptsRef.current) moneyAttemptsRef.current = createMoneyAttempts(() => `cashier_${generateCashierUuid()}`);

  const unconfirmedSlot = venueId ? `commander.cashier.unconfirmed.${venueId}` : null;
  const rememberUnconfirmed = (attempt) => {
    setUnconfirmed(attempt);
    try {
      if (attempt) sessionStorage.setItem(unconfirmedSlot, JSON.stringify(attempt));
      else sessionStorage.removeItem(unconfirmedSlot);
    } catch { /* the notice still shows until a reload */ }
  };
  useEffect(() => {
    if (!unconfirmedSlot) return;
    try {
      const saved = JSON.parse(sessionStorage.getItem(unconfirmedSlot));
      setUnconfirmed(saved?.key && saved?.label ? saved : null);
    } catch { /* nothing saved */ }
  }, [unconfirmedSlot]);
  // After a press: an unknown outcome is remembered, a known one clears the notice.
  const trackAttempt = (known, label) => {
    const key = moneyAttemptsRef.current.openKey();
    if (!known && key) rememberUnconfirmed({ key, label });
    else if (known) rememberUnconfirmed(null);
  };
  // The server has it: the windows close so it cannot be entered twice.
  const attemptRecorded = (attempt) => {
    moneyAttemptsRef.current.confirm(attempt.key);
    rememberUnconfirmed(null);
    setShowBuyIn(false);
    setCageOpMode(null);
    setMessage({ type: 'success', text: `${attempt.label} Is Recorded` });
    fetchData();
  };

  return { unconfirmed, moneyAttemptsRef, rememberUnconfirmed, trackAttempt, attemptRecorded };
}
