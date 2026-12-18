import { useConfirmationClub } from '../../../lib/commander/clubConfirmation';
import { SatinButton } from '../shared/Satin';
/**
 * Lazy-Loaded Secondary Modals & Panels for /commander/cashier
 *
 * Extracted via next/dynamic({ ssr: false }) to drop First-Load JS on
 * /commander/cashier comfortably below its performance budget while
 * preserving exact keyboard, focus, PIN, and #SMARTERDESIGN contracts.
 */
import {
  Lock, Loader2, Delete, QrCode, Search, ChevronDown, Users,
  DollarSign, Banknote, CreditCard, CheckCircle2, AlertTriangle, Printer,
  RefreshCw, Receipt,
} from 'lucide-react';
import { CASH_TX_PAYMENT_METHOD_OPTIONS, cashTxPaymentMethodLabel } from '../../../lib/commander/paymentMethods';
import { resolveTxType, getTxDisplayMeta, displayTxNotes } from './cashierUtils';

export function CashierPinSubmitButton({
  action,
  label,
  color = '#0C55C0',
  disabled = false,
  pinCached,
  verifiedStaff,
  actionLoading,
  onLockPin,
  onRequestPin,
}) {
  const club = useConfirmationClub();
  return (
    <>
      <p className="normal-case">{club.name}</p>
      {pinCached && (
        <div className="flex items-center justify-between p-2 rounded-lg bg-[#0C55C0]/10 mb-2">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
            <span className="text-xs text-[#F2F7FF] font-medium">
              Verified As {verifiedStaff?.display_name || 'Staff'}
            </span>
          </div>
          <button type="button" onClick={onLockPin} className="text-xs text-[#BDD0E2] flex items-center gap-1">
            <Lock className="w-3 h-3" aria-hidden="true" /> Lock
          </button>
        </div>
      )}
      <button
        type="button"
        onClick={() => onRequestPin(action)}
        disabled={actionLoading || disabled}
        className="w-full py-3.5 rounded-xl text-base font-bold flex items-center justify-center gap-2 text-white active:opacity-80 disabled:opacity-50"
        style={{ backgroundColor: color }}
      >
        {actionLoading ? (
          <Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" />
        ) : (
          !pinCached && <Lock className="w-4 h-4 mr-1" aria-hidden="true" />
        )}
        {label}
      </button>
    </>
  );
}

export function CashierSuccessOverlay({ successOverlay }) {
  if (!successOverlay) return null;
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/90" style={{ animation: 'fadeIn 0.2s ease-out' }}>
      <div className="bg-[#0A1829] rounded-2xl px-10 py-8 text-center border border-[#445E77] shadow-2xl" style={{ animation: 'scaleIn 0.3s ease-out', minWidth: '320px' }}>
        <div className="w-24 h-24 rounded-full bg-[#0C55C0]/20 flex items-center justify-center mx-auto mb-5">
          <CheckCircle2 className="w-14 h-14 text-[#F2F7FF]" aria-hidden="true" />
        </div>
        <h2 className="text-2xl font-bold text-[#F2F7FF] mb-2">{successOverlay.title}</h2>
        <p className="text-4xl font-black text-[#F2F7FF] mb-3">{successOverlay.amount}</p>
        <p className="text-base text-[#BDD0E2] mb-1">{successOverlay.detail}</p>
        {successOverlay.balance && (
          <p className="text-sm font-semibold text-[#F2F7FF] mt-2 bg-[#0C55C0]/10 px-4 py-2 rounded-xl inline-block">
            {successOverlay.balance}
          </p>
        )}
      </div>
    </div>
  );
}

