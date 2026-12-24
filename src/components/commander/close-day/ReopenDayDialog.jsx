/** The owner PIN that reopens a locked business day. */
import { SatinButton, SatinDialog } from '../shared/Satin';
import { SatinInput } from '../shared/SatinForms';

export default function ReopenDayDialog({ open, busy, error, pin, onPin, onSubmit, onClose }) {
  return (
    <SatinDialog
      id="close-day-reopen-pin"
      open={open}
      onDismiss={() => { if (!busy) onClose(); }}
      disableEscape={busy}
      labelledBy="close-day-reopen-title"
      sheetClassName="w-full max-w-sm p-5 space-y-4"
    >
      <h3 id="close-day-reopen-title" className="text-lg font-bold text-white">Reopen Locked Business Day</h3>
      <p className="text-sm text-[#BDD0E2]">Enter A 4-Digit Owner PIN To Reopen The Room For Live Play.</p>
      {error && <div className="p-2.5 rounded-lg bg-[#EF4444]/15 border border-[#EF4444]/40 text-xs text-[#EF4444] font-semibold">{error}</div>}
      {/* A form, so Enter after the PIN unlocks, as on every other PIN. */}
      <form onSubmit={(e) => { e.preventDefault(); onSubmit(); }} className="space-y-4">
        <SatinInput
          type="password" inputMode="numeric" maxLength={4} value={pin}
          onChange={(e) => onPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
          placeholder="4-Digit Owner PIN" aria-label="4-Digit Owner PIN"
          className="w-full px-4 py-3 text-center text-lg tracking-widest"
        />
        <div className="flex gap-2">
          <SatinButton variant="secondary" disabled={busy} onClick={onClose} className="flex-1 min-h-[44px] py-2.5 text-sm font-semibold">Cancel</SatinButton>
          <SatinButton type="submit" variant="primary" disabled={busy || pin.length !== 4} className="flex-1 min-h-[44px] py-2.5 text-sm font-semibold">
            {busy ? 'Unlocking...' : 'Unlock Room'}
          </SatinButton>
        </div>
      </form>
    </SatinDialog>
  );
}
