/**
 * Payout Pay Sheet
 *
 * The bottom sheet the cage uses to hand one finisher their money, and to void
 * a mis-click. Shared by the TD Results screen and the TD Payouts screen so the
 * two behave identically at the window.
 *
 * Two modes, driven by whether the row is already paid:
 *   PAY   amount (prefilled from the recorded payout, editable), payment
 *         method, optional note, Confirm Pay.
 *   PAID  what was paid and when, plus Void Payment behind a confirm.
 *
 * Ticket scans never expose correction controls. In manual mode only,
 * a 409 ALREADY_PAID from the server is surfaced in place with a Re-Pay button
 * rather than as a dead-end error: the operator is standing at the window with
 * a player in front of them and needs a way forward.
 *
 * UI: dark theme, Inter, 44px+ targets, mobile first at 375px.
 */
import { buildTournamentPaidReceipt } from '../../../lib/commander/tournamentPayoutReceipts';
import useClubBranding from '../../../lib/commander/useClubBranding';
import { useState, useEffect, useId } from 'react';
import { Loader2, X, DollarSign, AlertTriangle, Undo2, CheckCircle2 } from 'lucide-react';
import { SatinButton, SatinDialog } from '../shared/Satin';
import {
  PAYOUT_PAYMENT_METHODS,
  DEFAULT_PAYOUT_PAYMENT_METHOD,
  voidTournamentEntryPayment,
  payoutMoney
} from '../../../lib/commander/payoutPayments';
import usePromoIdExpiredStop, { idOverridePayload } from '../promotions/usePromoIdExpiredStop';
import usePromoW9TinGate, { w9GatePayload } from '../../../lib/commander/usePromoW9TinGate';
import { apiData } from '../../../lib/commander/apiShape';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { getVenueId } from '../../../lib/commander/clientAuth';
import {
  buildActionReceiptsHtml,
  buildThermalReceiptsForJob,
  buildVoidReceiptHtml,
  buildVoidThermalPayload,
  autoPrintReceipt,
} from '../../../lib/commander/receiptTemplates';

function formatMoney(n) {
  const num = Number(n);
  if (!Number.isFinite(num)) return '$0';
  return '$' + Math.round(num).toLocaleString();
}