export function CashierTransactionLogPanel({
  transactions = [],
  totalCount = 0,
  formatCurrency,
  onPreviewReceipt,
  onVoidTransaction,
  onLoadMore,
  loadingMore = false,
}) {
  const hasMore = Number(totalCount) > transactions.length;
  return (
    <div className="mx-2 mt-2">
      {transactions.length > 0 && (
        <div className="flex items-center justify-between mb-2">
          <p className="text-xs text-[#BDD0E2] font-semibold">
            {hasMore
              ? `Showing ${transactions.length} Of ${Number(totalCount)} Transactions Today`
              : `${transactions.length} Transactions Today`}
          </p>
          <button
            type="button"
            onClick={() => { if (transactions.length > 0) onPreviewReceipt(transactions[0]); }}
            className="text-[10px] text-[#F2F7FF] font-semibold px-2.5 py-1 rounded-lg bg-[#0C55C0]/15 flex items-center gap-1"
          >
            <Receipt className="w-3 h-3" aria-hidden="true" /> Preview Last Receipt
          </button>
        </div>
      )}

      {transactions.length > 0 ? (
        <div className="bg-[#0A1829] border border-[#445E77] rounded-xl overflow-hidden max-h-80 overflow-y-auto divide-y divide-[#445E77]">
          {transactions.map((tx) => {
            const txType = resolveTxType(tx);
            const meta = getTxDisplayMeta(tx);
            const txTime = new Date(tx.created_at);
            const minsAgo = (Date.now() - txTime.getTime()) / 60000;
            const isVoidable = minsAgo <= 15;
            const isVoidTx = !!tx.voided_at || txType === 'void' || (tx.notes || '').includes('VOID') || (tx.notes || '').includes('REFUND');
            const isOutflow = isVoidTx || txType === 'cash_out' || txType === 'chip_fill';

            const amountColor = isVoidTx || txType === 'cash_out'
              ? 'text-[#EF4444]'
              : txType === 'chip_fill' || txType === 'time_purchase'
                ? 'text-[#F2F7FF]'
                : 'text-[#F2F7FF]';

            return (
              <div key={tx.id} className="px-4 py-2.5 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <div className={`w-7 h-7 rounded-full flex items-center justify-center shrink-0 ${isVoidTx || txType === 'cash_out' ? 'bg-[#EF4444]/15' : 'bg-[#0C55C0]/15'}`}>
                    <DollarSign className={`w-3.5 h-3.5 ${amountColor}`} aria-hidden="true" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <p className="text-xs font-medium text-[#F2F7FF] truncate">{tx.player_name}</p>
                      <span className="text-[9px] font-bold uppercase px-1.5 py-0.5 rounded bg-[#132A42] text-[#F2F7FF] shrink-0">
                        {meta.label}
                      </span>
                    </div>
                    <p className="text-[10px] text-[#BDD0E2] truncate">
                      {displayTxNotes(tx.notes) || meta.label} • {cashTxPaymentMethodLabel(tx.payment_method || 'cash')} • {txTime.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <span className={`text-sm font-bold ${amountColor}`}>
                    {isOutflow ? '-' : ''}{formatCurrency(parseFloat(tx.amount) || 0)}
                  </span>
                  <button
                    type="button"
                    aria-label="Preview Thermal Receipt"
                    onClick={() => onPreviewReceipt(tx)}
                    className="w-7 h-7 rounded-lg bg-[#132A42] flex items-center justify-center active:bg-[#1B3753]"
                  >
                    <Receipt className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
                  </button>
                  {!isVoidTx && (
                    <button
                      type="button"
                      onClick={() => {
                        const voidKind =
                          txType === 'time_purchase' ? 'time'
                            : txType === 'membership' ? 'membership'
                              : txType;
                        const minsMatch = (tx.notes || '').match(/Time Purchase:\s*(\d+)\s*minutes/);
                        const mins = minsMatch ? parseInt(minsMatch[1], 10) : 0;
                        onVoidTransaction(tx.id, voidKind, {
                          member_id: tx.member_id, session_id: tx.session_id, prepaid_receipt_id: tx.prepaid_receipt_id,
                          player_name: tx.player_name,
                          amount: parseFloat(tx.amount) || 0,
                          payment_method: tx.payment_method,
                          notes: tx.notes,
                          minutes: mins,
                          created_at: tx.created_at,
                        });
                      }}
                      className={`px-1.5 py-1 rounded-lg text-[9px] font-bold ${
                        isVoidable ? 'bg-[#EF4444]/15 text-[#EF4444]' : 'bg-[#1054AE]/15 text-[#F2F7FF]'
                      }`}
                    >
                      {isVoidable ? 'VOID' : 'REFUND'}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-6 text-center">
          <p className="text-sm text-[#BDD0E2]">No Transactions Today</p>
        </div>
      )}
      {hasMore && transactions.length > 0 && typeof onLoadMore === 'function' && (
        <div className="mt-2 flex justify-center">
          <SatinButton
            variant="secondary"
            size="sm"
            disabled={loadingMore}
            onClick={onLoadMore}
            data-testid="cashier-log-load-more"
            className="inline-flex items-center gap-1.5 text-xs"
          >
            {loadingMore && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
            {loadingMore ? 'Loading...' : 'Load More'}
          </SatinButton>
        </div>
      )}
    </div>
  );
}

export function CashierAddTimeModal({
  selectedPlayer,
  timeOptions = [],
  selectedTime,
  setSelectedTime,
  timePayMethod,
  setTimePayMethod,
  timePricingUnavailable,
  pricingLoading,
  recentTimeTxs = [],
  showRecentTime,
  setShowRecentTime,
  formatCurrency,
  onClose,
  onFindPlayer,
  onRetryPricing,
  onVoidTransaction,
  pinCached,
  verifiedStaff,
  actionLoading,
  onLockPin,
  onRequestPin,
  timeRateUnavailableLabel = 'Time Rate Unavailable',
  retryPricingLabel = 'Retry Pricing',
}) {
  const selectedOpt = selectedTime
    ? (timeOptions.find((o) => o.key === selectedTime)
      || timeOptions.find((o) => o.minutes === selectedTime)
      || null)
    : null;
  const timePrice = selectedOpt?.price || 0;

  return (
    <div className="fixed inset-0 bg-black/90 z-50 flex flex-col" onClick={onClose}>
      <div className="bg-[#0A1829] w-full h-full overflow-y-auto p-5" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-lg font-bold text-[#F2F7FF]">Add Time</h3>
          <button type="button" aria-label="Close Add Time Modal" onClick={onClose} className="text-[#BDD0E2] text-2xl leading-none">&times;</button>
        </div>
        {selectedPlayer ? (
          <div className="bg-[#0C55C0]/10 border border-[#1054AE]/30 rounded-xl p-3 mb-4 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Users className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
              <span className="text-sm text-[#F2F7FF] font-medium">{selectedPlayer.player_name}</span>
            </div>
            <span className="text-xs text-[#F2F7FF] font-medium">
              Balance: {Math.floor((selectedPlayer.time_balance_minutes || 0) / 60)}h {(selectedPlayer.time_balance_minutes || 0) % 60}m
            </span>
          </div>
        ) : (
          <div className="mb-4">
            <p className="text-xs text-[#EF4444] font-semibold mb-2">Select A Player First</p>
            <button
              type="button"
              onClick={onFindPlayer}
              className="w-full bg-[#0C55C0] text-white py-3.5 rounded-xl text-sm font-bold flex items-center justify-center gap-2"
            >
              <Search className="w-4 h-4" aria-hidden="true" /> Scan Or Search For Player
            </button>
          </div>
        )}

        {timePricingUnavailable ? (
          <div className="mb-4 p-4 rounded-xl bg-[#EF4444]/15 border border-[#EF4444]/35">
            <div className="flex items-center gap-2 mb-2">
              <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0" aria-hidden="true" />
              <span className="text-sm text-[#EF4444] font-bold">{timeRateUnavailableLabel}</span>
            </div>
            <p className="text-xs text-[#BDD0E2] mb-3">
              Unable To Load Hourly Time Rate Or Packages. Time Sales Are Blocked To Prevent Free Grants.
            </p>
            <button
              type="button"
              onClick={onRetryPricing}
              disabled={pricingLoading}
              className="px-3.5 py-2 rounded-lg bg-[#0C55C0] text-white text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${pricingLoading ? 'animate-spin' : ''}`} aria-hidden="true" />
              {retryPricingLabel}
            </button>
          </div>
        ) : (
          <>
            <p className="text-xs font-semibold text-[#BDD0E2] uppercase tracking-wider mb-2">Select Time Package</p>
            <div className="grid grid-cols-2 gap-2 mb-4">
              {timeOptions.map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => setSelectedTime(opt.key)}
                  className={`py-3 px-2 rounded-xl text-left ${selectedTime === opt.key ? 'bg-[#0C55C0] text-white' : 'bg-[#132A42] text-[#F2F7FF] active:bg-[#1B3753]'}`}
                >
                  <span className="text-sm font-bold block">{opt.label}</span>
                  <span className={`text-xs font-semibold ${selectedTime === opt.key ? 'text-white/80' : 'text-[#F2F7FF]'}`}>
                    {formatCurrency(opt.price)}
                  </span>
                </button>
              ))}
            </div>
          </>
        )}

        {selectedTime && !timePricingUnavailable && (
          <div className="bg-[#0C55C0]/10 border border-[#1054AE]/30 rounded-xl p-4 mb-4 flex items-center justify-between">
            <span className="text-sm font-semibold text-[#F2F7FF]">Total Due</span>
            <span className="text-2xl font-black text-[#F2F7FF]">{formatCurrency(timePrice)}</span>
          </div>
        )}

        <p className="text-xs font-semibold text-[#BDD0E2] uppercase tracking-wider mb-2">Payment Method</p>
        <div className="grid grid-cols-4 gap-1.5 mb-4">
          {CASH_TX_PAYMENT_METHOD_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              onClick={() => setTimePayMethod(opt.value)}
              className={`py-2.5 px-2 rounded-lg text-xs font-bold flex items-center justify-center gap-1 ${
                timePayMethod === opt.value ? 'bg-[#0C55C0] text-white' : 'bg-[#132A42] text-[#BDD0E2]'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <CashierPinSubmitButton
          action="addtime"
          color="#0C55C0"
          label={
            timePricingUnavailable
              ? timeRateUnavailableLabel
              : `Collect ${formatCurrency(timePrice)} - ${selectedOpt?.label || 'Time'}`
          }
          disabled={timePricingUnavailable || !selectedTime || !selectedPlayer?.id || timePrice <= 0}
          pinCached={pinCached}
          verifiedStaff={verifiedStaff}
          actionLoading={actionLoading}
          onLockPin={onLockPin}
          onRequestPin={onRequestPin}
        />

        {(!selectedPlayer?.id || !selectedTime) && !timePricingUnavailable && (
          <p className="text-xs text-center text-[#BDD0E2] mt-2">
            {!selectedPlayer?.id ? 'Select A Player Above To Continue' : 'Choose A Time Package Above'}
          </p>
        )}

        {recentTimeTxs.length > 0 && (
          <div className="mt-4">
            <button
              type="button"
              onClick={() => setShowRecentTime(!showRecentTime)}
              className="w-full flex items-center justify-between py-2 px-3 rounded-lg bg-[#132A42]/30 text-[#BDD0E2] text-xs font-semibold uppercase tracking-wider"
            >
              <span>Recent Time Sales (Void If Mistake)</span>
              <ChevronDown className={`w-4 h-4 transition-transform ${showRecentTime ? 'rotate-180' : ''}`} aria-hidden="true" />
            </button>
            {showRecentTime && (
              <div className="space-y-1 mt-2">
                {recentTimeTxs.slice(0, 5).map((tx) => {
                  const minsMatch = (tx.notes || '').match(/Time Purchase:\s*(\d+)\s*minutes/);
                  const mins = minsMatch ? parseInt(minsMatch[1], 10) : 0;
                  return (
                    <div key={tx.id} className="bg-[#040D18] rounded-lg p-2.5 flex items-center justify-between">
                      <div>
                        <p className="text-xs font-semibold text-[#F2F7FF]">{tx.player_name}</p>
                        <p className="text-[10px] text-[#BDD0E2]">
                          {displayTxNotes(tx.notes)} • {formatCurrency(parseFloat(tx.amount) || 0)} • {new Date(tx.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => onVoidTransaction(tx.id, 'time', {
                          member_id: tx.member_id, session_id: tx.session_id, prepaid_receipt_id: tx.prepaid_receipt_id,
                          player_name: tx.player_name,
                          amount: parseFloat(tx.amount) || 0,
                          payment_method: tx.payment_method,
                          notes: tx.notes,
                          minutes: mins,
                          created_at: tx.created_at,
                        })}
                        className="px-2 py-1 rounded-lg bg-[#EF4444]/15 text-[#EF4444] text-[10px] font-bold"
                      >
                        VOID
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export function CashierPinKeypad({ pinDigits, pinError, pinVerifying, onDigit, onDelete, onSubmit, onClose }) {
  const club = useConfirmationClub();
  const canSubmit = !pinVerifying && pinDigits.length === 4;
  return (
    <div className="fixed inset-0 bg-black/70 z-[60] flex items-center justify-center" onClick={onClose}>
      <div className="bg-[#0A1829] border border-[#445E77] w-full max-w-xs rounded-2xl p-5" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-2 justify-center mb-3">
          <Lock className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />
          <span className="text-sm font-bold text-[#F2F7FF]">Enter Employee PIN</span><span className="normal-case">{club.name}</span>
        </div>
        <div className="flex justify-center gap-2.5 mb-3">
          {[0, 1, 2, 3].map((i) => (
            <div
              key={i}
              className={`w-4 h-4 rounded-full border-2 ${
                i < pinDigits.length
                  ? 'bg-[#0C55C0] border-[#1054AE]'
                  : 'border-[#5A7590]'
              }`}
            />
          ))}
        </div>
        {pinError && <p role="alert" className="text-xs text-[#EF4444] text-center mb-2">{pinError}</p>}
        {pinVerifying ? (
          <div className="flex justify-center py-4">
            <Loader2 className="w-5 h-5 text-[#F2F7FF] animate-spin" aria-hidden="true" />
          </div>
        ) : (
          <>
            <div className="grid grid-cols-3 gap-2">
              {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((d) => (
                <button
                  key={d}
                  type="button"
                  disabled={pinVerifying || pinDigits.length >= 4}
                  onClick={() => onDigit(String(d))}
                  className="py-3 rounded-xl bg-[#132A42] text-[#F2F7FF] text-lg font-bold active:bg-[#1B3753] disabled:opacity-50"
                >
                  {d}
                </button>
              ))}
              <button
                type="button"
                onClick={onClose}
                className="py-3 rounded-xl bg-[#EF4444]/10 text-[#EF4444] text-xs font-bold"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={pinVerifying || pinDigits.length >= 4}
                onClick={() => onDigit('0')}
                className="py-3 rounded-xl bg-[#132A42] text-[#F2F7FF] text-lg font-bold active:bg-[#1B3753] disabled:opacity-50"
              >
                0
              </button>
              <button
                type="button"
                aria-label="Delete Digit"
                onClick={onDelete}
                className="py-3 rounded-xl bg-[#132A42] text-[#BDD0E2] flex items-center justify-center active:bg-[#1B3753]"
              >
                <Delete className="w-5 h-5" aria-hidden="true" />
              </button>
            </div>
            <button
              type="button"
              onClick={() => onSubmit?.()}
              disabled={!canSubmit}
              className="w-full mt-3 py-2.5 rounded-xl bg-[#0C55C0] text-white text-sm font-bold disabled:opacity-40"
            >
              Confirm PIN
            </button>
          </>
        )}
      </div>
    </div>
  );
}

export function CashierPlayerSearchModal({
  showClubFeatures = true,
  searchQuery,
  setSearchQuery,
  searchResults,
  searchLoading,
  searchLoadedOnce,
  searchError = false,
  onRetrySearch,
  onClose,
  onStartScan,
  onScanResult,
  onSelectMember,
}) {
  return (
    <div
      className="fixed inset-0 bg-black/90 z-50 flex flex-col"
      onClick={onClose}
    >
      <div className="bg-[#0A1829] w-full h-full overflow-y-auto p-5" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-lg font-bold text-[#F2F7FF]">Find Player</h3>
          <button
            type="button"
            aria-label="Close Find Player"
            onClick={onClose}
            className="text-[#BDD0E2] text-2xl leading-none"
          >
            &times;
          </button>
        </div>

        <button
          type="button"
          onClick={onStartScan}
          className="w-full bg-[#0C55C0] text-white py-3.5 rounded-xl text-sm font-bold flex items-center justify-center gap-2 mb-4"
        >
          <QrCode className="w-5 h-5" aria-hidden="true" /> Scan Player Card (QR Code)
        </button>

        <div className="flex items-center gap-3 mb-4">
          <div className="flex-1 h-px bg-[#132A42]" />
          <span className="text-xs text-[#BDD0E2] font-medium">OR SEARCH MANUALLY</span>
          <div className="flex-1 h-px bg-[#132A42]" />
        </div>

        <div className="relative mb-3">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-[#BDD0E2]" aria-hidden="true" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              const trimmed = (e.currentTarget?.value ?? searchQuery).trim();
              const upper = trimmed.toUpperCase();
              const looksLikeCardScan =
                upper.startsWith('CMDV2.') ||
                upper.startsWith('CMD-') ||
                upper.startsWith('STAFF-') ||
                upper.startsWith('MBR-') ||
                upper.startsWith('SP-') ||
                trimmed.includes('/check-in/') ||
                /[?&](?:code|qr_code|member_number)=/i.test(trimmed) ||
                (/^[A-Za-z0-9_-]{4,48}$/.test(trimmed) && /\d/.test(trimmed) && trimmed.includes('-'));
              if (e.key === 'Enter' && looksLikeCardScan) {
                e.preventDefault();
                onScanResult(trimmed);
              }
            }}
            placeholder="Search By Name, Phone, Or Scan QR..."
            aria-label="Search By Name Or Phone"
            autoFocus
            className="w-full bg-[#132A42] border border-[#5A7590] rounded-xl pl-10 pr-4 py-3 text-[#F2F7FF] text-base font-medium outline-none focus:border-[#1054AE] placeholder:text-[#7F97B0]"
          />
          {searchLoading && (
            <Loader2 className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#F2F7FF] animate-spin" aria-hidden="true" />
          )}
        </div>

        {searchResults.length > 0 && (
          <div className="space-y-2">
            {searchResults.map((m) => {
              const name = m.name || `${m.first_name || ''} ${m.last_name || ''}`.trim();
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => onSelectMember(m)}
                  className="w-full bg-[#132A42]/50 border border-[#5A7590] rounded-xl p-3 flex items-center gap-3 text-left active:bg-[#1B3753]"
                >
                  <div className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 ${m._is_staff ? 'bg-[#1054AE]/20' : 'bg-[#0C55C0]/20'}`}>
                    <span className={`text-sm font-bold ${m._is_staff ? 'text-[#F2F7FF]' : 'text-[#F2F7FF]'}`}>
                      {(name[0] || '?').toUpperCase()}
                    </span>
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-bold text-[#F2F7FF] truncate">{name || 'Unknown'}</p>
                    <p className="text-xs text-[#BDD0E2]">
                      {m._is_staff && (
                        <span className="text-[#F2F7FF] font-semibold">
                          {(m._staff_role || 'Staff').toUpperCase()} •{' '}
                        </span>
                      )}
                      {m.member_number && `Card #${m.member_number} • `}{m.phone || 'No Phone'}
                      {showClubFeatures && m.membership_tier && ` • ${m.membership_tier.charAt(0).toUpperCase() + m.membership_tier.slice(1)} Member`}
                    </p>
                  </div>
                  <ChevronDown className="w-4 h-4 text-[#BDD0E2] -rotate-90 shrink-0" aria-hidden="true" />
                </button>
              );
            })}
          </div>
        )}

        {searchError && !searchLoading && (
          <div role="alert" data-testid="cashier-player-search-error" className="text-center py-6">
            <p className="text-sm font-semibold text-[#EF4444] mb-3">Could Not Search Players</p>
            <SatinButton variant="secondary" onClick={onRetrySearch} className="min-h-[44px] px-4 text-xs font-bold">
              Retry
            </SatinButton>
          </div>
        )}

        {!searchError && searchQuery.length >= 2 && searchResults.length === 0 && !searchLoading && (
          <div className="text-center py-6">
            <p className="text-sm text-[#BDD0E2]">No Players Found For &quot;{searchQuery}&quot;</p>
          </div>
        )}

        {!searchError && searchResults.length === 0 && !searchQuery && !searchLoading && searchLoadedOnce && (
          <div className="text-center py-6">
            <p className="text-sm text-[#BDD0E2]">No Recent Members Found</p>
          </div>
        )}

        {searchResults.length === 0 && !searchQuery && (searchLoading || !searchLoadedOnce) && (
          <div className="text-center py-6">
            <Loader2 className="w-5 h-5 text-[#F2F7FF] animate-spin mx-auto mb-2" aria-hidden="true" />
            <p className="text-sm text-[#BDD0E2]">Loading Members...</p>
          </div>
        )}
      </div>
    </div>
  );
}

export function CashierBuyInModal({
  selectedPlayer,
  quickAmounts,
  buyInAmount,
  setBuyInAmount,
  payMethod,
  setPayMethod,
  formatCurrency,
  onClose,
  onFindPlayer,
  pinSubmitNode,
  pinCached,
  verifiedStaff,
  actionLoading,
  onLockPin,
  onRequestPin,
}) {
  const parsedAmount = parseFloat(buyInAmount);
  return (
    <div className="fixed inset-0 bg-black/90 z-50 flex flex-col" onClick={onClose}>
      <div className="bg-[#0A1829] w-full h-full overflow-y-auto p-5" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-lg font-bold text-[#F2F7FF]">Cash Game Buy-In</h3>
          <button type="button" aria-label="Close Buy-In Modal" onClick={onClose} className="text-[#BDD0E2] text-2xl leading-none">&times;</button>
        </div>
        <div className="bg-[#132A42]/30 rounded-xl p-3 mb-4 flex items-center gap-2">
          <Users className="w-4 h-4 text-[#BDD0E2]" aria-hidden="true" />
          <span className="text-sm text-[#F2F7FF] font-medium">{selectedPlayer?.player_name || 'Walk-Up Player'}</span>
          <button
            type="button"
            onClick={onFindPlayer}
            className="text-xs text-[#F2F7FF] ml-auto font-semibold"
          >
            {selectedPlayer ? 'Change Player' : 'Find Player'}
          </button>
        </div>
        <p className="text-xs font-semibold text-[#BDD0E2] uppercase tracking-wider mb-2">Select Amount</p>
        <div className="grid grid-cols-3 gap-2 mb-4">
          {quickAmounts.map((qa) => (
            <button
              key={qa}
              type="button"
              onClick={() => setBuyInAmount(String(qa))}
              className={`py-3 rounded-xl text-sm font-bold ${buyInAmount === String(qa) ? 'bg-[#0C55C0] text-white' : 'bg-[#132A42] text-[#F2F7FF] active:bg-[#1B3753]'}`}
            >
              ${qa}
            </button>
          ))}
        </div>
        <div className="relative mb-4">
          <DollarSign className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-[#BDD0E2]" aria-hidden="true" />
          <input
            type="number"
            min="0"
            step="0.01"
            value={buyInAmount}
            onChange={(e) => setBuyInAmount(e.target.value)}
            placeholder="Custom Amount"
            aria-label="Custom Amount"
            className="w-full bg-[#132A42] border border-[#5A7590] rounded-xl pl-10 pr-4 py-3 text-[#F2F7FF] text-lg font-bold outline-none focus:border-[#1054AE] placeholder:text-[#7F97B0]"
          />
        </div>
        <p className="text-xs font-semibold text-[#BDD0E2] uppercase tracking-wider mb-2">Payment Method</p>
        <div className="grid grid-cols-4 gap-1.5 mb-4">
          {CASH_TX_PAYMENT_METHOD_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              onClick={() => setPayMethod(opt.value)}
              className={`py-2.5 px-2 rounded-lg text-xs font-bold flex items-center justify-center gap-1 ${
                payMethod === opt.value ? 'bg-[#0C55C0] text-white' : 'bg-[#132A42] text-[#BDD0E2]'
              }`}
            >
              {opt.value === 'cash' && <Banknote className="w-3.5 h-3.5" aria-hidden="true" />}
              {opt.value === 'card' && <CreditCard className="w-3.5 h-3.5" aria-hidden="true" />}
              {opt.label}
            </button>
          ))}
        </div>
        {pinSubmitNode || (
          <CashierPinSubmitButton
            action="buyin"
            label={`Print Buy-In Receipt${buyInAmount && parsedAmount > 0 ? ` - ${formatCurrency(parsedAmount)}` : ''}`}
            disabled={!buyInAmount || parsedAmount <= 0}
            pinCached={pinCached}
            verifiedStaff={verifiedStaff}
            actionLoading={actionLoading}
            onLockPin={onLockPin}
            onRequestPin={onRequestPin}
          />
        )}
      </div>
    </div>
  );
}

export function CashierMembershipModal({
  selectedPlayer,
  membershipTiers,
  selectedTier,
  setSelectedTier,
  memberPayMethod,
  setMemberPayMethod,
  membershipQuote = null,
  membershipQuoteError = '',
  membershipQuoteLoading = false,
  onRetryMembershipQuote,
  membershipPromoInput = '',
  setMembershipPromoInput = () => {},
  membershipPromo = '',
  onApplyMembershipPromo = () => {},
  onClearMembershipPromo = () => {},
  membershipPricingUnavailable,
  pricingLoading,
  recentMembershipTxs,
  showRecentMembership,
  setShowRecentMembership,
  formatCurrency,
  onClose,
  onFindPlayer,
  onLoadHistory,
  onRetryPricing,
  onVoidTransaction,
  onPrintNewCard,
  pinSubmitNode,
  pinCached,
  verifiedStaff,
  actionLoading,
  onLockPin,
  onRequestPin,
}) {
  const activeTier = selectedTier ? membershipTiers.find((t) => t.planId === selectedTier) : null;
  const quote = membershipQuote && activeTier && membershipQuote.plan_id === activeTier.planId ? membershipQuote : null;
  const dueAmount = quote ? Number(quote.final_price) : (activeTier?.price || 0);
  const credit = quote ? Number(quote.upgrade_credit || 0) : 0;
  const promoOff = quote ? Number(quote.promo_discount || 0) : 0;
  const promoBlocked = Boolean(membershipPromo) && !quote;
  // A member's price comes from the server quote (credit and promo applied).
  // With no quote there is no price to collect: the list price is not shown as due.
  const quoteMissing = Boolean(activeTier && selectedPlayer?.id && !String(selectedPlayer.id).startsWith('wl-') && !quote);
  return (
    <div className="fixed inset-0 bg-black/90 z-50 flex flex-col" onClick={onClose}>
      <div className="bg-[#040D18] w-full h-full overflow-y-auto p-5" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-4 pb-3 border-b border-[#445E77]">
          <h3 className="text-lg font-bold text-[#F2F7FF]">Update Membership</h3>
          <button type="button" aria-label="Close Membership Modal" onClick={onClose} className="text-[#BDD0E2] text-2xl leading-none">&times;</button>
        </div>
        {selectedPlayer ? (
          <div className="bg-[#132A42]/30 rounded-xl p-3 mb-4 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Users className="w-4 h-4 text-[#BDD0E2]" aria-hidden="true" />
              <span className="text-sm text-[#F2F7FF] font-medium">{selectedPlayer.player_name}</span>
              <button type="button" onClick={onLoadHistory} className="text-xs text-[#F2F7FF] font-semibold underline">
                History
              </button>
            </div>
            <span className="text-xs text-[#BDD0E2]">
              Current: {selectedPlayer.membership_tier ? selectedPlayer.membership_tier.charAt(0).toUpperCase() + selectedPlayer.membership_tier.slice(1) : 'None'}
            </span>
          </div>
        ) : (
          <div className="mb-4">
            <p className="text-xs text-[#F2F7FF] font-semibold mb-2">Select A Player First</p>
            <button
              type="button"
              onClick={onFindPlayer}
              className="w-full bg-[#0C55C0]/15 border border-[#1054AE]/30 text-[#F2F7FF] py-3 rounded-xl text-sm font-bold flex items-center justify-center gap-2"
            >
              <Search className="w-4 h-4" aria-hidden="true" /> Scan Or Search For Player
            </button>
          </div>
        )}

        <p className="text-xs font-semibold text-[#BDD0E2] uppercase tracking-wider mb-2">Select Membership Tier</p>
        <div className="space-y-2 mb-4">
          {membershipTiers.map((t) => {
            const expires = new Date();
            expires.setDate(expires.getDate() + t.duration);
            return (
              <button
                key={t.planId}
                type="button"
                onClick={() => setSelectedTier(t.planId)}
                className={`w-full rounded-xl p-3 flex items-center gap-3 text-left border-2 ${
                  selectedTier === t.planId ? 'border-[#1054AE] bg-[#0C55C0]/10' : 'border-[#445E77] bg-[#132A42]/30'
                }`}
              >
                <div className="w-3 h-3 rounded-full" style={{ backgroundColor: t.color }} />
                <div className="flex-1">
                  <div className="flex items-center justify-between">
                    <p className="text-sm font-bold text-[#F2F7FF]">{t.label}</p>
                    <span className={`text-sm font-bold ${selectedTier === t.planId ? 'text-[#F2F7FF]' : 'text-[#BDD0E2]'}`}>
                      {membershipPricingUnavailable ? 'Unavailable' : (t.price > 0 ? formatCurrency(t.price) : 'Free')}
                    </span>
                  </div>
                  <p className="text-xs text-[#BDD0E2]">Expires {expires.toLocaleDateString()}</p>
                </div>
                {selectedTier === t.planId && <CheckCircle2 className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" />}
              </button>
            );
          })}
        </div>

        {activeTier && !membershipPricingUnavailable && selectedPlayer?.id && (
          <div className="mb-4">
            <p className="text-xs font-semibold text-[#BDD0E2] uppercase tracking-wider mb-2">Promo Code</p>
            <div className="flex gap-2">
              <input
                type="text"
                value={membershipPromoInput}
                onChange={(e) => setMembershipPromoInput(e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 24))}
                onKeyDown={(e) => { if (e.key === 'Enter' && membershipPromoInput) onApplyMembershipPromo(); }}
                placeholder="Enter Code"
                aria-label="Membership Promo Code"
                autoCapitalize="characters"
                className="flex-1 min-h-[44px] rounded-lg px-3 text-sm font-bold tracking-wider text-[#F2F7FF] placeholder:text-[#5D7690]"
              />
              {membershipPromo ? (
                <SatinButton variant="secondary" onClick={onClearMembershipPromo} className="min-h-[44px] px-4 text-xs font-bold">
                  Remove
                </SatinButton>
              ) : (
                <SatinButton variant="primary" onClick={onApplyMembershipPromo} disabled={!membershipPromoInput}
                  className="min-h-[44px] px-4 text-xs font-bold">
                  Apply
                </SatinButton>
              )}
            </div>
            {membershipQuoteError && (
              <div role="alert" data-testid="membership-quote-error" className="mt-1.5 flex items-center justify-between gap-2">
                <p className="text-xs font-semibold text-[#EF4444]">{membershipQuoteError}</p>
                {quoteMissing && !membershipQuoteLoading && typeof onRetryMembershipQuote === 'function' && (
                  <SatinButton variant="secondary" onClick={onRetryMembershipQuote} className="min-h-[44px] px-4 text-xs font-bold shrink-0">
                    Retry
                  </SatinButton>
                )}
              </div>
            )}
          </div>
        )}

        {activeTier && !membershipPricingUnavailable && (dueAmount > 0 || credit > 0 || promoOff > 0) && (
          <div data-testid="membership-price-breakdown" className="rounded-xl p-4 mb-4 bg-[#0C55C0]/10 border border-[#1054AE]/30 space-y-1.5">
            {(credit > 0 || promoOff > 0) && (
              <div className="flex items-center justify-between text-sm text-[#BDD0E2]">
                <span>{activeTier.label}</span>
                <span>{formatCurrency(Number(quote?.list_price ?? activeTier.price))}</span>
              </div>
            )}
            {credit > 0 && (
              <div className="flex items-center justify-between text-sm text-[#F2F7FF]">
                <span>Unused Time Credit</span>
                <span>-{formatCurrency(credit)}</span>
              </div>
            )}
            {promoOff > 0 && (
              <div className="flex items-center justify-between text-sm text-[#F2F7FF]">
                <span>{quote?.promo_label || `Promo ${quote?.promo_code}`}</span>
                <span>-{formatCurrency(promoOff)}</span>
              </div>
            )}
            <div className="flex items-center justify-between pt-1">
              <span className="text-sm font-semibold text-[#F2F7FF]">Total Due</span>
              <span className="text-2xl font-black text-[#F2F7FF]">{membershipQuoteLoading ? '...' : (quoteMissing ? 'Unavailable' : formatCurrency(dueAmount))}</span>
            </div>
            {quote?.expires_at && (
              <div className="flex items-center justify-between text-xs text-[#BDD0E2]">
                <span>{quote.kind === 'renewal' ? 'Early Renewal, New Expiry' : 'New Expiry'}</span>
                <span>{new Date(quote.expires_at).toLocaleDateString()}</span>
              </div>
            )}
          </div>
        )}

        <p className="text-xs font-semibold text-[#BDD0E2] uppercase tracking-wider mb-2">Payment Method</p>
        <div className="grid grid-cols-4 gap-1.5 mb-4">
          {CASH_TX_PAYMENT_METHOD_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              onClick={() => setMemberPayMethod(opt.value)}
              className={`py-2.5 px-2 rounded-lg text-xs font-bold flex items-center justify-center gap-1 ${
                memberPayMethod === opt.value ? 'bg-[#0C55C0] text-white' : 'bg-[#132A42] text-[#BDD0E2]'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        {membershipPricingUnavailable && (
          <div className="mb-3 px-4 py-3 rounded-xl bg-[#EF4444]/15 border border-[#EF4444]/30 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0" aria-hidden="true" />
              <span className="text-xs text-[#EF4444] font-semibold">Pricing Unavailable, Manager Sign-In Required</span>
            </div>
            <button
              type="button"
              onClick={onRetryPricing}
              disabled={pricingLoading}
              className="px-2.5 py-1 rounded-lg bg-[#0C55C0] text-white text-xs font-bold shrink-0"
            >
              Retry
            </button>
          </div>
        )}

        {pinSubmitNode || (
          <CashierPinSubmitButton
            action="membership"
            color="#0C55C0"
            label={
              membershipPricingUnavailable
                ? 'Pricing Unavailable'
                : quoteMissing
                  ? (membershipQuoteLoading ? 'Checking Price...' : 'Price Unavailable')
                  : `Collect ${formatCurrency(dueAmount)} - ${activeTier?.label || '...'}`
            }
            disabled={membershipPricingUnavailable || !selectedTier || !selectedPlayer?.id || membershipQuoteLoading || promoBlocked || quoteMissing}
            pinCached={pinCached}
            verifiedStaff={verifiedStaff}
            actionLoading={actionLoading}
            onLockPin={onLockPin}
            onRequestPin={onRequestPin}
          />
        )}

        {recentMembershipTxs.length > 0 && (
          <div className="mt-4">
            <button
              type="button"
              onClick={() => setShowRecentMembership(!showRecentMembership)}
              className="w-full flex items-center justify-between py-2 px-3 rounded-lg bg-[#132A42]/30 text-[#BDD0E2] text-xs font-semibold uppercase tracking-wider"
            >
              <span>Recent Membership Sales (Void If Mistake)</span>
              <ChevronDown className={`w-4 h-4 transition-transform ${showRecentMembership ? 'rotate-180' : ''}`} aria-hidden="true" />
            </button>
            {showRecentMembership && (
              <div className="space-y-1 mt-2">
                {recentMembershipTxs.slice(0, 5).map((tx) => (
                  <div key={tx.id} className="bg-[#0A1829] rounded-lg p-2.5 flex items-center justify-between">
                    <div>
                      <p className="text-xs font-semibold text-[#F2F7FF]">{tx.player_name}</p>
                      <p className="text-xs text-[#BDD0E2]">
                        {displayTxNotes(tx.notes)} • {formatCurrency(parseFloat(tx.amount) || 0)} • {new Date(tx.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => onVoidTransaction(tx.id, 'membership', {
                        member_id: tx.member_id, session_id: tx.session_id, prepaid_receipt_id: tx.prepaid_receipt_id,
                        player_name: tx.player_name,
                        amount: parseFloat(tx.amount) || 0,
                        payment_method: tx.payment_method,
                        notes: tx.notes,
                        created_at: tx.created_at,
                      })}
                      className="px-2 py-1 rounded-lg bg-[#EF4444]/15 text-[#EF4444] text-xs font-bold"
                    >
                      VOID
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        <div className="mt-6 pt-4 border-t border-[#445E77]">
          <button
            onClick={onPrintNewCard}
            type="button"
            className="sd-button cmd-print-card"
          >
            <Printer size={20} aria-hidden="true" /> Print New Card
          </button>
        </div>
      </div>
    </div>
  );
}

export default function CashierSecondaryModals(props) {
  if (props.section === 'log') {
    return (
      <CashierTransactionLogPanel
        transactions={props.transactions}
        totalCount={props.totalCount}
        onLoadMore={props.onLoadMore}
        loadingMore={props.loadingMore}
        formatCurrency={props.formatCurrency}
        onPreviewReceipt={props.onPreviewReceipt}
        onVoidTransaction={props.onVoidTransaction}
      />
    );
  }

  const allTxs = Array.isArray(props.transactions) ? props.transactions : [];
  const recentTimeTxs = props.recentTimeTxs || allTxs.filter(
    (tx) => (resolveTxType(tx) === 'time_purchase' || (tx.notes || '').includes('Time Purchase')) && !tx.voided_at && resolveTxType(tx) !== 'void'
  );
  const recentMembershipTxs = props.recentMembershipTxs || allTxs.filter(
    (tx) => (resolveTxType(tx) === 'membership' || (tx.notes || '').includes('Membership')) && !tx.voided_at && resolveTxType(tx) !== 'void'
  );

  return (
    <>
      {props.successOverlay && (
        <CashierSuccessOverlay successOverlay={props.successOverlay} />
      )}
      {props.showPlayerSearch && (
        <CashierPlayerSearchModal
          showClubFeatures={props.showClubFeatures !== false}
          searchQuery={props.searchQuery}
          setSearchQuery={props.setSearchQuery}
          searchResults={props.searchResults}
          searchLoading={props.searchLoading}
          searchLoadedOnce={props.searchLoadedOnce}
          searchError={props.searchError}
          onRetrySearch={props.onRetrySearch}
          onClose={props.onClosePlayerSearch}
          onStartScan={props.onStartScan}
          onScanResult={props.onScanResult}
          onSelectMember={props.onSelectMember}
        />
      )}
      {props.showBuyIn && (
        <CashierBuyInModal
          selectedPlayer={props.selectedPlayer}
          quickAmounts={props.quickAmounts}
          buyInAmount={props.buyInAmount}
          setBuyInAmount={props.setBuyInAmount}
          payMethod={props.payMethod}
          setPayMethod={props.setPayMethod}
          formatCurrency={props.formatCurrency}
          onClose={props.onCloseBuyIn}
          onFindPlayer={props.onFindPlayerForBuyIn}
          pinSubmitNode={props.buyInSubmitNode}
          pinCached={props.pinCached}
          verifiedStaff={props.verifiedStaff}
          actionLoading={props.actionLoading}
          onLockPin={props.onLockPin}
          onRequestPin={props.onRequestPin}
        />
      )}
      {props.showClubFeatures !== false && props.showAddTime && (
        <CashierAddTimeModal
          selectedPlayer={props.selectedPlayer}
          timeOptions={props.timeOptions}
          selectedTime={props.selectedTime}
          setSelectedTime={props.setSelectedTime}
          timePayMethod={props.timePayMethod}
          setTimePayMethod={props.setTimePayMethod}
          timePricingUnavailable={props.timePricingUnavailable}
          pricingLoading={props.pricingLoading}
          recentTimeTxs={recentTimeTxs}
          showRecentTime={props.showRecentTime}
          setShowRecentTime={props.setShowRecentTime}
          formatCurrency={props.formatCurrency}
          onClose={props.onCloseAddTime}
          onFindPlayer={props.onFindPlayerForAddTime}
          onRetryPricing={props.onRetryPricing}
          onVoidTransaction={props.onVoidTransaction}
          pinCached={props.pinCached}
          verifiedStaff={props.verifiedStaff}
          actionLoading={props.actionLoading}
          onLockPin={props.onLockPin}
          onRequestPin={props.onRequestPin}
          timeRateUnavailableLabel={props.timeRateUnavailableLabel}
          retryPricingLabel={props.retryPricingLabel}
        />
      )}
      {props.showClubFeatures !== false && props.showMembership && (
        <CashierMembershipModal
          selectedPlayer={props.selectedPlayer}
          membershipTiers={props.membershipTiers}
          selectedTier={props.selectedTier}
          setSelectedTier={props.setSelectedTier}
          memberPayMethod={props.memberPayMethod}
          setMemberPayMethod={props.setMemberPayMethod}
          membershipQuote={props.membershipQuote}
          membershipQuoteError={props.membershipQuoteError}
          membershipQuoteLoading={props.membershipQuoteLoading}
          onRetryMembershipQuote={props.onRetryMembershipQuote}
          membershipPromoInput={props.membershipPromoInput}
          setMembershipPromoInput={props.setMembershipPromoInput}
          membershipPromo={props.membershipPromo}
          onApplyMembershipPromo={props.onApplyMembershipPromo}
          onClearMembershipPromo={props.onClearMembershipPromo}
          membershipPricingUnavailable={props.membershipPricingUnavailable}
          pricingLoading={props.pricingLoading}
          recentMembershipTxs={recentMembershipTxs}
          showRecentMembership={props.showRecentMembership}
          setShowRecentMembership={props.setShowRecentMembership}
          formatCurrency={props.formatCurrency}
          onClose={props.onCloseMembership}
          onFindPlayer={props.onFindPlayerForMembership}
          onLoadHistory={props.onLoadHistory}
          onRetryPricing={props.onRetryPricing}
          onVoidTransaction={props.onVoidTransaction}
          onPrintNewCard={props.onPrintNewCardFromMembership}
          pinSubmitNode={props.membershipSubmitNode}
          pinCached={props.pinCached}
          verifiedStaff={props.verifiedStaff}
          actionLoading={props.actionLoading}
          onLockPin={props.onLockPin}
          onRequestPin={props.onRequestPin}
        />
      )}
      {props.pinStep && (
        <CashierPinKeypad
          pinDigits={props.pinDigits}
          pinError={props.pinError}
          pinVerifying={props.pinVerifying}
          onDigit={props.onPinDigit}
          onDelete={props.onPinDelete}
          onSubmit={props.onPinSubmit}
          onClose={props.onClosePin}
        />
      )}
    </>
  );
}
