import { useState, useMemo } from 'react';
import { Loader2, DollarSign, Receipt, Download, ShieldCheck } from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import { SatinInput } from '../shared/SatinForms';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, apiFailed, asArray, readJson } from '../../../lib/commander/apiShape';
import { downloadCsv } from '../../../lib/commander/reportExport';
import { cashTxPaymentMethodLabel } from '../../../lib/commander/paymentMethods';
import { resolveTxType, getTxDisplayMeta, displayTxNotes } from './cashierUtils';
import dlg from './CashierDialogs.module.css';

export function formatShiftCsvCell(value) {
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

export function CashierTransactionLogPanel({
  venueId = null,
  businessDate = '',
  transactions = [],
  totalCount = 0,
  formatCurrency,
  onPreviewReceipt,
  onVoidTransaction,
  onExportDisputePacket = null,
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
                  {typeof onExportDisputePacket === 'function' && (
                    <SatinButton
                      variant="secondary"
                      size="sm"
                      aria-label="Export Dispute Packet"
                      data-testid="cashier-row-export-dispute-btn"
                      onClick={() => onExportDisputePacket(tx)}
                      className="min-h-[44px] px-2.5 text-[10px] font-semibold flex items-center gap-1"
                    >
                      <ShieldCheck className="w-3.5 h-3.5 text-[#0C55C0]" aria-hidden="true" />
                      <span>Export Dispute Packet</span>
                    </SatinButton>
                  )}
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

export default CashierTransactionLogPanel;
