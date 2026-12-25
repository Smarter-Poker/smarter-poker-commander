/** Shown when a chip count cannot be true: recount it, or save it with a reason that is kept. */
import { useEffect, useState } from 'react';
import { SatinButton, SatinDialog } from '../shared/Satin';
import { REASON_MIN } from '../../../lib/commander/chipCountRefusal';

export default function ChipReasonDialog({ message, busy = false, onRecount, onSave }) {
  const [reason, setReason] = useState('');
  useEffect(() => { if (!message) setReason(''); }, [message]);
  if (!message) return null;
  return (
    <SatinDialog
      id="chip-count-reason"
      open
      onDismiss={() => { if (!busy) onRecount(); }}
      label="Check This Chip Count"
      sheetClassName="bg-[#0A1829] border border-[#445E77] rounded-2xl w-full max-w-md max-h-[92vh] overflow-y-auto p-5 shadow-2xl text-[#F2F7FF]"
    >
      <h3 className="text-lg font-extrabold mb-2">Check This Chip Count</h3>
      <p role="alert" className="text-sm text-[#BDD0E2] mb-4">{message}</p>
      <label className="block text-sm font-bold mb-1" htmlFor="chip-count-reason-text">Reason</label>
      <textarea
        id="chip-count-reason-text"
        rows={3}
        maxLength={300}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        placeholder="For Example, Two Rebuys Were Not Entered"
        className="w-full bg-[#132A42] border border-[#5A7590] rounded-xl px-3 py-2 text-white text-base mb-4"
      />
      <div className="flex gap-3">
        <SatinButton variant="primary" onClick={onRecount} disabled={busy} className="flex-1 py-3 rounded-xl font-medium" style={{ minHeight: 44 }}>Recount</SatinButton>
        <SatinButton variant="secondary" onClick={() => onSave(reason.trim())} disabled={busy || reason.trim().length < REASON_MIN}
          className="flex-1 py-3 rounded-xl font-medium disabled:opacity-50" style={{ minHeight: 44 }}>
          {busy ? 'Saving...' : 'Save With Reason'}
        </SatinButton>
      </div>
    </SatinDialog>
  );
}
