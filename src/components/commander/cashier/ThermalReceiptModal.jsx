/**
 * Type-Aware Thermal Receipt Preview & Print Modal (80mm)
 * Lazy-loaded via next/dynamic on /commander/cashier.
 * Fetches authoritative receipt details from GET /api/commander/cashier/receipt
 * when a persisted transaction ID is present, falling back cleanly to local tx data.
 */
import { useState, useEffect, useRef } from 'react';
import { Printer, Receipt, Loader2, Copy, Check } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, readJson } from '../../../lib/commander/apiShape';
import { cashTxPaymentMethodLabel } from '../../../lib/commander/paymentMethods';
import { cashierReceiptReference, cashierTenderFields } from '../../../lib/commander/cashierReceiptDetails';
import { FINANCIAL_RECEIPT_COPIES } from '../../../lib/commander/receiptCopyPolicy';
import { resolveReceiptVerificationUrl } from '../../../lib/commander/receiptTemplates';
import {
  getTxDisplayMeta,
  resolveTxType,
  resolveCashierReceiptCopies,
  formatCurrency,
  autoPrintThermalReceipt,
  displayTxNotes,
} from './cashierUtils';
import { useDialogFocus } from '../shared/Satin';

function initialCopies() {
  return resolveCashierReceiptCopies({ isReprint: true });
}

