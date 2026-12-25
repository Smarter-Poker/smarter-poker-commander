/** Add-on cash the dealers still hold, by table, until a cashier says it is in the cage. */
import { useRef, useState } from 'react';
import { Banknote } from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import { cageFetch } from '../../../lib/commander/cageFetch';
import { extractErrorMessage, readJson } from '../../../lib/commander/apiShape';
import { broadcastChange } from '../../../lib/commander/useCommanderSync';
import { dollars } from '../../../lib/commander/liveTournaments';
import styles from './CashierLiveTournaments.module.css';

export default function CashierTableCash({ venueId, cash, onReceived }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pressed = useRef(false);
  const receive = async () => {
    if (pressed.current) return;
    pressed.current = true;
    setBusy(true);
    setError('');
    try {
      // Exactly the add-ons shown: one taken since stays on the list.
      const res = await cageFetch('/api/commander/cashier/table-cash', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ venue_id: venueId, transaction_ids: cash.ids }),
      });
      const json = await readJson(res);
      if (!res.ok || !json?.success) { setError(extractErrorMessage(json, 'The Cash Was Not Marked Received. Try Again')); return; }
      broadcastChange('cashier');
      await onReceived?.();
    } catch {
      setError('No Answer From The Server. Press It Again. It Is Never Counted Twice');
    } finally { pressed.current = false; setBusy(false); }
  };
  return (
    <div className={styles.cash} data-testid="cashier-table-cash">
      <span>
        <strong>{`Add-On Cash At Tables: ${dollars(cash.total)}`}</strong>
        <span>{(cash.tables || []).map((t) => `${t.table ? `Table ${t.table}` : 'No Table'} ${dollars(t.amount)}`).join(' · ')}</span>
        {error && <span role="alert">{error}</span>}
      </span>
      <SatinButton className={styles.key} disabled={busy} onClick={receive}><Banknote size={16} aria-hidden="true" /> {`Received ${dollars(cash.total)}`}</SatinButton>
    </div>
  );
}
