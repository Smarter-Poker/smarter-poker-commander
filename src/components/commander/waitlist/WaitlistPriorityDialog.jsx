import { useState, useRef } from 'react';
import { SatinButton, SatinDialog } from '../shared/Satin';
import { PRIORITY_REASONS } from '../../../lib/commander/waitlistPriority';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData } from '../../../lib/commander/apiShape';
import { floorOperationKey, finishFloorOperation } from '../../../lib/commander/floorOperationKey';
import { CLUB_CHANGED } from '../../../lib/commander/clubConfirmation';

export default function WaitlistPriorityDialog({ move, venueId, club, onDismiss, onChanged }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  const { entry, direction, expected } = move;
  const rank = expected.indexOf(entry.id) + 1;

  const submit = async () => {
    if (!reason || pending.current) return;
    if (!club.current()) return setError(CLUB_CHANGED);
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      const intent = {
        entry_id: entry.id, direction, reason, expected_ids: expected,
        game_type: entry.game_type || 'NLH', stakes: entry.stakes || '',
      };
      const requestId = floorOperationKey(venueId, 'waitlist-reorder', intent);
      const response = await commanderFetch('/api/commander/waitlist/reorder', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...intent, request_id: requestId }),
      });
      const json = await response.json();
      if (json?.error?.code === 'QUEUE_CHANGED') {
        finishFloorOperation(venueId, 'waitlist-reorder');
        onChanged(false);
        return;
      }
      if (!response.ok || !json?.success || !apiData(json).reordered) {
        setError(json?.error?.message || 'Failed To Reorder Player');
        return;
      }
      finishFloorOperation(venueId, 'waitlist-reorder');
      onChanged(true);
    } catch {
      setError('Network Error Reordering Waitlist');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };

  return <SatinDialog id="waitlist-priority" label="Reorder Waitlist" disableEscape={busy}
    onDismiss={() => { if (!pending.current) onDismiss(); }}>
    <h2 className="text-xl font-bold">Reorder Waitlist</h2>
    <p className="my-3">{entry.player_name} · {entry.game_type} {entry.stakes}</p>
    <p>Position Change · #{rank} → #{direction === 'up' ? rank - 1 : rank + 1}</p>
    <label className="block my-4">Reason For Moving
      <select className="block w-full p-3 mt-2 bg-[#132A42] text-white rounded-lg" value={reason}
        disabled={busy} onChange={event => setReason(event.target.value)}>
        <option value="">Select A Reason</option>
        {PRIORITY_REASONS.map(label => <option key={label} value={label}>{label}</option>)}
      </select>
    </label>
    {error && <p role="alert">{error}</p>}
    <div className="flex gap-3">
      <SatinButton disabled={busy} onClick={onDismiss}>Cancel</SatinButton>
      <SatinButton variant="primary" disabled={busy || !reason} onClick={submit}>Confirm Move</SatinButton>
    </div>
  </SatinDialog>;
}
