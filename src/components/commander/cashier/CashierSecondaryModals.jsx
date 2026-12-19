import { useState, useMemo } from 'react';
import { useConfirmationClub } from '../../../lib/commander/clubConfirmation';
import { SatinButton, SatinChip, SatinDialog, SatinPanel } from '../shared/Satin';
import { SatinInput } from '../shared/SatinForms';
import dlg from './CashierDialogs.module.css';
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
  RefreshCw, Receipt, X, Clock, Crown, ChevronRight, Download,
} from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiFailed, asArray, readJson } from '../../../lib/commander/apiShape';
import { downloadCsv } from '../../../lib/commander/reportExport';
import { CASH_TX_PAYMENT_METHOD_OPTIONS, cashTxPaymentMethodLabel } from '../../../lib/commander/paymentMethods';
import { resolveTxType, getTxDisplayMeta, displayTxNotes } from './cashierUtils';
import { PIN_PAD_KEYS } from '../../../lib/commander/usePinPadKeys';

const ASSET_PREFIX = process.env.NEXT_PUBLIC_COMMANDER_ASSET_PREFIX || '';
const STATION_ART_ROOT = `${ASSET_PREFIX}/images/commander/cashier-station`;

function formatShiftCsvCell(value) {
  if (value === null || value === undefined) return '';
  const raw = String(value);
  const safe = /^[\s]*[=+\-@]|^[\t\r]/.test(raw) ? `'${raw}` : raw;
  if (safe !== raw || /[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function isVoidLogTx(tx, txType) {
  const notes = String(tx?.notes || '');
  return Boolean(tx?.voided_at) || txType === 'void' || notes.includes('VOID') || notes.includes('REFUND');
}

function matchesLogFilters(tx, typeFilter, methodFilter, rawQuery) {
  const txType = resolveTxType(tx);
  const voided = isVoidLogTx(tx, txType);
  if (typeFilter !== 'all') {
    if (typeFilter === 'void') {
      if (!voided) return false;
    } else if (voided) {
      return false;
    } else if (typeFilter === 'buy_in') {
      if (txType !== 'buy_in' && txType !== 'add_on') return false;
    } else if (txType !== typeFilter) {
      return false;
    }
  }
  if (methodFilter !== 'all') {
    const pm = String(tx?.payment_method || 'cash').toLowerCase();
    if (methodFilter === 'card') {
      if (pm !== 'card' && pm !== 'credit' && pm !== 'debit') return false;
    } else if (methodFilter === 'comp') {
      if (pm !== 'comp' && pm !== 'comps') return false;
    } else if (pm !== methodFilter) {
      return false;
    }
  }
  const needle = String(rawQuery || '').trim().toLowerCase();
  if (needle) {
    const meta = getTxDisplayMeta(tx);
    const patronLabel = tx?.player_name || '';
    const tableLabel = tx?.table_number ? `Table ${tx.table_number} #${tx.table_number}` : '';
    const haystack = `${patronLabel} ${tableLabel} ${displayTxNotes(tx?.notes)} ${meta.label}`;
    if (!haystack.toLowerCase().includes(needle)) return false;
  }
  return true;
}

/** Shared satin chrome for the cashier dialogs. */
function DialogHead({ title, closeLabel, onClose, Icon, art }) {
  return (
    <div className={dlg.head}>
      <div className={dlg.headText}>
        {art ? (
          <img
            src={`${STATION_ART_ROOT}/${art}`}
            alt=""
            aria-hidden="true"
            width="46"
            height="46"
            decoding="async"
            className={dlg.headArt}
            style={{ mixBlendMode: 'screen' }}
          />
        ) : (
          Icon && <span className={dlg.headIcon} aria-hidden="true"><Icon size={21} /></span>
        )}
        <h3 className={dlg.title}>{title}</h3>
      </div>
      <SatinButton variant="secondary" size="lg" aria-label={closeLabel} onClick={onClose} className={dlg.close}>
        <X size={20} aria-hidden="true" />
      </SatinButton>
    </div>
  );
}

function PaymentMethodGrid({ value, onChange, withIcons = false }) {
  return (
    <div className={dlg.methods}>
      {CASH_TX_PAYMENT_METHOD_OPTIONS.map((opt) => (
        <SatinChip
          key={opt.value}
          selected={value === opt.value}
          onClick={() => onChange(opt.value)}
          className={dlg.method}
        >
          {withIcons && opt.value === 'cash' && <Banknote className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
          {withIcons && opt.value === 'card' && <CreditCard className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />}
          {opt.label}
        </SatinChip>
      ))}
    </div>
  );
}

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
    <div className={dlg.submitBlock}>
      <p className={`normal-case ${dlg.clubLine}`}>{club.name}</p>
      {pinCached && (
        <SatinPanel depth="row" className={dlg.verified}>
          <div>
            <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>
              Verified As {verifiedStaff?.display_name || 'Staff'}
            </span>
          </div>
          <SatinButton variant="ghost" size="sm" onClick={onLockPin} className={dlg.touch}>
            <Lock className="w-3.5 h-3.5" aria-hidden="true" /> Lock
          </SatinButton>
        </SatinPanel>
      )}
      <SatinButton
        variant={/^#ef4444$/i.test(String(color)) ? 'danger' : 'primary'}
        size="lg"
        onClick={() => onRequestPin(action)}
        disabled={actionLoading || disabled}
        className={dlg.submit}
      >
        {actionLoading ? (
          <Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" />
        ) : (
          !pinCached && <Lock className="w-4 h-4" aria-hidden="true" />
        )}
        {label}
      </SatinButton>
    </div>
  );
}

export function CashierSuccessOverlay({ successOverlay }) {
  if (!successOverlay) return null;
  return (
    <div className={`cmd-satin-scrim fixed inset-0 z-[99999] ${dlg.scrim} ${dlg.scrimKeypad}`} style={{ animation: 'fadeIn 0.2s ease-out' }}>
      <div className={`cmd-satin-sheet ${dlg.sheet} ${dlg.sheetNarrow}`} style={{ animation: 'scaleIn 0.3s ease-out' }}>
        <div className={dlg.success}>
          <div className={dlg.successIcon}>
            <CheckCircle2 className="w-12 h-12" aria-hidden="true" />
          </div>
          <h2 className={dlg.successTitle}>{successOverlay.title}</h2>
          <p className={dlg.successAmount}>{successOverlay.amount}</p>
          <p className={dlg.successDetail}>{successOverlay.detail}</p>
          {successOverlay.balance && (
            <SatinPanel as="p" depth="row" className={dlg.successBalance}>
              {successOverlay.balance}
            </SatinPanel>
          )}
        </div>
      </div>
    </div>
  );
}

export function CashierTransactionLogPanel({
  venueId = null,
  businessDate = '',
  transactions = [],
  totalCount = 0,
  formatCurrency,
  onPreviewReceipt,
  onVoidTransaction,
  onLoadMore,
  loadingMore = false,
}) {
  const [typeFilter, setTypeFilter] = useState('all');
  const [methodFilter, setMethodFilter] = useState('all');
  const [searchFilter, setSearchFilter] = useState('');
  const [exportingCsv, setExportingCsv] = useState(false);

  const hasMore = Number(totalCount) > transactions.length;
  const hasActiveFilter = typeFilter !== 'all' || methodFilter !== 'all' || searchFilter.trim() !== '';
  const filteredTransactions = useMemo(
    () => transactions.filter((tx) => matchesLogFilters(tx, typeFilter, methodFilter, searchFilter)),
    [transactions, typeFilter, methodFilter, searchFilter],
  );

  const exportCsv = async () => {
    if (exportingCsv) return;
    setExportingCsv(true);
    try {
      let sourceRows = transactions;
      if (venueId && String(venueId) !== 'practice' && businessDate) {
        try {
          const res = await commanderFetch(
            `/api/commander/cashier?venue_id=${encodeURIComponent(venueId)}&date=${encodeURIComponent(businessDate)}&report=daily`,
            {},
          );
          const json = await readJson(res);
          if (!apiFailed(res, json)) {
            sourceRows = Array.isArray(json?.data) ? json.data : asArray(apiData(json).transactions);
          }
        } catch {
          sourceRows = transactions;
        }
      }
      const matched = asArray(sourceRows).filter((tx) => matchesLogFilters(tx, typeFilter, methodFilter, searchFilter));
      const headers = [
        'Timestamp', 'Business Date', 'Transaction ID', 'Type', 'Direction', 'Status',
        'Player Or Target', 'Table', 'Payment Method', 'Amount', 'Processed By', 'Notes',
      ];
      const csvLines = [headers.map(formatShiftCsvCell).join(',')];
      for (const tx of matched) {
        const txType = resolveTxType(tx);
        const meta = getTxDisplayMeta(tx);
        const isVoidTx = isVoidLogTx(tx, txType);
        const isOutflow = isVoidTx || txType === 'cash_out' || txType === 'chip_fill' || txType === 'promo_payout';
        const rowCells = [
          tx?.created_at ? new Date(tx.created_at).toISOString() : '',
          businessDate || (tx?.created_at ? String(tx.created_at).slice(0, 10) : 'today'),
          tx?.id || '',
          meta.label,
          isOutflow ? 'Outflow' : 'Inflow',
          isVoidTx ? 'Voided' : 'Completed',
          tx?.player_name || 'Walk-Up',
          tx?.table_number ? `Table #${tx.table_number}` : '',
          cashTxPaymentMethodLabel(tx?.payment_method || 'cash'),
          Math.abs(parseFloat(tx?.amount) || 0).toFixed(2),
          tx?.staff_name || '',
          displayTxNotes(tx?.notes),
        ];
        csvLines.push(rowCells.map(formatShiftCsvCell).join(','));
      }
      downloadCsv({
        filename: `cashier-shift-ledger-${businessDate || 'today'}.csv`,
        csv: csvLines.join('\n'),
      });
    } finally {
      setExportingCsv(false);
    }
  };

  return (
    <div className="mx-2 mt-2" data-cashier-part="transaction-log">
      {transactions.length > 0 && (
        <div className="flex items-center justify-between mb-2">
          <p className="text-xs text-[#BDD0E2] font-semibold">
            {hasActiveFilter
              ? `Showing ${filteredTransactions.length} Matching Of ${hasMore ? Number(totalCount) : transactions.length} Transactions Today`
              : hasMore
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

      {(transactions.length > 0 || hasActiveFilter) && (
        <div className={dlg.logToolbar}>
          <select
            aria-label="Filter By Transaction Type"
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            className={`cmd-satin-input cmd-satin-select ${dlg.logSelect}`}
          >
            <option value="all">All Types</option>
            <option value="buy_in">Buy-In</option>
            <option value="cash_out">Cash-Out</option>
            <option value="time_purchase">Add Time</option>
            <option value="membership">Membership</option>
            <option value="chip_fill">Chip Fill</option>
            <option value="table_credit">Table Credit</option>
            <option value="promo_payout">Promo Payout</option>
            <option value="void">Voided</option>
          </select>
          <select
            aria-label="Filter By Payment Method"
            value={methodFilter}
            onChange={(e) => setMethodFilter(e.target.value)}
            className={`cmd-satin-input cmd-satin-select ${dlg.logSelect}`}
          >
            <option value="all">All Methods</option>
            <option value="cash">Cash</option>
            <option value="card">Card</option>
            <option value="comp">Comp</option>
            <option value="chips">Chips</option>
          </select>
          <div className={dlg.logToolbarSearch}>
            <SatinInput
              type="search"
              aria-label="Filter Transactions"
              placeholder="Filter By Player, Table, Or Note"
              value={searchFilter}
              onChange={(e) => setSearchFilter(e.target.value)}
              className={dlg.logSearch}
            />
            <SatinButton
              variant="secondary"
              size="sm"
              className="px-3 py-1.5 shrink-0"
              disabled={exportingCsv}
              onClick={exportCsv}
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              Export Shift CSV
            </SatinButton>
          </div>
        </div>
      )}

      {filteredTransactions.length > 0 ? (
        <div className="bg-[#0A1829] border border-[#445E77] rounded-xl overflow-hidden max-h-80 overflow-y-auto divide-y divide-[#445E77]">
          {filteredTransactions.map((tx) => {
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
          <p className="text-sm text-[#BDD0E2]">
            {transactions.length > 0 ? 'No Matching Transactions' : 'No Transactions Today'}
          </p>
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
            className="inline-flex items-center gap-1.5 text-xs px-3 py-1.5"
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
    <SatinDialog
      id="cashier-add-time"
      onDismiss={onClose}
      disableEscape
      label="Add Time"
      className={`fixed inset-0 ${dlg.scrim}`}
      sheetClassName={`${dlg.sheet} ${dlg.sheetWide}`}
    >
      <DialogHead title="Add Time" closeLabel="Close Add Time Modal" onClose={onClose} Icon={Clock} art="tool-add-time.webp" />
        <div className={`${dlg.body} ${dlg.split}`}>
          <div className={`${dlg.stack} ${dlg.splitLead}`}>
            {selectedPlayer ? (
              <SatinPanel depth="inset" className={dlg.player}>
                <span className={dlg.avatar} aria-hidden="true"><Users className="w-5 h-5" /></span>
                <div className={dlg.playerCopy}>
                  <span className={dlg.playerName}>{selectedPlayer.player_name}</span>
                </div>
                <span className={dlg.playerAside}>
                  Balance: {Math.floor((selectedPlayer.time_balance_minutes || 0) / 60)}h {(selectedPlayer.time_balance_minutes || 0) % 60}m
                </span>
              </SatinPanel>
            ) : (
              <div className={dlg.group}>
                <p className={dlg.alertText}>Select A Player First</p>
                <SatinButton variant="primary" size="lg" onClick={onFindPlayer} className={dlg.block}>
                  <Search className="w-4 h-4" aria-hidden="true" /> Scan Or Search For Player
                </SatinButton>
              </div>
            )}

            {timePricingUnavailable ? (
              <div className={`${dlg.notice} ${dlg.noticeDanger} ${dlg.noticeColumn}`}>
                <div className={dlg.noticeRow}>
                  <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0" aria-hidden="true" />
                  <span className={dlg.noticeDangerText}>{timeRateUnavailableLabel}</span>
                </div>
                <p className={dlg.noticeCopy}>
                  Unable To Load Hourly Time Rate Or Packages. Time Sales Are Blocked To Prevent Free Grants.
                </p>
                <div>
                  <SatinButton variant="primary" onClick={onRetryPricing} disabled={pricingLoading} className={dlg.touch}>
                    <RefreshCw className={`w-3.5 h-3.5 ${pricingLoading ? 'animate-spin' : ''}`} aria-hidden="true" />
                    {retryPricingLabel}
                  </SatinButton>
                </div>
              </div>
            ) : (
              <div className={dlg.group}>
                <p className={dlg.label}>Select Time Package</p>
                <div className={`${dlg.tiles} ${dlg.tilesTwo}`}>
                  {timeOptions.map((opt) => (
                    <SatinButton
                      key={opt.key}
                      variant="secondary"
                      size="lg"
                      pressed={selectedTime === opt.key}
                      onClick={() => setSelectedTime(opt.key)}
                      className={dlg.tileStack}
                    >
                      <span>{opt.label}</span>
                      <span>
                        {formatCurrency(opt.price)}
                      </span>
                    </SatinButton>
                  ))}
                </div>
              </div>
            )}
          </div>

          {selectedTime && !timePricingUnavailable && (
            <SatinPanel depth="inset" className={dlg.total}>
              <div className={dlg.totalDue}>
                <span>Total Due</span>
                <span className={dlg.totalAmount}>{formatCurrency(timePrice)}</span>
              </div>
            </SatinPanel>
          )}

          <div className={dlg.group}>
            <p className={dlg.label}>Payment Method</p>
            <PaymentMethodGrid value={timePayMethod} onChange={setTimePayMethod} />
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
            <p className={`${dlg.hint} ${dlg.hintCenter}`}>
              {!selectedPlayer?.id ? 'Select A Player Above To Continue' : 'Choose A Time Package Above'}
            </p>
          )}

          {recentTimeTxs.length > 0 && (
            <div className={`${dlg.group} ${dlg.splitFull}`}>
              <SatinButton
                variant="ghost"
                onClick={() => setShowRecentTime(!showRecentTime)}
                className={`${dlg.disclosure} ${showRecentTime ? dlg.disclosureOpen : ''}`}
              >
                <span>Recent Time Sales (Void If Mistake)</span>
                <ChevronDown className="w-4 h-4" aria-hidden="true" />
              </SatinButton>
              {showRecentTime && (
                <div className={dlg.list}>
                  {recentTimeTxs.slice(0, 5).map((tx) => {
                    const minsMatch = (tx.notes || '').match(/Time Purchase:\s*(\d+)\s*minutes/);
                    const mins = minsMatch ? parseInt(minsMatch[1], 10) : 0;
                    return (
                      <SatinPanel key={tx.id} depth="row" className={dlg.row}>
                        <div className={dlg.rowCopy}>
                          <p className={dlg.rowTitle}>{tx.player_name}</p>
                          <p className={dlg.rowMeta}>
                            {displayTxNotes(tx.notes)} • {formatCurrency(parseFloat(tx.amount) || 0)} • {new Date(tx.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                          </p>
                        </div>
                        <SatinButton
                          variant="danger"
                          onClick={() => onVoidTransaction(tx.id, 'time', {
                            member_id: tx.member_id, session_id: tx.session_id, prepaid_receipt_id: tx.prepaid_receipt_id,
                            player_name: tx.player_name,
                            amount: parseFloat(tx.amount) || 0,
                            payment_method: tx.payment_method,
                            notes: tx.notes,
                            minutes: mins,
                            created_at: tx.created_at,
                          })}
                          className={dlg.touch}
                        >
                          VOID
                        </SatinButton>
                      </SatinPanel>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
    </SatinDialog>
  );
}

export function CashierPinKeypad({ pinDigits, pinError, pinVerifying, onDigit, onDelete, onSubmit, onClose }) {
  const club = useConfirmationClub();
  const canSubmit = !pinVerifying && pinDigits.length === 4;
  return (
    <SatinDialog
      id="cashier-pin-keypad"
      onDismiss={onClose}
      disableEscape
      focusSheet
      label="Enter Employee PIN"
      className={`fixed inset-0 ${dlg.scrim} ${dlg.scrimKeypad}`}
      sheetClassName={`${dlg.sheet} ${dlg.sheetNarrow} ${dlg.sheetKeypad}`}
    >
      <div className={dlg.body}>
          <div className={dlg.pinHead}>
            <span className={dlg.pinTitle}>
              <Lock className="w-5 h-5" aria-hidden="true" />
              <span>Enter Employee PIN</span>
            </span><span className={`normal-case ${dlg.pinClub}`}>{club.name}</span>
          </div>
          <div className={dlg.pinDots}>
            {[0, 1, 2, 3].map((i) => (
              <div
                key={i}
                className={`${dlg.pinDot} ${i < pinDigits.length ? dlg.pinDotOn : ''}`}
              />
            ))}
          </div>
          {pinError && <p role="alert" className={`${dlg.alertText} ${dlg.hintCenter}`}>{pinError}</p>}
          {pinVerifying ? (
            <div className={dlg.status}>
              <Loader2 className="w-6 h-6 animate-spin" aria-hidden="true" />
            </div>
          ) : (
            <>
              <div className={dlg.pinPad}>
                {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((d) => (
                  <SatinButton
                    key={d}
                    {...PIN_PAD_KEYS}
                    variant="secondary"
                    size="lg"
                    disabled={pinVerifying || pinDigits.length >= 4}
                    onClick={() => onDigit(String(d))}
                    className={dlg.pinKey}
                  >
                    {d}
                  </SatinButton>
                ))}
                <SatinButton
                  variant="ghost"
                  size="lg"
                  onClick={onClose}
                  className={`${dlg.pinKey} ${dlg.pinKeyText}`}
                >
                  Cancel
                </SatinButton>
                <SatinButton
                  {...PIN_PAD_KEYS}
                  variant="secondary"
                  size="lg"
                  disabled={pinVerifying || pinDigits.length >= 4}
                  onClick={() => onDigit('0')}
                  className={dlg.pinKey}
                >
                  0
                </SatinButton>
                <SatinButton
                  variant="ghost"
                  size="lg"
                  {...PIN_PAD_KEYS}
                  aria-label="Delete Digit"
                  onClick={onDelete}
                  className={dlg.pinKey}
                >
                  <Delete className="w-6 h-6" aria-hidden="true" />
                </SatinButton>
              </div>
              <SatinButton
                variant="primary"
                size="lg"
                onClick={() => onSubmit?.()}
                disabled={!canSubmit}
                className={dlg.submit}
              >
                Confirm PIN
              </SatinButton>
            </>
          )}
        </div>
    </SatinDialog>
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
    <SatinDialog
      id="cashier-player-search"
      onDismiss={onClose}
      disableEscape
      label="Find Player"
      className={`fixed inset-0 ${dlg.scrim} ${dlg.scrimCover}`}
      sheetClassName={`${dlg.sheet} ${dlg.sheetMedium}`}
    >
      <DialogHead title="Find Player" closeLabel="Close Find Player" onClose={onClose} Icon={Search} art="scan-player-card.webp" />
        <div className={dlg.body}>
          <SatinButton variant="primary" size="lg" onClick={onStartScan} className={dlg.submit}>
            <QrCode className="w-5 h-5" aria-hidden="true" /> Scan Player Card (QR Code)
          </SatinButton>

          <div className={dlg.orRule}>
            <div />
            <span>OR SEARCH MANUALLY</span>
            <div />
          </div>

          <div className={dlg.fieldIcon}>
            <Search className="w-5 h-5" aria-hidden="true" />
            <SatinInput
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
              className={`${dlg.field} ${dlg.fieldLarge}`}
            />
            {searchLoading && (
              <Loader2 className={`w-4 h-4 animate-spin ${dlg.fieldBusy}`} aria-hidden="true" />
            )}
          </div>

          {searchResults.length > 0 && (
            <div className={dlg.list}>
              {searchResults.map((m) => {
                const name = m.name || `${m.first_name || ''} ${m.last_name || ''}`.trim();
                return (
                  <SatinButton
                    key={m.id}
                    variant="card"
                    onClick={() => onSelectMember(m)}
                    className={dlg.result}
                  >
                    <span className={dlg.avatar}>
                      <span>
                        {(name[0] || '?').toUpperCase()}
                      </span>
                    </span>
                    <span className={dlg.rowCopy}>
                      <span className={dlg.playerName}>{name || 'Unknown'}</span>
                      <span className={dlg.playerMeta}>
                        {m._is_staff && (
                          <span className={dlg.strong}>
                            {(m._staff_role || 'Staff').toUpperCase()} •{' '}
                          </span>
                        )}
                        {m.member_number && `Card #${m.member_number} • `}{m.phone || 'No Phone'}
                        {showClubFeatures && m.membership_tier && ` • ${m.membership_tier.charAt(0).toUpperCase() + m.membership_tier.slice(1)} Member`}
                      </span>
                    </span>
                    <ChevronRight className={`w-5 h-5 ${dlg.resultChevron}`} aria-hidden="true" />
                  </SatinButton>
                );
              })}
            </div>
          )}

          {searchError && !searchLoading && (
            <SatinPanel depth="inset" role="alert" data-testid="cashier-player-search-error" className={dlg.empty}>
              <p className={dlg.alertText}>Could Not Search Players</p>
              <SatinButton variant="secondary" onClick={onRetrySearch} className="min-h-[44px] px-4 text-xs font-bold">
                Retry
              </SatinButton>
            </SatinPanel>
          )}

          {!searchError && searchQuery.length >= 2 && searchResults.length === 0 && !searchLoading && (
            <SatinPanel depth="inset" className={dlg.empty}>
              <p>No Players Found For &quot;{searchQuery}&quot;</p>
            </SatinPanel>
          )}

          {!searchError && searchResults.length === 0 && !searchQuery && !searchLoading && searchLoadedOnce && (
            <SatinPanel depth="inset" className={dlg.empty}>
              <p>No Recent Members Found</p>
            </SatinPanel>
          )}

          {searchResults.length === 0 && !searchQuery && (searchLoading || !searchLoadedOnce) && (
            <div className={`${dlg.status} ${dlg.statusColumn}`}>
              <Loader2 className="w-6 h-6 animate-spin" aria-hidden="true" />
              <p>Loading Members...</p>
            </div>
          )}
        </div>
    </SatinDialog>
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
    <SatinDialog
      id="cashier-buy-in"
      onDismiss={onClose}
      disableEscape
      label="Cash Game Buy-In"
      className={`fixed inset-0 ${dlg.scrim}`}
      sheetClassName={`${dlg.sheet} ${dlg.sheetWide}`}
    >
      <DialogHead title="Cash Game Buy-In" closeLabel="Close Buy-In Modal" onClose={onClose} Icon={Receipt} art="tool-cash-buyin.webp" />
        <div className={`${dlg.body} ${dlg.split}`}>
          <div className={`${dlg.stack} ${dlg.splitLead}`}>
            <SatinPanel depth="inset" className={dlg.player}>
              <span className={dlg.avatar} aria-hidden="true"><Users className="w-5 h-5" /></span>
              <div className={dlg.playerCopy}>
                <span className={dlg.playerName}>{selectedPlayer?.player_name || 'Walk-Up Player'}</span>
              </div>
              <SatinButton variant="secondary" onClick={onFindPlayer} className={dlg.touch}>
                {selectedPlayer ? 'Change Player' : 'Find Player'}
              </SatinButton>
            </SatinPanel>
            <div className={dlg.group}>
              <p className={dlg.label}>Select Amount</p>
              <div className={dlg.tiles}>
                {quickAmounts.map((qa) => (
                  <SatinButton
                    key={qa}
                    variant="secondary"
                    size="lg"
                    pressed={buyInAmount === String(qa)}
                    onClick={() => setBuyInAmount(String(qa))}
                    className={dlg.tile}
                  >
                    ${qa}
                  </SatinButton>
                ))}
              </div>
              <div className={dlg.fieldIcon}>
                <DollarSign className="w-5 h-5" aria-hidden="true" />
                <SatinInput
                  type="number"
                  min="0"
                  step="0.01"
                  value={buyInAmount}
                  onChange={(e) => setBuyInAmount(e.target.value)}
                  placeholder="Custom Amount"
                  aria-label="Custom Amount"
                  className={`${dlg.field} ${dlg.fieldLarge}`}
                />
              </div>
            </div>
          </div>
          <div className={dlg.group}>
            <p className={dlg.label}>Payment Method</p>
            <PaymentMethodGrid value={payMethod} onChange={setPayMethod} withIcons />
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
    </SatinDialog>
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
    <SatinDialog
      id="cashier-membership"
      onDismiss={onClose}
      disableEscape
      label="Update Membership"
      className={`fixed inset-0 ${dlg.scrim}`}
      sheetClassName={`${dlg.sheet} ${dlg.sheetWide}`}
    >
      <DialogHead title="Update Membership" closeLabel="Close Membership Modal" onClose={onClose} Icon={Crown} art="tool-update-membership.webp" />
        <div className={`${dlg.body} ${dlg.split}`}>
          <div className={`${dlg.stack} ${dlg.splitLead}`}>
            {selectedPlayer ? (
              <SatinPanel depth="inset" className={`${dlg.player} ${dlg.playerWrap}`}>
                <span className={dlg.avatar} aria-hidden="true"><Users className="w-5 h-5" /></span>
                <div className={dlg.playerCopy}>
                  <span className={dlg.playerName}>{selectedPlayer.player_name}</span>
                  <span className={dlg.playerMeta}>
                    Current: {selectedPlayer.membership_tier ? selectedPlayer.membership_tier.charAt(0).toUpperCase() + selectedPlayer.membership_tier.slice(1) : 'None'}
                  </span>
                </div>
                <SatinButton variant="secondary" onClick={onLoadHistory} className={dlg.touch}>
                  History
                </SatinButton>
              </SatinPanel>
            ) : (
              <div className={dlg.group}>
                <p className={dlg.alertText}>Select A Player First</p>
                <SatinButton variant="primary" size="lg" onClick={onFindPlayer} className={dlg.block}>
                  <Search className="w-4 h-4" aria-hidden="true" /> Scan Or Search For Player
                </SatinButton>
              </div>
            )}

            <div className={dlg.group}>
              <p className={dlg.label}>Select Membership Tier</p>
              <div className={dlg.plans}>
                {membershipTiers.map((t) => {
                  const expires = new Date();
                  expires.setDate(expires.getDate() + t.duration);
                  return (
                    <SatinButton
                      key={t.planId}
                      variant="card"
                      pressed={selectedTier === t.planId}
                      onClick={() => setSelectedTier(t.planId)}
                      className={dlg.plan}
                    >
                      <span className={dlg.planDot} style={{ backgroundColor: t.color }} />
                      <span className={dlg.planCopy}>
                        <span className={dlg.planTop}>
                          <span className={dlg.planName}>{t.label}</span>
                          <span className={dlg.planPrice}>
                            {membershipPricingUnavailable ? 'Unavailable' : (t.price > 0 ? formatCurrency(t.price) : 'Free')}
                          </span>
                        </span>
                        <span className={dlg.planMeta}>Expires {expires.toLocaleDateString()}</span>
                      </span>
                      {selectedTier === t.planId && <CheckCircle2 className={`w-5 h-5 ${dlg.planCheck}`} aria-hidden="true" />}
                    </SatinButton>
                  );
                })}
              </div>
            </div>
          </div>

          {activeTier && !membershipPricingUnavailable && selectedPlayer?.id && (
            <div className={dlg.group}>
              <p className={dlg.label}>Promo Code</p>
              <div className={dlg.fieldRow}>
                <SatinInput
                  type="text"
                  value={membershipPromoInput}
                  onChange={(e) => setMembershipPromoInput(e.target.value.toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 24))}
                  onKeyDown={(e) => { if (e.key === 'Enter' && membershipPromoInput) onApplyMembershipPromo(); }}
                  placeholder="Enter Code"
                  aria-label="Membership Promo Code"
                  autoCapitalize="characters"
                  className={`${dlg.field} ${dlg.promo}`}
                />
                {membershipPromo ? (
                  <SatinButton variant="secondary" onClick={onClearMembershipPromo} className={dlg.touch}>
                    Remove
                  </SatinButton>
                ) : (
                  <SatinButton variant="primary" onClick={onApplyMembershipPromo} disabled={!membershipPromoInput}
                    className={dlg.touch}>
                    Apply
                  </SatinButton>
                )}
              </div>
              {membershipQuoteError && (
                <div role="alert" data-testid="membership-quote-error" className="mt-1.5 flex items-center justify-between gap-2">
                  <p className={dlg.alertText}>{membershipQuoteError}</p>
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
            <SatinPanel depth="inset" data-testid="membership-price-breakdown" className={dlg.total}>
              {(credit > 0 || promoOff > 0) && (
                <div className={dlg.totalLine}>
                  <span>{activeTier.label}</span>
                  <span>{formatCurrency(Number(quote?.list_price ?? activeTier.price))}</span>
                </div>
              )}
              {credit > 0 && (
                <div className={`${dlg.totalLine} ${dlg.totalLineStrong}`}>
                  <span>Unused Time Credit</span>
                  <span>-{formatCurrency(credit)}</span>
                </div>
              )}
              {promoOff > 0 && (
                <div className={`${dlg.totalLine} ${dlg.totalLineStrong}`}>
                  <span>{quote?.promo_label || `Promo ${quote?.promo_code}`}</span>
                  <span>-{formatCurrency(promoOff)}</span>
                </div>
              )}
              <div className={dlg.totalDue}>
                <span>Total Due</span>
                <span className={dlg.totalAmount}>{membershipQuoteLoading ? '...' : (quoteMissing ? 'Unavailable' : formatCurrency(dueAmount))}</span>
              </div>
              {quote?.expires_at && (
                <div className={dlg.totalFoot}>
                  <span>{quote.kind === 'renewal' ? 'Early Renewal, New Expiry' : 'New Expiry'}</span>
                  <span>{new Date(quote.expires_at).toLocaleDateString()}</span>
                </div>
              )}
            </SatinPanel>
          )}

          <div className={dlg.group}>
            <p className={dlg.label}>Payment Method</p>
            <PaymentMethodGrid value={memberPayMethod} onChange={setMemberPayMethod} />
          </div>

          {membershipPricingUnavailable && (
            <div className={`${dlg.notice} ${dlg.noticeDanger} ${dlg.noticeRow} ${dlg.noticeBetween}`}>
              <div className={dlg.noticeRow}>
                <AlertTriangle className="w-4 h-4 text-[#EF4444] shrink-0" aria-hidden="true" />
                <span className={dlg.noticeDangerText}>Pricing Unavailable, Manager Sign-In Required</span>
              </div>
              <SatinButton
                variant="primary"
                onClick={onRetryPricing}
                disabled={pricingLoading}
                className={dlg.touch}
              >
                Retry
              </SatinButton>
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
            <div className={`${dlg.group} ${dlg.splitFull}`}>
              <SatinButton
                variant="ghost"
                onClick={() => setShowRecentMembership(!showRecentMembership)}
                className={`${dlg.disclosure} ${showRecentMembership ? dlg.disclosureOpen : ''}`}
              >
                <span>Recent Membership Sales (Void If Mistake)</span>
                <ChevronDown className="w-4 h-4" aria-hidden="true" />
              </SatinButton>
              {showRecentMembership && (
                <div className={dlg.list}>
                  {recentMembershipTxs.slice(0, 5).map((tx) => (
                    <SatinPanel key={tx.id} depth="row" className={dlg.row}>
                      <div className={dlg.rowCopy}>
                        <p className={dlg.rowTitle}>{tx.player_name}</p>
                        <p className={dlg.rowMeta}>
                          {displayTxNotes(tx.notes)} • {formatCurrency(parseFloat(tx.amount) || 0)} • {new Date(tx.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                        </p>
                      </div>
                      <SatinButton
                        variant="danger"
                        onClick={() => onVoidTransaction(tx.id, 'membership', {
                          member_id: tx.member_id, session_id: tx.session_id, prepaid_receipt_id: tx.prepaid_receipt_id,
                          player_name: tx.player_name,
                          amount: parseFloat(tx.amount) || 0,
                          payment_method: tx.payment_method,
                          notes: tx.notes,
                          created_at: tx.created_at,
                        })}
                        className={dlg.touch}
                      >
                        VOID
                      </SatinButton>
                    </SatinPanel>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className={`${dlg.footRow} ${dlg.splitFull}`}>
            <SatinButton
              onClick={onPrintNewCard}
              variant="secondary"
              size="lg"
              className={`cmd-print-card ${dlg.footKey}`}
            >
              <Printer size={20} aria-hidden="true" /> Print New Card
            </SatinButton>
          </div>
        </div>
    </SatinDialog>
  );
}

export default function CashierSecondaryModals(props) {
  if (props.section === 'log') {
    return (
      <CashierTransactionLogPanel
        venueId={props.venueId} businessDate={props.businessDate}
        transactions={props.transactions} totalCount={props.totalCount}
        onLoadMore={props.onLoadMore} loadingMore={props.loadingMore}
        formatCurrency={props.formatCurrency}
        onPreviewReceipt={props.onPreviewReceipt} onVoidTransaction={props.onVoidTransaction}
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
      {props.showPlayerSearch && (
        <CashierPlayerSearchModal
          showClubFeatures={props.showClubFeatures !== false}
          searchQuery={props.searchQuery} setSearchQuery={props.setSearchQuery}
          searchResults={props.searchResults} searchLoading={props.searchLoading}
          searchLoadedOnce={props.searchLoadedOnce} searchError={props.searchError}
          onRetrySearch={props.onRetrySearch} onClose={props.onClosePlayerSearch}
          onStartScan={props.onStartScan} onScanResult={props.onScanResult}
          onSelectMember={props.onSelectMember}
        />
      )}
      {props.showBuyIn && (
        <CashierBuyInModal
          selectedPlayer={props.selectedPlayer} quickAmounts={props.quickAmounts}
          buyInAmount={props.buyInAmount} setBuyInAmount={props.setBuyInAmount}
          payMethod={props.payMethod} setPayMethod={props.setPayMethod}
          formatCurrency={props.formatCurrency} onClose={props.onCloseBuyIn}
          onFindPlayer={props.onFindPlayerForBuyIn} pinSubmitNode={props.buyInSubmitNode}
          pinCached={props.pinCached} verifiedStaff={props.verifiedStaff}
          actionLoading={props.actionLoading} onLockPin={props.onLockPin} onRequestPin={props.onRequestPin}
        />
      )}
      {props.showClubFeatures !== false && props.showAddTime && (
        <CashierAddTimeModal
          selectedPlayer={props.selectedPlayer} timeOptions={props.timeOptions}
          selectedTime={props.selectedTime} setSelectedTime={props.setSelectedTime}
          timePayMethod={props.timePayMethod} setTimePayMethod={props.setTimePayMethod}
          timePricingUnavailable={props.timePricingUnavailable} pricingLoading={props.pricingLoading}
          recentTimeTxs={recentTimeTxs} showRecentTime={props.showRecentTime}
          setShowRecentTime={props.setShowRecentTime} formatCurrency={props.formatCurrency}
          onClose={props.onCloseAddTime} onFindPlayer={props.onFindPlayerForAddTime}
          onRetryPricing={props.onRetryPricing} onVoidTransaction={props.onVoidTransaction}
          pinCached={props.pinCached} verifiedStaff={props.verifiedStaff}
          actionLoading={props.actionLoading} onLockPin={props.onLockPin} onRequestPin={props.onRequestPin}
          timeRateUnavailableLabel={props.timeRateUnavailableLabel} retryPricingLabel={props.retryPricingLabel}
        />
      )}
      {props.showClubFeatures !== false && props.showMembership && (
        <CashierMembershipModal
          selectedPlayer={props.selectedPlayer} membershipTiers={props.membershipTiers}
          selectedTier={props.selectedTier} setSelectedTier={props.setSelectedTier}
          memberPayMethod={props.memberPayMethod} setMemberPayMethod={props.setMemberPayMethod}
          membershipQuote={props.membershipQuote} membershipQuoteError={props.membershipQuoteError}
          membershipQuoteLoading={props.membershipQuoteLoading} onRetryMembershipQuote={props.onRetryMembershipQuote}
          membershipPromoInput={props.membershipPromoInput} setMembershipPromoInput={props.setMembershipPromoInput}
          membershipPromo={props.membershipPromo} onApplyMembershipPromo={props.onApplyMembershipPromo}
          onClearMembershipPromo={props.onClearMembershipPromo}
          membershipPricingUnavailable={props.membershipPricingUnavailable} pricingLoading={props.pricingLoading}
          recentMembershipTxs={recentMembershipTxs} showRecentMembership={props.showRecentMembership}
          setShowRecentMembership={props.setShowRecentMembership} formatCurrency={props.formatCurrency}
          onClose={props.onCloseMembership} onFindPlayer={props.onFindPlayerForMembership}
          onLoadHistory={props.onLoadHistory} onRetryPricing={props.onRetryPricing}
          onVoidTransaction={props.onVoidTransaction} onPrintNewCard={props.onPrintNewCardFromMembership}
          pinSubmitNode={props.membershipSubmitNode} pinCached={props.pinCached}
          verifiedStaff={props.verifiedStaff} actionLoading={props.actionLoading}
          onLockPin={props.onLockPin} onRequestPin={props.onRequestPin}
        />
      )}
      {props.pinStep && (
        <CashierPinKeypad
          pinDigits={props.pinDigits} pinError={props.pinError} pinVerifying={props.pinVerifying}
          onDigit={props.onPinDigit} onDelete={props.onPinDelete}
          onSubmit={props.onPinSubmit} onClose={props.onClosePin}
        />
      )}
      {props.successOverlay && (
        <CashierSuccessOverlay successOverlay={props.successOverlay} />
      )}
    </>
  );
}
