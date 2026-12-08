/**
 * Live Daily Cage Drawer Reconciliation Bar
 * Lazy-loaded via next/dynamic on /commander/cashier so initial JS budget stays flat.
 * Displays: Buy-Ins, Cash-Outs, Net Chip Drop, Time Collected, Memberships, Voids,
 * and Expected Cash Drawer (with Opening Bank input, tender split, Chip Fills / Table Credits,
 * and one-tap link to /commander/close-day).
 */
import { useState, useEffect } from 'react';
import { ChevronDown, RefreshCw, ArrowRight, DollarSign, Layers } from 'lucide-react';
import { computeDrawerReconciliation, formatCurrency } from './cashierUtils';

export default function CageReconciliationBar({
  transactions,
  summary,
  venueId,
  businessDate,
  onRefresh,
  onNavigateCloseDay,
  refreshing = false,
}) {
  const [expanded, setExpanded] = useState(false);
  const [openingBankInput, setOpeningBankInput] = useState('0');

  const storageKey = venueId && businessDate ? `cmd_cage_bank_${venueId}_${businessDate}` : null;

  const recordedBank = summary && summary.opening_bank !== undefined && summary.opening_bank !== null
    ? Number(summary.opening_bank)
    : null;

  useEffect(() => {
    if (!storageKey || typeof window === 'undefined') return;
    try {
      const saved = window.sessionStorage.getItem(storageKey);
      if (saved !== null) setOpeningBankInput(saved);
      // Start from the bank recorded at Open Day when nobody typed one here.
      else if (Number.isFinite(recordedBank)) setOpeningBankInput(String(recordedBank));
    } catch { /* ignore storage errors */ }
  }, [storageKey, recordedBank]);

  const handleBankChange = (val) => {
    setOpeningBankInput(val);
    if (!storageKey || typeof window === 'undefined') return;
    try {
      window.sessionStorage.setItem(storageKey, val);
    } catch { /* ignore storage errors */ }
  };

  const openingBank = Math.max(0, parseFloat(openingBankInput) || 0);
  const rec = computeDrawerReconciliation(transactions, summary, openingBank);

  return (
    <section
      className="mx-2 mb-2 bg-[#0A1829] border border-[#445E77] rounded-xl overflow-hidden"
      aria-label="Daily Cage Drawer Reconciliation"
    >
      {/* Compact KPI Header Row */}
      <div className="px-3 py-2.5 flex flex-wrap items-center justify-between gap-2 border-b border-[#445E77]/60">
        <button
          type="button"
          onClick={() => setExpanded(prev => !prev)}
          className="flex items-center gap-2 text-left min-w-0"
          aria-expanded={expanded}
        >
          <DollarSign className="w-4 h-4 text-[#00D4FF] shrink-0" aria-hidden="true" />
          <span className="text-xs font-bold text-[#F2F7FF] uppercase tracking-wider">
            Daily Cage Drawer
          </span>
          <ChevronDown
            className={`w-4 h-4 text-[#BDD0E2] transition-transform ${expanded ? 'rotate-180' : ''}`}
            aria-hidden="true"
          />
        </button>

        <div className="flex items-center gap-2">
          <div className="px-2.5 py-1 rounded-lg bg-[#0C55C0]/20 border border-[#1981EC]/40 flex items-center gap-1.5">
            <span className="text-[10px] font-semibold text-[#BDD0E2] uppercase">Expected Cash</span>
            <span className="text-sm font-black text-[#86DAFF]">{formatCurrency(rec.expectedCashDrawer)}</span>
          </div>
          {onRefresh && (
            <button
              type="button"
              onClick={onRefresh}
              disabled={refreshing}
              aria-label="Refresh Cage Totals"
              className="p-1.5 rounded-lg bg-[#132A42] border border-[#445E77] text-[#BDD0E2] active:bg-[#1B3753] disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {/* Primary Summary Metrics Strip */}
      <div className="grid grid-cols-3 sm:grid-cols-6 gap-px bg-[#445E77]/40">
        <div className="bg-[#0A1829] px-2.5 py-2">
          <p className="text-[10px] font-semibold text-[#BDD0E2] uppercase truncate">Buy-Ins</p>
          <p className="text-sm font-bold text-[#31A24C]">{formatCurrency(rec.buyIns)}</p>
        </div>
        <div className="bg-[#0A1829] px-2.5 py-2">
          <p className="text-[10px] font-semibold text-[#BDD0E2] uppercase truncate">Cash-Outs</p>
          <p className="text-sm font-bold text-[#EF4444]">{formatCurrency(rec.cashOuts)}</p>
        </div>
        <div className="bg-[#0A1829] px-2.5 py-2">
          <p className="text-[10px] font-semibold text-[#BDD0E2] uppercase truncate">Net Chip Drop</p>
          <p className={`text-sm font-bold ${rec.netChipDrop >= 0 ? 'text-[#22D3EE]' : 'text-[#EF4444]'}`}>
            {formatCurrency(rec.netChipDrop)}
          </p>
        </div>
        <div className="bg-[#0A1829] px-2.5 py-2">
          <p className="text-[10px] font-semibold text-[#BDD0E2] uppercase truncate">Time</p>
          <p className="text-sm font-bold text-[#86DAFF]">{formatCurrency(rec.timeCollected)}</p>
        </div>
        <div className="bg-[#0A1829] px-2.5 py-2">
          <p className="text-[10px] font-semibold text-[#BDD0E2] uppercase truncate">Memberships</p>
          <p className="text-sm font-bold text-[#86DAFF]">{formatCurrency(rec.memberships)}</p>
        </div>
        <div className="bg-[#0A1829] px-2.5 py-2">
          <p className="text-[10px] font-semibold text-[#BDD0E2] uppercase truncate">Voids</p>
          <p className="text-sm font-bold text-[#EF4444]">
            {rec.voidCount > 0 ? `${rec.voidCount} (${formatCurrency(rec.voidTotal)})` : '0'}
          </p>
        </div>
      </div>

      {/* Expandable Full Drawer Breakdown */}
      {expanded && (
        <div className="p-3 bg-[#040D18] border-t border-[#445E77]/60 space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            {/* Opening Bank Control */}
            <div className="bg-[#0A1829] border border-[#445E77] rounded-lg p-2.5">
              <label htmlFor="cage-opening-bank" className="block text-[10px] font-semibold text-[#BDD0E2] uppercase mb-1">
                Opening Bank
              </label>
              <div className="relative">
                <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-xs text-[#BDD0E2]">$</span>
                <input
                  id="cage-opening-bank"
                  type="number"
                  min="0"
                  step="1"
                  value={openingBankInput}
                  onChange={e => handleBankChange(e.target.value)}
                  placeholder="0"
                  className="w-full bg-[#132A42] border border-[#5A7590] rounded-lg pl-6 pr-2 py-1.5 text-sm font-bold text-[#F2F7FF] outline-none focus:border-[#1981EC]"
                />
              </div>
            </div>

            {/* Cash vs Card vs Comp Split */}
            <div className="bg-[#0A1829] border border-[#445E77] rounded-lg p-2.5">
              <p className="text-[10px] font-semibold text-[#BDD0E2] uppercase mb-1.5">Tender Breakdown</p>
              <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
                <div className="flex justify-between">
                  <span className="text-[#BDD0E2]">Cash In</span>
                  <span className="font-bold text-[#31A24C]">{formatCurrency(rec.cashIn)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#BDD0E2]">Cash Out</span>
                  <span className="font-bold text-[#EF4444]">{formatCurrency(rec.cashOutCash)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#BDD0E2]">Card / Credit</span>
                  <span className="font-bold text-[#86DAFF]">{formatCurrency(rec.cardIn)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#BDD0E2]">Comp / Other</span>
                  <span className="font-bold text-[#22D3EE]">{formatCurrency(rec.compIn + rec.otherIn)}</span>
                </div>
                <div className="flex justify-between col-span-2">
                  <span className="text-[#BDD0E2]">Promotion Payouts</span>
                  <span className="font-bold text-[#EF4444]">{formatCurrency(rec.promoPayouts)}</span>
                </div>
              </div>
            </div>

            {/* Table Chip Movement */}
            <div className="bg-[#0A1829] border border-[#445E77] rounded-lg p-2.5">
              <p className="text-[10px] font-semibold text-[#BDD0E2] uppercase mb-1.5 flex items-center gap-1">
                <Layers className="w-3 h-3 text-[#22D3EE]" aria-hidden="true" /> Table Chip Movement
              </p>
              <div className="space-y-1 text-xs">
                <div className="flex justify-between">
                  <span className="text-[#BDD0E2]">Chip Fills (Out)</span>
                  <span className="font-bold text-[#22D3EE]">{formatCurrency(rec.chipFills)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#BDD0E2]">Table Credits (In)</span>
                  <span className="font-bold text-[#31A24C]">{formatCurrency(rec.tableCredits)}</span>
                </div>
                <div className="flex justify-between border-t border-[#445E77]/40 pt-1">
                  <span className="text-[#BDD0E2]">Net Table Chips</span>
                  <span className="font-bold text-[#F2F7FF]">{formatCurrency(rec.netTableChips)}</span>
                </div>
              </div>
            </div>
          </div>

          {onNavigateCloseDay && (
            <div className="flex justify-end">
              <button
                type="button"
                onClick={onNavigateCloseDay}
                className="px-3.5 py-2 rounded-lg bg-[#0C55C0] text-white text-xs font-bold flex items-center gap-1.5 active:opacity-80"
              >
                Close Day Reconciliation <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
