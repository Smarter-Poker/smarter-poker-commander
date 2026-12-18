/**
 * An operation whose answer was lost (2026-12-18). The cashier is told what the
 * server actually has, by the operation's own key, instead of guessing. The
 * notice survives a reload, asks again when the connection returns, and warns
 * before the tab is closed while the answer is still unknown.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, ListOrdered, Loader2, RefreshCw, X } from 'lucide-react';
import { SatinButton, SatinPanel } from '../shared/Satin';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiFailed, readJson } from '../../../lib/commander/apiShape';
import { checkMoneyAttempt } from '../../../lib/commander/moneyAttempt';
import styles from './CobaltCashier.module.css';

export default function CashierUnconfirmed({ venueId, attempt, onRecorded, onDismiss, onOpenLog }) {
  const [state, setState] = useState('checking');
  const run = useRef(0);
  const recordedRef = useRef(onRecorded);
  recordedRef.current = onRecorded;

  const check = useCallback(async (waits) => {
    const mine = ++run.current;
    setState('checking');
    const result = await checkMoneyAttempt({
      waits,
      cancelled: () => mine !== run.current,
      lookup: async () => {
        const res = await commanderFetch(`/api/commander/cashier?venue_id=${encodeURIComponent(venueId)}&attempt_key=${encodeURIComponent(attempt.key)}`, {});
        const json = await readJson(res);
        if (apiFailed(res, json)) return undefined;
        return apiData(json).recorded;
      },
    });
    if (result === 'cancelled') return;
    if (result === 'recorded') recordedRef.current?.(attempt);
    else setState(result);
  }, [venueId, attempt]);

  useEffect(() => {
    check();
    return () => { run.current += 1; };
  }, [check]);

  useEffect(() => {
    if (state !== 'unknown') return undefined;
    const online = () => check([300, 3000]);
    const leave = (event) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('online', online);
    window.addEventListener('beforeunload', leave);
    return () => { window.removeEventListener('online', online); window.removeEventListener('beforeunload', leave); };
  }, [state, check]);

  return (
    <SatinPanel depth="inset" className={styles.unconfirmed} role="status" data-testid="cashier-unconfirmed" data-state={state}>
      {state === 'checking' ? <Loader2 size={19} className="animate-spin" aria-hidden="true" /> : <AlertTriangle size={19} aria-hidden="true" />}
      <div className={styles.unconfirmedText}>
        <strong>{attempt.label}</strong>
        <span>
          {state === 'checking' && 'Checking Whether It Was Recorded...'}
          {state === 'not_recorded' && 'Not Recorded. Enter It Again To Record It.'}
          {state === 'unknown' && 'No Connection To The Server Yet. Check The Transaction Log Before You Enter It Again.'}
        </span>
      </div>
      <div className={styles.unconfirmedActions}>
        {state === 'unknown' && <>
          <SatinButton size="sm" className="px-3 py-1.5" onClick={() => check([0, 2000])}><RefreshCw size={15} /> Check Again</SatinButton>
          <SatinButton size="sm" className="px-3 py-1.5" onClick={onOpenLog}><ListOrdered size={15} /> Open Transaction Log</SatinButton>
        </>}
        {state === 'not_recorded' && <SatinButton size="sm" className="px-3 py-1.5" onClick={onDismiss}><X size={15} /> Dismiss</SatinButton>}
      </div>
    </SatinPanel>
  );
}
