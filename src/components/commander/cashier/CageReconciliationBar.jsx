/**
 * Live Daily Cage Drawer Reconciliation Bar
 * Lazy-loaded via next/dynamic on /commander/cashier so initial JS budget stays flat.
 * Displays: Buy-Ins, Cash-Outs, Net Chip Drop, Time Collected, Memberships, Voids,
 * and Expected Cash Drawer (with Opening Bank input, tender split, Chip Fills / Table Credits,
 * and one-tap link to /commander/close-day).
 */
import { useState, useEffect } from 'react';
import { ChevronDown, RefreshCw, ArrowRight, Layers } from 'lucide-react';
import { SatinButton, SatinPanel } from '../shared/Satin';
import styles from './CobaltCashier.module.css';
import { computeDrawerReconciliation, formatCurrency, resolveOpeningBank } from './cashierUtils';

const ASSET_PREFIX = process.env.NEXT_PUBLIC_COMMANDER_ASSET_PREFIX || '';

export default function CageReconciliationBar({
  transactions,
  summary,
  venueId,
  businessDate,
  onRefresh,
  onNavigateCloseDay,
  refreshing = false,
  showClubFeatures = true,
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

  // The recorded bank comes from the server. What is typed here is a draft on
  // this device only (no route saves a cashier's opening bank), so the bar
  // says which one it is adding up and offers the recorded one back.
  const bank = resolveOpeningBank(recordedBank, openingBankInput);
  const openingBank = bank.amount;
  const rec = computeDrawerReconciliation(transactions, summary, openingBank);
  const useRecordedBank = () => {
    if (bank.recorded === null) return;
    setOpeningBankInput(String(bank.recorded));
    if (!storageKey || typeof window === 'undefined') return;
    try {
      window.sessionStorage.removeItem(storageKey);
    } catch { /* ignore storage errors */ }
  };

  return (
    <SatinPanel
      as="section"
      className={styles.drawerPanel}
      aria-label="Daily Cage Drawer Reconciliation"
      data-cashier-part="drawer"
    >
      <div className={styles.drawerHead}>
        <SatinButton
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => setExpanded(prev => !prev)}
          className={styles.drawerToggle}
          aria-expanded={expanded}
        >
          <span>Daily Cage Drawer</span>
          <ChevronDown
            className={`${styles.drawerChevron} ${expanded ? styles.expandedChevron : ''}`}
            size={15}
            aria-hidden="true"
          />
        </SatinButton>

        <div className={styles.drawerActions}>
          <div className={styles.expectedCash}>
            <span>Expected Cash</span>
            <strong>{formatCurrency(rec.expectedCashDrawer)}</strong>
          </div>
          {onRefresh && (
            <SatinButton
              type="button"
              onClick={onRefresh}
              disabled={refreshing}
              aria-label="Refresh Cage Totals"
              variant="secondary"
              size="sm"
              className={styles.drawerRefresh}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
            </SatinButton>
          )}
        </div>
      </div>

      <div className={styles.drawerSummary}>
        <span className={styles.drawerArtWell} aria-hidden="true">
          <img
            className={styles.drawerIllustration}
            src={`${ASSET_PREFIX}/images/commander/cashier-station/daily-cage-drawer.webp`}
            alt=""
            width="108"
            height="86"
            loading="eager"
            decoding="async"
          />
        </span>
        <dl className={styles.drawerMetrics}>
          {[
            { label: 'Buy-Ins', value: formatCurrency(rec.buyIns) },
            { label: 'Cash-Outs', value: formatCurrency(rec.cashOuts), negative: rec.cashOuts > 0 },
            { label: 'Net Chip Drop', value: formatCurrency(rec.netChipDrop), negative: rec.netChipDrop < 0 },
            ...(showClubFeatures ? [
              { label: 'Time', value: formatCurrency(rec.timeCollected) },
              { label: 'Memberships', value: formatCurrency(rec.memberships) },
            ] : []),
            { label: 'Voids', value: rec.voidCount > 0 ? String(rec.voidCount) : '0', negative: true },
          ].map(({ label, value, negative }) => (
            <div className={styles.drawerMetric} key={label}>
              <dt>{label}</dt>
              <dd data-negative={negative || undefined}>{value}</dd>
            </div>
          ))}
        </dl>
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
                  aria-describedby="cage-opening-bank-note"
                  className="w-full bg-[#132A42] border border-[#5A7590] rounded-lg pl-6 pr-2 py-1.5 text-sm font-bold text-[#F2F7FF] outline-none focus:border-[#1054AE]"
                />
              </div>
              <div id="cage-opening-bank-note" className="mt-1.5 text-[10px] font-semibold">
                {bank.source === 'recorded' && (
                  <p className="text-[#BDD0E2]">Recorded At Open Day</p>
                )}
                {bank.source === 'none' && (
                  <p className="text-[#BDD0E2]">Not Recorded At Open Day</p>
                )}
                {bank.source === 'draft' && (
                  <>
                    <p className="text-[#EF4444]">Draft On This Device Only, Not Saved</p>
                    <p className="text-[#BDD0E2]">
                      {bank.recorded !== null
                        ? `Recorded At Open Day: ${formatCurrency(bank.recorded)}`
                        : 'Not Recorded At Open Day'}
                    </p>
                    {bank.recorded !== null && (
                      <SatinButton type="button" variant="secondary" size="sm" onClick={useRecordedBank} className="mt-1 px-2 py-1 text-[10px] font-bold">
                        Use Recorded Bank
                      </SatinButton>
                    )}
                  </>
                )}
              </div>
            </div>

            {/* Cash vs Card vs Comp Split */}
            <div className="bg-[#0A1829] border border-[#445E77] rounded-lg p-2.5">
              <p className="text-[10px] font-semibold text-[#BDD0E2] uppercase mb-1.5">Tender Breakdown</p>
              <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
                <div className="flex justify-between">
                  <span className="text-[#BDD0E2]">Cash In</span>
                  <span className="font-bold text-[#F2F7FF]">{formatCurrency(rec.cashIn)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#BDD0E2]">Cash Out</span>
                  <span className="font-bold text-[#EF4444]">{formatCurrency(rec.cashOutCash)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#BDD0E2]">Card / Credit</span>
                  <span className="font-bold text-[#F2F7FF]">{formatCurrency(rec.cardIn)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#BDD0E2]">Comp / Other</span>
                  <span className="font-bold text-[#F2F7FF]">{formatCurrency(rec.compIn + rec.otherIn)}</span>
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
                <Layers className="w-3 h-3 text-[#F2F7FF]" aria-hidden="true" /> Table Chip Movement
              </p>
              <div className="space-y-1 text-xs">
                <div className="flex justify-between">
                  <span className="text-[#BDD0E2]">Chip Fills (Out)</span>
                  <span className="font-bold text-[#F2F7FF]">{formatCurrency(rec.chipFills)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#BDD0E2]">Table Credits (In)</span>
                  <span className="font-bold text-[#F2F7FF]">{formatCurrency(rec.tableCredits)}</span>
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
              <SatinButton
                type="button"
                onClick={onNavigateCloseDay}
                variant="primary"
                size="sm"
                className="px-3.5 py-2 text-xs font-bold flex items-center gap-1.5"
              >
                Close Day Reconciliation <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
              </SatinButton>
            </div>
          )}
        </div>
      )}
    </SatinPanel>
  );
}