function formatWhen(ts) {
  if (!ts) return '--';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '--';
  return d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

/**
 * @param {object} props
 * @param {string} props.tournamentId
 * @param {object} props.row          { entry_id, player_name, position, amount, paid, paid_at, payout_status }
 * @param {Function} props.onClose
 * @param {Function} props.onDone     called after a successful pay or void
 * @param {Function} props.setToast   optional, for the parent's toast strip
 */
export default function PayoutPaySheet({ tournamentId, ticket = false, row, onClose, onDone, setToast }) {
  const titleId = useId();
  const { clubName: receiptClubName, logoUrl: receiptClubLogo } = useClubBranding();
  const owed = payoutMoney(row?.amount);
  const [amount, setAmount] = useState(String(Math.round(owed)));
  const [method, setMethod] = useState(DEFAULT_PAYOUT_PAYMENT_METHOD);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [reprinting, setReprinting] = useState(false);
  const [error, setError] = useState(null);
  const [needsForce, setNeedsForce] = useState(false);
  const [confirmVoid, setConfirmVoid] = useState(false);
  // Dual custody (2026-12-10): voiding a payment above the room's threshold,
  // or re-paying one, needs a manager or owner. The route says so with
  // MANAGER_APPROVAL_REQUIRED and this sheet then takes their PIN.
  const [managerStep, setManagerStep] = useState(null); // null | 'void' | 'repay'
  const [managerPin, setManagerPin] = useState('');
  const idStop = usePromoIdExpiredStop();
  const w9Gate = usePromoW9TinGate();

  useEffect(() => {
    setAmount(String(Math.round(payoutMoney(row?.amount))));
    setMethod(DEFAULT_PAYOUT_PAYMENT_METHOD);
    setNote('');
    setError(null);
    setNeedsForce(false);
    setConfirmVoid(false);
    setManagerStep(null);
    setManagerPin('');
  }, [row?.entry_id, row?.amount]);

  const [ticketState, setTicketState] = useState('checking');
  useEffect(() => {
    if (!ticket || !row?.entry_id) return;
    let active = true;
    commanderFetch(`/api/commander/tournaments/${tournamentId}/entries/${row.entry_id}/pay`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'ticket_status' }),
    }).then(async res => {
      const json = await res.json();
      const { spent } = apiData(json);
      if (!res.ok || !json?.success || typeof spent !== 'boolean') throw new Error();
      if (active) setTicketState(spent ? 'spent' : 'open');
    }).catch(() => { if (active) setTicketState('failed'); });
    return () => { active = false; };
  }, [ticket, row?.entry_id, tournamentId]);

  if (!row) return null;

  const entered = payoutMoney(amount);
  const variance = payoutMoney(entered - owed);
  const isPaid = !!row.paid;

  const printPaidReceipt = async (payment, { reprint = false, receiptNote } = {}) => {
    const payoutReceipt = buildTournamentPaidReceipt({
      tournamentId, entryId: row.entry_id,
      venueName: receiptClubName, venueLogoUrl: receiptClubLogo, payment,
      fallbackTournamentName: row.tournament_name, fallbackPlayerName: row.player_name,
      fallbackPosition: row.position, reprint, receiptNote,
    });
    const title = reprint ? 'Tournament Payout Reprint' : 'Tournament Payout Receipt';
    const html = buildActionReceiptsHtml([payoutReceipt], { title });
    const thermalReceipts = buildThermalReceiptsForJob({
      job_type: 'payout', payload: { receipts: [payoutReceipt] },
    });
    return autoPrintReceipt({ html, thermalReceipts, title, isReprint: reprint, openDrawer: reprint ? false : undefined });
  };

  const runReprint = async () => {
    if (reprinting) return;
    setError(null);
    setReprinting(true);
    try {
      const res = await commanderFetch(`/api/commander/tournaments/${tournamentId}/entries/${row.entry_id}/pay`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'receipt' }),
      });
      const payload = await res.json();
      if (!res.ok || !payload?.success) {
        setError(payload?.error?.message || 'Could Not Load The Recorded Payment Receipt.');
        return;
      }
      const sent = await printPaidReceipt(payload.data, { reprint: true });
      if (!sent?.printed) setError(sent?.error || 'The Reprint Could Not Be Sent.');
    } catch {
      setError('The Reprint Could Not Be Sent.');
    } finally {
      setReprinting(false);
    }
  };

  const runPay = async (force, overrideSession, { idOverride, w9Resolution } = {}) => {
    if (ticket && (force || isPaid || ticketState !== 'open')) return;
    setBusy(true);
    setError(null);
    const body = {
      amount: entered,
      payment_method: method,
      ...(note.trim() ? { notes: note.trim() } : {}),
      ...(ticket ? { action: 'ticket_pay' } : force ? { force: true } : {}),
      ...(overrideSession && overrideSession.sig ? { override_staff_session: overrideSession } : {}),
      ...idOverridePayload(idOverride),
      ...w9GatePayload(w9Resolution),
    };
    let res = null;
    let json = null;
    try {
      res = await commanderFetch(
        `/api/commander/tournaments/${tournamentId}/entries/${row.entry_id}/pay`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      );
      json = await res.json().catch(() => null);
    } catch (err) {
      console.warn('[PayoutPaySheet] pay failed:', err?.message || err);
      setBusy(false);
      setError('The Payment Could Not Be Recorded. Check The Connection.');
      return;
    }
    setBusy(false);

    if (idStop.ask(json, {
      detail: `Pay ${formatMoney(entered)} To ${row.player_name || 'Player'}`,
      retry: (ov) => runPay(force, overrideSession, { idOverride: ov, w9Resolution }),
    })) return;

    if (w9Gate.ask(json, {
      detail: `Pay ${formatMoney(entered)} To ${row.player_name || 'Player'}`,
      recipientName: row.player_name || 'Player',
      retry: (w9) => runPay(force, overrideSession, { idOverride, w9Resolution: w9 }),
    })) return;

    const errCode = json?.code || json?.error?.code || 'SERVER_ERROR';
    const errMessage = (typeof json?.error === 'string' ? json.error : json?.error?.message) || 'The Payment Could Not Be Recorded.';

    if (ticket && (errCode === 'ALREADY_PAID' || json?.data?.replayed)) {
      setTicketState('spent');
      return;
    }
    if (res.ok && json?.success) {
      idStop.close();
      w9Gate.close();
      if (!json.data?.replayed) {
        printPaidReceipt(json.data || {}, {
          receiptNote: note.trim(),
        }).catch(() => {});
      }

      if (setToast) {
        setToast({ type: 'success', text: json.data?.message || `${row.player_name} Paid ${formatMoney(entered)}.` });
      }
      if (onDone) await onDone(json.data);
      onClose();
      return;
    }

    if (w9Gate.active && w9Resolution) {
      w9Gate.fail(errMessage);
      return;
    }
    if (idOverride) {
      idStop.fail(errMessage);
      return;
    }
    if (errCode === 'ALREADY_PAID') setNeedsForce(true);
    if (errCode === 'MANAGER_APPROVAL_REQUIRED') setManagerStep('repay');
    setError(errMessage);
  };

  const runVoid = async (overrideSession) => {
    setBusy(true);
    setError(null);
    const result = await voidTournamentEntryPayment({
      tournamentId,
      entryId: row.entry_id,
      reason: note.trim() || 'Voided At The Cage Window',
      overrideSession
    });
    setBusy(false);

    if (result.ok) {
      const { voided_transaction: reversal, player_name, reason, voided_at, staff_name, voided_by_name } = result.data || {};
      if (reversal?.id) {
        const receipt = {
          venueName: receiptClubName, venueLogoUrl: receiptClubLogo,
          originalReceiptNumber: reversal.id, transactionNumber: reversal.id,
          transactionType: 'Tournament Payout', playerName: player_name,
          amount: reversal.amount, reason, timestamp: voided_at,
          staffName: staff_name, authorizerName: voided_by_name,
        };
        autoPrintReceipt({
          html: buildVoidReceiptHtml(receipt),
          thermalReceipts: [buildVoidThermalPayload(receipt)],
          title: 'Voided Tournament Payout', openDrawer: false,
        }).catch(() => {});
      }
      if (setToast) {
        setToast({ type: 'success', text: result.data?.message || `Payment To ${row.player_name} Voided.` });
      }
      if (onDone) await onDone(result.data);
      onClose();
      return;
    }
    if (result.code === 'MANAGER_APPROVAL_REQUIRED') setManagerStep('void');
    setError(result.message);
  };

  // Takes the manager or owner PIN, has the server verify it, and repeats the
  // refused action with that person's signed session.
  const approveWithManagerPin = async () => {
    const pin = managerPin.trim();
    if (!pin || busy) return;
    setBusy(true);
    setError(null);
    let session = null;
    try {
      const res = await commanderFetch('/api/commander/staff/verify-pin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venue_id: getVenueId(), pin_code: pin })
      });
      const json = await res.json().catch(() => null);
      const data = json && json.data && typeof json.data === 'object' ? json.data : (json || {});
      if (res.ok && json?.success && data.valid && data.staff && data.staff.sig) {
        session = data.staff;
      } else {
        const raw = json?.error;
        setError((raw && typeof raw === 'object' ? raw.message : raw) || (res.status === 429 ? 'Too Many Attempts, Try Again Later' : 'Invalid PIN'));
      }
    } catch (err) {
      console.warn('[PayoutPaySheet] manager PIN check failed:', err?.message || err);
      setError('The PIN Could Not Be Checked. Check The Connection.');
    }
    setManagerPin('');
    setBusy(false);
    if (!session) return;
    if (managerStep === 'void') await runVoid(session);
    else await runPay(true, session);
  };

  const managerPinBlock = managerStep ? (
    <div className="space-y-2 rounded-xl border border-[#5A7590] bg-[#132A42] px-4 py-3">
      <label htmlFor="payout-manager-pin" className="text-xs text-[#F2F7FF] block">
        Manager Or Owner PIN
      </label>
      <input
        id="payout-manager-pin"
        type="password"
        inputMode="numeric"
        autoComplete="off"
        value={managerPin}
        onChange={(e) => setManagerPin(e.target.value.replace(/[^0-9]/g, '').slice(0, 8))}
        className="w-full h-12 px-4 rounded-xl bg-[#0A1829] border border-[#5A7590] text-white text-lg text-center tracking-widest focus:outline-none focus:border-[#1054AE]"
      />
      <button
        onClick={approveWithManagerPin}
        disabled={busy || managerPin.length < 4}
        className="w-full h-12 rounded-xl bg-[#0C55C0] text-white text-sm font-bold flex items-center justify-center gap-2 active:opacity-90 disabled:opacity-50"
      >
        {busy ? <Loader2 className="w-5 h-5 animate-spin" /> : <CheckCircle2 className="w-5 h-5" />}
        Approve And Continue
      </button>
    </div>
  ) : null;

  return (
    <SatinDialog
      id="tournament-payout-payment"
      labelledBy={titleId}
      onDismiss={busy ? undefined : onClose}
      disableEscape={busy}
      sheetClassName="w-full max-w-md max-h-[92vh] overflow-y-auto p-0"
    >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-[#445E77] sticky top-0 bg-[#0A1829]">
          <div className="flex items-center gap-3 min-w-0">
            <div className={`w-10 h-10 rounded-full flex items-center justify-center flex-shrink-0 ${isPaid ? 'bg-[#0C55C0]/20' : 'bg-[#0C55C0]/20'}`}>
              {isPaid
                ? <CheckCircle2 className="w-5 h-5 text-[#F2F7FF]" />
                : <DollarSign className="w-5 h-5 text-[#F2F7FF]" />}
            </div>
            <div className="min-w-0">
              <h3 id={titleId} className="text-base font-bold text-white truncate">{row.player_name || 'Player'}</h3>
              <p className="text-xs text-[#BDD0E2]">
                {row.position ? `Place ${row.position}, ` : ''}{formatMoney(owed)} Recorded
              </p>
            </div>
          </div>
          <SatinButton
            variant="ghost"
            size="lg"
            onClick={onClose}
            disabled={busy}
            aria-label="Close"
            className="w-11 h-11 flex items-center justify-center text-[#BDD0E2] flex-shrink-0"
          >
            <X className="w-5 h-5" />
          </SatinButton>
        </div>

        <div className="px-5 py-4 space-y-4">
          {ticket && (isPaid || ticketState !== 'open') ? (
            <div role="alert" className="rounded-xl border border-[#445E77] bg-[#132A42] p-4 text-lg font-bold text-white">
              {isPaid || ticketState === 'spent' ? 'This Ticket Was Already Cashed Out'
                : ticketState === 'failed' ? 'Could Not Verify Ticket. Do Not Pay.' : 'Checking Payout Ticket'}
            </div>
          ) : isPaid ? (
            <>
              <div className="rounded-xl border border-[#1054AE]/30 bg-[#0C55C0]/10 px-4 py-3 space-y-2">
                <p className="text-sm font-semibold text-[#F2F7FF]">Already Paid</p>
                <p className="text-xs text-[#F2F7FF]">
                  {formatMoney(owed)} Handed Over On {formatWhen(row.paid_at)}.
                </p>
                <button
                  type="button"
                  onClick={runReprint}
                  disabled={reprinting}
                  className="px-3 py-1.5 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-bold text-[#F2F7FF]"
                >
                  {reprinting ? 'Reprinting Payout Receipt…' : 'Reprint Payout Receipt'}
                </button>
              </div>

              <div>
                <label htmlFor="payout-void-reason" className="text-xs text-[#BDD0E2] mb-1 block">
                  Reason (Optional)
                </label>
                <input
                  id="payout-void-reason"
                  type="text"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Wrong Player, Wrong Amount, Mis-Tap"
                  className="w-full h-12 px-4 rounded-xl bg-[#132A42] border border-[#5A7590] text-[#F2F7FF] text-sm focus:outline-none focus:border-[#1054AE]"
                />
              </div>

              {error && (
                <div className="flex items-start gap-2 px-3 py-2.5 rounded-xl bg-[#EF4444]/10 border border-[#EF4444]/30">
                  <AlertTriangle className="w-4 h-4 text-[#EF4444] flex-shrink-0 mt-0.5" />
                  <p className="text-xs text-[#EF4444]">{error}</p>
                </div>
              )}

              {managerPinBlock}

              {!confirmVoid ? (
                <button
                  onClick={() => setConfirmVoid(true)}
                  disabled={busy}
                  className="w-full h-12 rounded-xl bg-[#132A42] text-[#F2F7FF] text-sm font-bold flex items-center justify-center gap-2 active:bg-[#1B3753] disabled:opacity-50"
                >
                  <Undo2 className="w-5 h-5" /> Void This Payment
                </button>
              ) : (
                <div className="space-y-2">
                  <p className="text-xs text-[#F2F7FF]">
                    Void {formatMoney(owed)} To {row.player_name}? The Cash Row Is Reversed And This Place Goes Back On The Unpaid List.
                  </p>
                  <div className="flex gap-2">
                    <button
                      onClick={() => setConfirmVoid(false)}
                      disabled={busy}
                      className="flex-1 h-12 rounded-xl bg-[#132A42] text-[#F2F7FF] text-sm font-bold active:bg-[#1B3753] disabled:opacity-50"
                    >
                      Cancel
                    </button>
                    <button
                      onClick={() => runVoid()}
                      disabled={busy}
                      className="flex-1 h-12 rounded-xl bg-[#EF4444] text-white text-sm font-bold flex items-center justify-center gap-2 active:opacity-90 disabled:opacity-50"
                    >
                      {busy ? <Loader2 className="w-5 h-5 animate-spin" /> : <Undo2 className="w-5 h-5" />}
                      Yes, Void
                    </button>
                  </div>
                </div>
              )}
            </>
          ) : (
            <>
              <div>
                <label htmlFor="payout-amount" className="text-xs text-[#BDD0E2] mb-1 block">Amount Handed Over</label>
                <input
                  id="payout-amount"
                  type="number"
                  inputMode="numeric"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  className="w-full h-14 px-4 rounded-xl bg-[#132A42] border border-[#5A7590] text-white text-2xl font-bold text-center focus:outline-none focus:border-[#1054AE]"
                />
                {variance !== 0 && (
                  <p className="text-xs text-[#F2F7FF] mt-1.5">
                    {variance > 0
                      ? `${formatMoney(variance)} More Than The Recorded Payout. The Drawer Will Read Over By That Much.`
                      : `${formatMoney(Math.abs(variance))} Less Than The Recorded Payout. The Drawer Will Read Short By That Much.`}
                  </p>
                )}
              </div>

              <div>
                <p className="text-xs text-[#BDD0E2] mb-2">Paid By</p>
                <div className="grid grid-cols-4 gap-2">
                  {PAYOUT_PAYMENT_METHODS.map(m => (
                    <button
                      key={m.value}
                      onClick={() => setMethod(m.value)}
                      className={`h-11 rounded-xl text-xs font-semibold ${method === m.value
                        ? 'bg-[#0C55C0] text-white'
                        : 'bg-[#132A42] text-[#BDD0E2] active:bg-[#1B3753]'}`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label htmlFor="payout-note" className="text-xs text-[#BDD0E2] mb-1 block">Note (Optional)</label>
                <input
                  id="payout-note"
                  type="text"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Anything The Drawer Count Should Know"
                  className="w-full h-12 px-4 rounded-xl bg-[#132A42] border border-[#5A7590] text-[#F2F7FF] text-sm focus:outline-none focus:border-[#1054AE]"
                />
              </div>

              {error && (
                <div className="flex items-start gap-2 px-3 py-2.5 rounded-xl bg-[#EF4444]/10 border border-[#EF4444]/30">
                  <AlertTriangle className="w-4 h-4 text-[#EF4444] flex-shrink-0 mt-0.5" />
                  <p className="text-xs text-[#EF4444]">{error}</p>
                </div>
              )}

              {managerPinBlock}

              {needsForce ? (
                <div className="space-y-2">
                  <button
                    onClick={() => runPay(true)}
                    disabled={busy || !(entered > 0)}
                    className="w-full h-12 rounded-xl bg-[#EF4444] text-white text-sm font-bold flex items-center justify-center gap-2 active:opacity-90 disabled:opacity-50"
                  >
                    {busy ? <Loader2 className="w-5 h-5 animate-spin" /> : <DollarSign className="w-5 h-5" />}
                    Void The Old Payment And Re-Pay {formatMoney(entered)}
                  </button>
                  <p className="text-[11px] text-[#BDD0E2]">
                    The Previous Cash Row Is Voided First, So The Drawer Never Shows Two Live Payments For One Place.
                  </p>
                </div>
              ) : (
                <button
                  onClick={() => runPay(false)}
                  disabled={busy || !(entered > 0)}
                  className="w-full h-14 rounded-xl bg-[#0C55C0] text-white text-base font-bold flex items-center justify-center gap-2 active:opacity-90 disabled:opacity-50"
                >
                  {busy ? <Loader2 className="w-5 h-5 animate-spin" /> : <DollarSign className="w-5 h-5" />}
                  Confirm Pay {formatMoney(entered)}
                </button>
              )}

              <p className="text-[11px] text-[#BDD0E2]">
                This Records Money Leaving The Drawer. A Matching Cash Out Row Is Written Against This Tournament And Shows Up On The Reconciliation Report.
              </p>
            </>
          )}
        </div>
        {idStop.modal}
        {w9Gate.modal}
    </SatinDialog>
  );
}
