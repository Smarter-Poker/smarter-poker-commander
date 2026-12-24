/** Why a transaction is being voided or refunded. Continue goes to the PIN. */
import { SatinDialog, SatinButton } from '../shared/Satin';

export default function CashierVoidReasonDialog({ setVoidDraft, voidReason, setVoidReason, authorizeVoid }) {
  return (
    <SatinDialog id="cashier-void-reason" open onDismiss={() => setVoidDraft(null)} tone="danger"
      labelledBy="cashier-void-reason-title" sheetClassName="max-w-sm p-5"
    >
      <form className="space-y-3" onSubmit={authorizeVoid}>
        <h2 id="cashier-void-reason-title" className="text-lg font-bold">Reason For Void Or Refund</h2>
        <label className="block text-sm" htmlFor="cashier-void-reason-input">Reason</label>
        <textarea id="cashier-void-reason-input" value={voidReason} onChange={event => setVoidReason(event.target.value)}
          required maxLength={500} rows={3} className="w-full rounded-lg p-2"
        />
        <div className="flex gap-2">
          <SatinButton className="px-4 py-2" type="button" onClick={() => setVoidDraft(null)}>Cancel</SatinButton>
          <SatinButton className="px-4 py-2" type="submit" variant="danger" disabled={!voidReason.trim()}>Continue</SatinButton>
        </div>
      </form>
    </SatinDialog>
  );
}