export default function ThermalReceiptModal({ transaction, onClose, onPrintBlocked, venueLogoUrl }) {
  // The page owns Escape: it closes the windows in order.
  const sheetRef = useDialogFocus({ disableEscape: true });
  const [serverReceipt, setServerReceipt] = useState(null);
  const [loading, setLoading] = useState(Boolean(transaction?.id));
  const [selectedCopies, setSelectedCopies] = useState(initialCopies);
  const [printing, setPrinting] = useState(false);
  const [copiedMirror, setCopiedMirror] = useState(false);
  const printPending = useRef(false);

  useEffect(() => {
    setSelectedCopies(initialCopies());
  }, [transaction?.id]);

  useEffect(() => {
    if (!transaction?.id) {
      setServerReceipt(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    (async () => {
      setServerReceipt(null);
      setLoading(true);
      try {
        const res = await commanderFetch(
          `/api/commander/cashier/receipt?transaction_id=${encodeURIComponent(transaction.id)}`,
          {}
        );
        if (!res.ok) return;
        const json = await readJson(res);
        if (!cancelled && json?.success) {
          const payload = apiData(json);
          if (payload?.transaction?.id === transaction.id) {
            setServerReceipt({
              ...transaction,
              ...payload.transaction,
              venue_name: payload.venue_name || transaction.venue_name,
              created_at: payload.transaction.timestamp || transaction.created_at,
            });
          }
        }
      } catch { /* the history row remains available for display */ }
      finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [transaction]);

  if (!transaction) return null;

  const verifiedReceipt = serverReceipt?.id && serverReceipt.id === transaction.id ? serverReceipt : null;
  const merged = verifiedReceipt || transaction;
  const type = resolveTxType(merged);
  const meta = getTxDisplayMeta(merged);
  const venueName = merged.venue_name || 'SMARTER.POKER';
  const amount = parseFloat(merged.amount) || 0;
  const paymentLabel = cashTxPaymentMethodLabel(merged.payment_method || 'cash');
  const timestamp = new Date(merged.created_at || merged.timestamp || Date.now()).toLocaleString();
  const receiptRef = cashierReceiptReference(merged);
  const verifyUrl = resolveReceiptVerificationUrl(merged);

  const handleCopyDigitalReceipt = async () => {
    const text = verifyUrl || [
      venueName,
      meta.heading,
      `Player: ${merged.player_name || 'Walk-Up'}`,
      `Amount: ${formatCurrency(amount)} (${paymentLabel})`,
      receiptRef ? `Receipt #: ${receiptRef}` : '',
      timestamp,
    ].filter(Boolean).join(' | ');
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        setCopiedMirror(true);
        setTimeout(() => setCopiedMirror(false), 2500);
      }
    } catch { /* clipboard unavailable */ }
  };

  const handlePrint = async () => {
    if (loading || !verifiedReceipt || printPending.current || !selectedCopies.length) return;
    printPending.current = true;
    setPrinting(true);
    try {
      const ok = await autoPrintThermalReceipt(merged, {
        venueName, venueLogoUrl, isReprint: true, copies: selectedCopies,
      });
      if (!ok) onPrintBlocked?.();
    } catch {
      onPrintBlocked?.();
    } finally {
      printPending.current = false;
      setPrinting(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/90 z-50 flex items-center justify-center p-4" onClick={onClose}>
      <div ref={sheetRef} role="dialog" aria-modal="true" aria-label="Thermal Receipt Preview" tabIndex={-1} className="bg-[#0A1829] border border-[#445E77] rounded-2xl w-full max-w-sm max-h-[90vh] overflow-y-auto"
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 py-3 border-b border-[#445E77] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Receipt className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
            <h3 className="text-base font-bold text-[#F2F7FF]">Thermal Receipt Preview</h3>
          </div>
          <button type="button" onClick={onClose} aria-label="Close Receipt Preview" className="text-[#BDD0E2] text-2xl leading-none">
            &times;
          </button>
        </div>

        {/* 80mm Paper Preview */}
        <div className="p-4">
          {loading ? (
            <div className="flex items-center justify-center py-8">
              <Loader2 className="w-6 h-6 text-[#F2F7FF] animate-spin" aria-hidden="true" />
            </div>
          ) : (
            <div className="bg-[#F2F7FF] text-[#040D18] rounded-xl p-4 font-mono text-xs shadow-inner">
              <div className="text-center font-bold text-sm">{venueName}</div>
              <div className="text-center text-[11px] opacity-80">{meta.title}</div>
              <div className="border-t border-dashed border-[#040D18]/40 my-2.5" />
              <div className="text-center font-bold text-sm tracking-wider">{meta.heading}</div>
              <div className="border-t border-dashed border-[#040D18]/40 my-2.5" />

              <div className="space-y-1">
                <div className="flex justify-between gap-2">
                  <span>{type === 'chip_fill' || type === 'table_credit' ? 'Table / Runner:' : 'Player:'}</span>
                  <span className="font-bold text-right">{merged.player_name || 'Walk-Up'}</span>
                </div>
                {merged.table_number && (
                  <div className="flex justify-between gap-2">
                    <span>Table:</span>
                    <span className="font-bold">Table #{merged.table_number}</span>
                  </div>
                )}
                {merged.seat_number && (
                  <div className="flex justify-between gap-2">
                    <span>Seat:</span>
                    <span className="font-bold">Seat {merged.seat_number}</span>
                  </div>
                )}
                {merged.timeLabel && (
                  <div className="flex justify-between gap-2">
                    <span>Time Added:</span>
                    <span className="font-bold">{merged.timeLabel}</span>
                  </div>
                )}
                {merged.tier && (
                  <div className="flex justify-between gap-2">
                    <span>Tier:</span>
                    <span className="font-bold">{merged.tier}</span>
                  </div>
                )}
                {displayTxNotes(merged.notes) && (
                  <div className="flex justify-between gap-2">
                    <span>Notes:</span>
                    <span className="font-bold text-right break-words max-w-[65%]">{displayTxNotes(merged.notes)}</span>
                  </div>
                )}
                {merged.staff_name && (
                  <div className="flex justify-between gap-2">
                    <span>Processed By:</span>
                    <span className="font-bold">{merged.staff_name}</span>
                  </div>
                )}
                {merged.authorized_by && (
                  <div className="flex justify-between gap-2">
                    <span>Authorized By:</span><span className="font-bold">{merged.authorized_by}</span>
                  </div>
                )}
                {merged.previous_dealer_name && (
                  <div className="flex justify-between gap-2">
                    <span>Previous Dealer:</span><span className="font-bold">{merged.previous_dealer_name}</span>
                  </div>
                )}
                {merged.void_transaction_id && (
                  <div className="flex justify-between gap-2">
                    <span>Void Transaction #:</span>
                    <span className="max-w-[72%] break-all text-right font-bold">{merged.void_transaction_id}</span>
                  </div>
                )}
                {merged.original_transaction_id && (
                  <div className="flex justify-between gap-2">
                    <span>Original Receipt #:</span>
                    <span className="max-w-[72%] break-all text-right font-bold">{merged.original_transaction_id}</span>
                  </div>
                )}
                {receiptRef && (
                  <div className="flex justify-between gap-2">
                    <span>Receipt #:</span>
                    <span className="max-w-[72%] break-all text-right font-bold">{receiptRef}</span>
                  </div>
                )}
                {cashierTenderFields(merged).map(({ label, amount: tenderAmount }) => (
                  <div className="flex justify-between gap-2" key={label}>
                    <span>{label}</span>
                    <span className="font-bold">{formatCurrency(tenderAmount)}</span>
                  </div>
                ))}
                {(merged.voided_at || type === 'void') && (
                  <div className="flex justify-between gap-2 text-[#EF4444]">
                    <span>Void Reason:</span>
                    <span className="font-bold text-right">{merged.void_reason || 'Reason Not Recorded'}</span>
                  </div>
                )}
              </div>

              <div className="border-t border-dashed border-[#040D18]/40 my-2.5" />
              <div className="text-center font-black text-2xl">{formatCurrency(amount)}</div>
              <div className="text-center text-[11px] uppercase mt-0.5">{paymentLabel}</div>
              <div className="border-t border-dashed border-[#040D18]/40 my-2.5" />
              <div className="text-center text-[10px] opacity-70">{timestamp}</div>
            </div>
          )}

          {!loading && !verifiedReceipt && (
            <p role="status" className="mt-3 text-sm text-[#BDD0E2]">
              The Original Receipt Could Not Be Loaded. Reopen This Preview To Try Again.
            </p>
          )}
          <fieldset disabled={loading || printing || !verifiedReceipt} className="mt-4 space-y-2 text-[#F2F7FF]">
            <legend className="mb-2 text-sm font-semibold">Receipt Copies</legend>
            {FINANCIAL_RECEIPT_COPIES.map((copy) => (
              <label className="flex items-center gap-2 text-sm" key={copy}>
                <input
                  type="checkbox"
                  checked={selectedCopies.includes(copy)}
                  onChange={(event) => {
                    const checked = event.target.checked;
                    setSelectedCopies((current) => FINANCIAL_RECEIPT_COPIES.filter(
                      (candidate) => candidate === copy ? checked : current.includes(candidate)
                    ));
                  }}
                />
                {copy}
              </label>
            ))}
          </fieldset>

          {/* Actions */}
          <div className="mt-4 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={handlePrint}
              disabled={loading || printing || !verifiedReceipt || !selectedCopies.length}
              className="flex-1 py-3 rounded-xl bg-[#0C55C0] text-white text-sm font-bold flex items-center justify-center gap-2 active:opacity-80 disabled:opacity-50"
            >
              <Printer className="w-4 h-4" aria-hidden="true" />
              {printing ? 'Sending To Printer' : 'Reprint Receipt'}
            </button>
            <button
              type="button"
              data-testid="copy-receipt-verify-link-btn"
              onClick={handleCopyDigitalReceipt}
              disabled={loading}
              className="px-3.5 py-3 rounded-xl bg-[#132A42] border border-[#445E77] text-[#F2F7FF] text-xs font-bold flex items-center justify-center gap-1.5 active:bg-[#1B3753]"
            >
              {copiedMirror ? <Check className="w-4 h-4" aria-hidden="true" /> : <Copy className="w-4 h-4" aria-hidden="true" />}
              {copiedMirror ? 'Copied' : (verifyUrl ? 'Copy Verification Link' : 'Copy Digital Receipt')}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-3 rounded-xl bg-[#132A42] border border-[#445E77] text-[#BDD0E2] text-sm font-semibold active:bg-[#1B3753]"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
