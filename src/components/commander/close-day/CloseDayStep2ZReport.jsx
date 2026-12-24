/**
 * Close Day Step 2: Full Z-Report, Cage Reconciliation, Blind Count Mode,
 * Promotions & Jackpot Tie-Out, Room Activity & Accounting Digest (lazy-loaded).
 */
import dynamic from 'next/dynamic';
import {
  ChevronLeft,
  ChevronRight,
  DollarSign,
  Eye,
  EyeOff,
  Printer,
} from 'lucide-react';
import { SatinButton, SatinChip } from '../shared/Satin';
import { asNumber } from '../../../lib/commander/apiShape';
import { formatDateKey } from '../../../lib/commander/businessDate';
import { formatMoney } from './closeDayShared';
import { AccountingDigestBar, StatCard } from './CloseDayWidgets';
import { CloseDayBlindCountPanel } from './CloseDayStep3BlindCount';

const ShiftHardwareScanSummaryCard = dynamic(
  () => import('../shared/ShiftHardwareScanSummaryCard'),
  { ssr: false }
);

export default function CloseDayStep2ZReport({ ctx }) {
  const {
    setStep,
    printZReport,
    printThermalZTape,
    lastClose,
    todayClose,
    blindMode,
    handleToggleBlindMode,
    blindSubmitted,
    cageStats,
    expectedDrawer,
    startingBankInput,
    setStartingBankInput,
    actualCashCount,
    setActualCashCount,
    hasActualCash,
    cashVariance,
    cageReconciliation,
    varianceReason,
    setVarianceReason,
    dayStats,
    promotionsTieOut,
    openTables,
    digestPhone,
    setDigestPhone,
    sendingDigest,
    digestPreview,
    handleDownloadQuickBooks,
    handleDownloadXero,
    handleSendOwnerDigest,
    notes,
    setNotes,
    setPin,
    setPinError,
    blindBlocked,
    varianceReasonMissing,
  } = ctx;

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <SatinButton
          variant="ghost"
          size="sm"
          onClick={() => setStep(1)}
          className="min-h-[44px] flex items-center gap-1.5 text-sm font-medium"
        >
          <ChevronLeft className="w-4 h-4" /> Back To Checklist
        </SatinButton>
        <div className="flex flex-wrap items-center gap-2">
          <SatinButton
            variant="secondary"
            size="sm"
            data-testid="close-day-print-ztape-btn"
            onClick={() => printThermalZTape?.()}
            className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
          >
            <Printer className="w-3.5 h-3.5" /> Print Cage Z-Tape
          </SatinButton>
          <SatinButton
            variant="secondary"
            size="sm"
            onClick={() => printZReport()}
            className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
          >
            <Printer className="w-3.5 h-3.5" /> Print Draft Z-Report
          </SatinButton>
        </div>
      </div>

      <h2 className="text-xl font-bold text-white">End-Of-Day Z-Report</h2>

      {lastClose && (
        <p className="text-xs text-[#BDD0E2]">
          Last Closed {lastClose.close_date ? formatDateKey(lastClose.close_date) : ''}
          {lastClose.closed_by_name ? ` By ${lastClose.closed_by_name}` : ''}.
          {todayClose ? ' Owner PIN Required To Amend Today.' : ''}
        </p>
      )}

      {/* Cage Reconciliation Card */}
      <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <DollarSign className="w-5 h-5 text-[#F2F7FF]" />
            <h3 className="text-sm font-bold text-white uppercase tracking-wider">Cage Summary &amp; Cash Drop</h3>
          </div>
          <SatinChip
            selected={blindMode}
            onClick={handleToggleBlindMode}
            aria-pressed={blindMode}
            className="min-h-[44px] px-3 text-xs font-bold inline-flex items-center gap-1.5"
          >
            {blindMode ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
            Blind Count Mode
          </SatinChip>
        </div>

        {(!blindMode || blindSubmitted) ? (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <StatCard label={`Buy-Ins & Sales (${cageStats.buy_in_count || 0})`} value={formatMoney(cageStats.total_buy_ins)} color="#1054AE" />
            <StatCard label={`Cash-Outs (${cageStats.cash_out_count || 0})`} value={formatMoney(cageStats.total_cash_outs)} color="#EF4444" />
            <StatCard label="Net Cage Drop" value={formatMoney(cageStats.net_drop)} color="#1054AE" />
            <StatCard label={`Voids (${cageStats.void_count || 0})`} value={formatMoney(cageStats.void_total)} color="#9FB3C8" />
          </div>
        ) : (
          <div className="p-3 rounded-xl bg-[#040D18] border border-[#1054AE]/40 flex items-center gap-2.5">
            <EyeOff className="w-4 h-4 text-[#F2F7FF] shrink-0" />
            <p className="text-xs text-[#BDD0E2]">
              Blind Count Mode Active: System Expected Cage Balance Is Hidden Until Physical Count Is Submitted.
            </p>
          </div>
        )}

        {!blindMode ? (
          <div className="bg-[#040D18] border border-[#2A4560] rounded-xl p-3.5 space-y-3">
            <div className="space-y-1 text-xs text-[#BDD0E2]">
              <div className="flex items-center justify-between">
                <span>Opening Bank{cageStats.opening_bank_recorded ? '' : ' (Not Recorded At Open Day)'}</span>
                <span className="text-[#F2F7FF]">{formatMoney(cageStats.opening_bank)}</span>
              </div>
              <div className="flex items-center justify-between">
                <span>Cash In</span>
                <span className="text-[#F2F7FF]">{formatMoney(cageStats.cash_in)}</span>
              </div>
              <div className="flex items-center justify-between">
                <span>Cash Paid Out</span>
                <span className="text-[#F2F7FF]">{formatMoney(-(cageStats.cash_out_cash || 0))}</span>
              </div>
              <div className="flex items-center justify-between">
                <span>{`Cash Promotion Payouts (${cageStats.promo_payout_count || 0})`}</span>
                <span className="text-[#F2F7FF]">{formatMoney(-(cageStats.promo_payout_cash ?? cageStats.total_promo_payouts ?? 0))}</span>
              </div>
              {((Number(cageStats.total_promo_payouts) || 0) - (Number(cageStats.promo_payout_cash ?? cageStats.total_promo_payouts) || 0)) > 0.005 && (
                <div className="flex items-center justify-between text-[#9FB3C8]">
                  <span>Non-Cash Promotion Payouts (Excluded From Drawer)</span>
                  <span>
                    {formatMoney(
                      (Number(cageStats.total_promo_payouts) || 0) - (Number(cageStats.promo_payout_cash ?? cageStats.total_promo_payouts) || 0)
                    )}
                  </span>
                </div>
              )}
            </div>
            <div className="flex items-center justify-between text-sm">
              <span className="text-[#BDD0E2] font-medium">Expected Cash Drawer (Bank + Cash In - Cash Out - Payouts)</span>
              <span className="text-white font-bold">{formatMoney(expectedDrawer)}</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="starting-bank-input" className="block text-xs text-[#BDD0E2] font-semibold uppercase tracking-wider mb-1.5">
                  Starting Cage Bank ($)
                </label>
                <input
                  id="starting-bank-input"
                  type="number"
                  step="0.01"
                  min="0"
                  readOnly={Boolean(cageStats.opening_bank_recorded)}
                  value={cageStats.opening_bank_recorded ? String(cageStats.opening_bank ?? 0) : startingBankInput}
                  onChange={(e) => setStartingBankInput(e.target.value)}
                  placeholder="0.00"
                  className="w-full min-h-[44px] px-3.5 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-white text-sm placeholder-[#93A9C0] focus:outline-none focus:border-[#1054AE]"
                />
              </div>
              <div>
                <label htmlFor="actual-cash-count" className="block text-xs text-[#BDD0E2] font-semibold uppercase tracking-wider mb-1.5">
                  Actual Cash Drawer Count ($)
                </label>
                <input
                  id="actual-cash-count"
                  type="number"
                  step="0.01"
                  min="0"
                  value={actualCashCount}
                  onChange={(e) => setActualCashCount(e.target.value)}
                  placeholder="Enter Physical Cash Count..."
                  className="w-full min-h-[44px] px-3.5 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-white text-sm placeholder-[#93A9C0] focus:outline-none focus:border-[#1054AE]"
                />
              </div>
            </div>

            {hasActualCash && (
              <div className="space-y-2.5">
                <div className={`flex items-center justify-between px-3 py-2 rounded-lg border text-sm font-bold ${
                  cashVariance === 0
                    ? 'bg-[#1054AE]/15 border-[#1054AE]/40 text-[#F2F7FF]'
                    : cashVariance > 0
                      ? 'bg-[#1054AE]/15 border-[#1054AE]/40 text-[#F2F7FF]'
                      : 'bg-[#EF4444]/15 border-[#EF4444]/40 text-[#EF4444]'
                }`}>
                  <span>
                    {cashVariance === 0 ? 'Drawer Balanced' : cashVariance > 0 ? 'Cash Over' : 'Cash Short'}
                  </span>
                  <span>
                    {cashVariance > 0 ? '+' : ''}{formatMoney(cashVariance)}
                  </span>
                </div>
              </div>
            )}
          </div>
        ) : (
          <CloseDayBlindCountPanel ctx={ctx} />
        )}

        {/* Mandatory Variance Reason (rendered in BOTH Standard Mode AND revealed Blind Mode) */}
        {hasActualCash && cageReconciliation.requires_reason && (!blindMode || blindSubmitted) && (
          <div className="p-3 rounded-xl bg-[#EF4444]/10 border border-[#EF4444]/40 space-y-1.5" data-variance-reason-required="true">
            <label htmlFor="variance-reason-input" className="block text-xs font-bold uppercase tracking-wider text-[#EF4444]">
              Variance Reason Required (Exceeds {formatMoney(cageReconciliation.variance_threshold)} Threshold)
            </label>
            <textarea
              id="variance-reason-input"
              rows={2}
              value={varianceReason}
              onChange={(e) => setVarianceReason(e.target.value)}
              placeholder="Explain Over/Short Cash Variance Before Manager Sign-Off..."
              className="w-full px-3 py-2 bg-[#132A42] border border-[#EF4444]/50 rounded-lg text-xs text-white placeholder-[#93A9C0] focus:outline-none focus:border-[#EF4444]"
            />
          </div>
        )}
      </div>

      {/* Revenue Breakdown */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
        <StatCard label="Time Revenue" value={formatMoney(dayStats.time_revenue)} color="#1054AE" />
        <StatCard label="Membership Revenue" value={formatMoney(dayStats.membership_revenue)} color="#1054AE" />
        <StatCard label="Tournament Fees" value={formatMoney(dayStats.tournament_revenue)} color="#1054AE" />
        <StatCard label="Comps Awarded" value={formatMoney(dayStats.comps_awarded)} color="#EF4444" />
      </div>

      {/* Promotions & Jackpot Tie-Out Summary */}
      {promotionsTieOut && (
        <div
          className="bg-[#0A1829] border border-[#445E77] rounded-xl p-4 space-y-2.5"
          data-testid="close-day-promotions-tie-out"
        >
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xs font-bold text-white uppercase tracking-wider">
              Promotions &amp; Jackpot Tie-Out
            </h3>
            <span className="text-xs text-[#BDD0E2]">
              {asNumber(promotionsTieOut.cage_tie_out_variance, 0) === 0
                ? 'Cage Tied Out'
                : 'Cage Variance Detected'}
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <StatCard
              label="Jackpot Drops"
              value={formatMoney(asNumber(promotionsTieOut.jackpot_drops_total, 0))}
              color="#1054AE"
            />
            <StatCard
              label="Promo Payouts"
              value={formatMoney(asNumber(promotionsTieOut.total_promo_payouts, 0))}
              color="#1054AE"
            />
            <StatCard
              label="Cage Tie-Out Variance"
              value={`${asNumber(promotionsTieOut.cage_tie_out_variance, 0) > 0 ? '+' : ''}${formatMoney(asNumber(promotionsTieOut.cage_tie_out_variance, 0))}`}
              color={asNumber(promotionsTieOut.cage_tie_out_variance, 0) === 0 ? '#1054AE' : '#EF4444'}
            />
          </div>
        </div>
      )}

      {/* Hardware & QR Scan Shift Summary */}
      <ShiftHardwareScanSummaryCard venueId={ctx?.venueId || ''} />

      {/* Room Activity */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
        <StatCard label="Sessions Today" value={dayStats.total_sessions || 0} color="#1054AE" />
        <StatCard label="Unique Players" value={dayStats.unique_players || 0} color="#1054AE" />
        <StatCard label="Player Hours" value={`${dayStats.total_hours || 0}h`} color="#1054AE" />
        <StatCard label="Peak Tables" value={dayStats.peak_tables || openTables.length || 0} color="#1054AE" />
      </div>

      {/* Accounting & Owner Digest Bar */}
      <AccountingDigestBar
        digestPhone={digestPhone}
        onDigestPhoneChange={setDigestPhone}
        sendingDigest={sendingDigest}
        digestPreview={digestPreview}
        onQuickBooks={() => handleDownloadQuickBooks()}
        onXero={() => handleDownloadXero()}
        onSendDigest={() => handleSendOwnerDigest()}
      />

      {/* Notes */}
      <div>
        <label htmlFor="close-shift-notes" className="text-xs text-[#BDD0E2] uppercase tracking-wider block mb-1.5 font-semibold">
          Shift Notes &amp; Variance Explanation (Optional)
        </label>
        <textarea
          id="close-shift-notes"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          rows={3}
          placeholder="Any Notes About The Shift Or Cash Variance..."
          className="w-full px-4 py-3 bg-[#132A42] border border-[#5A7590] rounded-xl text-[#F2F7FF] text-sm placeholder-[#93A9C0] focus:outline-none focus:border-[#1054AE] resize-none"
        />
      </div>

      <SatinButton
        variant="primary"
        size="lg"
        onClick={() => { setPin(''); setPinError(''); setStep(3); }}
        disabled={blindBlocked || varianceReasonMissing}
        className="w-full min-h-[52px] py-4 text-base font-semibold flex items-center justify-center gap-2"
      >
        {blindBlocked
          ? (!blindSubmitted ? 'Submit Blind Count To Continue' : 'Manager PIN Co-Sign Required To Continue')
          : varianceReasonMissing
            ? 'Enter Variance Reason To Continue'
            : <>Next: Manager Sign-Off <ChevronRight className="w-5 h-5" /></>}
      </SatinButton>
    </div>
  );
}
