/**
 * Close Day Period Lock Banner, Inline Manager Adjusting Entry Form,
 * Restore Room Offer, and 14-Day Close Day History Drawer (lazy-loaded).
 */
import {
  ChevronDown,
  ChevronUp,
  FileText,
  History,
  Loader2,
  Lock,
  Printer,
  Unlock,
} from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import LostAnswerNotice from '../shared/LostAnswer';
import { asObject } from '../../../lib/commander/apiShape';
import { formatDateKey } from '../../../lib/commander/businessDate';
import { ADJUSTMENT_CATEGORIES } from '../../../lib/commander/accountingPeriodLock';
import { formatMoney } from './closeDayShared';

export function CloseDayLockAndAdjustments({ ctx }) {
  const {
    loadError,
    roomOpen,
    isDayLocked,
    periodLock,
    step,
    todayClose,
    showAdjustmentPanel,
    setShowAdjustmentPanel,
    openAdjustmentForm,
    adjCloseDate,
    setAdjCloseDate,
    printZReport,
    printThermalZTape,
    setReopenPin,
    setReopenError,
    setShowReopenModal,
    closeHistory,
    adjustmentFormRef,
    handleSubmitAdjustment,
    adjCategory,
    setAdjCategory,
    adjDeltaInputRef,
    adjDelta,
    setAdjDelta,
    adjReason,
    setAdjReason,
    adjustmentError,
    savingAdjustment,
    lostAdjustment,
    restoreOffer,
    setRestoreOffer,
    restoring,
    handleRestoreRoom,
  } = ctx;

  return (
    <>
      {!loadError && !roomOpen && (isDayLocked || periodLock?.locked) && step !== 4 && (
        <div className="bg-[#0A1829] border-2 border-[#1054AE]/50 rounded-xl p-4 space-y-3" data-period-locked="true">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-lg bg-[#1054AE]/15 flex items-center justify-center flex-shrink-0">
                <Lock className="w-5 h-5 text-[#F2F7FF]" />
              </div>
              <div>
                <p className="text-sm font-bold text-[#F2F7FF]">Business Day Locked</p>
                <p className="text-xs text-[#BDD0E2] mt-0.5">
                  Closed By {todayClose?.closed_by_name || periodLock?.closed_by_name || 'Manager'} · Immutable Accounting Period Lock Active
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={() => {
                  if (showAdjustmentPanel) {
                    setShowAdjustmentPanel(false);
                  } else {
                    openAdjustmentForm(adjCloseDate || todayClose?.close_date || periodLock?.close_date || '');
                  }
                }}
                className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
              >
                <FileText className="w-3.5 h-3.5" /> Record Adjusting Entry
              </SatinButton>
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={() => printThermalZTape?.(todayClose)}
                className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
              >
                <Printer className="w-3.5 h-3.5" /> Print Cage Z-Tape
              </SatinButton>
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={() => printZReport(todayClose)}
                className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
              >
                <Printer className="w-3.5 h-3.5" /> Print Z-Report
              </SatinButton>
              <SatinButton
                variant="primary"
                size="sm"
                onClick={() => { setReopenPin(''); setReopenError(''); setShowReopenModal(true); }}
                className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
              >
                <Unlock className="w-3.5 h-3.5" /> Reopen Room
              </SatinButton>
            </div>
          </div>
          {Array.isArray(todayClose?.totals?.adjustments) && todayClose.totals.adjustments.length > 0 && (
            <div className="border-t border-[#445E77]/60 pt-2.5 space-y-1.5">
              <p className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
                Recorded Adjusting Entries ({todayClose.totals.adjustments.length})
              </p>
              {todayClose.totals.adjustments.map((adj) => (
                <div key={adj.id} className="flex items-center justify-between gap-2 text-xs bg-[#040D18] border border-[#2A4560] rounded-lg px-3 py-2">
                  <div className="min-w-0">
                    <p className="font-semibold text-white capitalize">{String(adj.category || 'other').replace(/_/g, ' ')}</p>
                    <p className="text-[#BDD0E2] truncate">{adj.reason}</p>
                    <p className="text-[#93A9C0]">By {adj.recorded_by_name || 'Manager'}</p>
                  </div>
                  <span className={`font-bold shrink-0 ${Number(adj.amount_delta) >= 0 ? 'text-[#F2F7FF]' : 'text-[#EF4444]'}`}>
                    {Number(adj.amount_delta) > 0 ? '+' : ''}{formatMoney(adj.amount_delta)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {!loadError && showAdjustmentPanel && closeHistory.length > 0 && (
        <form
          ref={adjustmentFormRef}
          onSubmit={handleSubmitAdjustment}
          className="bg-[#0A1829] border border-[#1054AE]/50 rounded-xl p-4 space-y-3"
          data-adjusting-entry-form="true"
        >
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-white uppercase tracking-wider">Manager Adjusting Entry</h3>
            <SatinButton
              variant="ghost"
              size="sm"
              onClick={() => setShowAdjustmentPanel(false)}
              className="min-h-[44px] px-3 text-xs font-semibold"
            >
              Cancel
            </SatinButton>
          </div>
          <p className="text-xs text-[#BDD0E2]">
            Closed Accounting Periods Are Immutable. Adjustments Are Appended To The Audit Trail Without Altering Historical Transactions.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <label className="text-xs text-[#BDD0E2] space-y-1">
              <span className="font-semibold">Closed Business Date</span>
              <select
                value={adjCloseDate}
                onChange={(e) => setAdjCloseDate(e.target.value)}
                className="w-full min-h-[44px] px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-xs text-white"
              >
                {closeHistory.map((c) => (
                  <option key={c.id || c.close_date} value={c.close_date}>{c.close_date}</option>
                ))}
              </select>
            </label>
            <label className="text-xs text-[#BDD0E2] space-y-1">
              <span className="font-semibold">Category</span>
              <select
                value={adjCategory}
                onChange={(e) => setAdjCategory(e.target.value)}
                className="w-full min-h-[44px] px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-xs text-white"
              >
                {ADJUSTMENT_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat.split('_').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ')}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-xs text-[#BDD0E2] space-y-1">
              <span className="font-semibold">Dollar Delta (+/-)</span>
              <input
                ref={adjDeltaInputRef}
                type="number"
                step="0.01"
                value={adjDelta}
                onChange={(e) => setAdjDelta(e.target.value)}
                placeholder="-25.00 Or 50.00"
                className="w-full min-h-[44px] px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-xs text-white placeholder-[#93A9C0]"
              />
            </label>
          </div>
          <label className="block text-xs text-[#BDD0E2] space-y-1">
            <span className="font-semibold">Audit Reason (Minimum 10 Characters)</span>
            <textarea
              rows={2}
              value={adjReason}
              onChange={(e) => setAdjReason(e.target.value)}
              placeholder="Describe Why This Locked Accounting Period Requires An Adjustment..."
              className="w-full px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-xs text-white placeholder-[#93A9C0]"
            />
          </label>
          <LostAnswerNotice lost={lostAdjustment} />
          {adjustmentError && (
            <p role="alert" className="text-xs font-semibold text-[#EF4444]">{adjustmentError}</p>
          )}
          <div className="flex justify-end gap-2">
            <SatinButton
              type="submit"
              variant="primary"
              disabled={savingAdjustment}
              className="min-h-[44px] px-4 text-xs font-bold inline-flex items-center gap-1.5"
            >
              {savingAdjustment && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              Post Adjusting Entry
            </SatinButton>
          </div>
        </form>
      )}

      {restoreOffer && (
        <div className="cmd-panel p-4 flex flex-col sm:flex-row sm:items-center gap-3 border border-[#1054AE]/50" role="alert">
          <div className="flex-1 min-w-0">
            <p className="text-sm font-bold text-white">Closed By Mistake? Put The Room Back</p>
            <p className="text-xs text-[#BDD0E2]">
              {`${restoreOffer.games} Games, ${restoreOffer.players} Players And ${restoreOffer.waitlist} On The Waitlist Were Cleared. Time-Billing Sessions Are Not Restored And Are Started Again At The Table.`}
            </p>
          </div>
          <div className="flex gap-2 shrink-0">
            <SatinButton variant="secondary" onClick={() => setRestoreOffer(null)} disabled={restoring} className="min-h-[44px] px-4 text-sm font-bold">Not Now</SatinButton>
            <SatinButton variant="primary" onClick={handleRestoreRoom} disabled={restoring} className="min-h-[44px] px-4 text-sm font-bold">
              {restoring ? 'Restoring...' : 'Restore The Room'}
            </SatinButton>
          </div>
        </div>
      )}
    </>
  );
}

export default function CloseDayHistoryModal({ ctx }) {
  const {
    showHistory,
    setShowHistory,
    closeHistory,
    openAdjustmentForm,
    printZReport,
  } = ctx;

  return (
    <div className="bg-[#0A1829] border border-[#445E77] rounded-xl overflow-hidden" data-tour="cd-history">
      <SatinButton
        variant="ghost"
        onClick={() => setShowHistory((v) => !v)}
        aria-expanded={showHistory}
        className="w-full min-h-[48px] px-4 py-3.5 flex items-center justify-between text-left"
      >
        <div className="flex items-center gap-2.5">
          <History className="w-4 h-4 text-[#F2F7FF]" />
          <span className="text-sm font-bold text-white">Recent Closes (14 Days)</span>
          <span className="text-xs px-2 py-0.5 rounded-full bg-[#132A42] text-[#BDD0E2] font-semibold">
            {closeHistory.length}
          </span>
        </div>
        {showHistory ? <ChevronUp className="w-4 h-4 text-[#BDD0E2]" /> : <ChevronDown className="w-4 h-4 text-[#BDD0E2]" />}
      </SatinButton>

      {showHistory && (
        <div className="border-t border-[#445E77] divide-y divide-[#2A4560]">
          {closeHistory.length === 0 ? (
            <p className="p-4 text-sm text-[#9FB3C8] text-center">No Past Day Closes Recorded Yet</p>
          ) : closeHistory.map((item) => {
            const t = asObject(item.totals);
            const hasVar = t.cash_variance !== undefined && t.cash_variance !== null;
            const varNum = hasVar ? Number(t.cash_variance) : null;
            return (
              <div key={item.id || item.close_date} className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-sm font-bold text-white">
                      {formatDateKey(item.close_date, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}
                    </span>
                    <span className="text-xs text-[#BDD0E2]">
                      By {item.closed_by_name || 'Manager'}
                    </span>
                  </div>
                  <div className="flex items-center gap-3 mt-1 text-xs text-[#9FB3C8] flex-wrap">
                    <span>Net Drop: <strong className="text-[#F2F7FF]">{formatMoney(t.net_drop ?? 0)}</strong></span>
                    <span>Time Rev: <strong className="text-[#F2F7FF]">{formatMoney(t.time_revenue ?? 0)}</strong></span>
                    {hasVar && (
                      <span className={varNum === 0 ? 'text-[#F2F7FF]' : varNum < 0 ? 'text-[#EF4444]' : 'text-[#F2F7FF]'}>
                        Variance: <strong>{varNum > 0 ? '+' : ''}{formatMoney(varNum)}</strong>
                      </span>
                    )}
                  </div>
                  {Array.isArray(t.adjustments) && t.adjustments.length > 0 && (
                    <p className="text-xs text-[#F2F7FF] mt-1 font-semibold">
                      {t.adjustments.length} Adjusting {t.adjustments.length === 1 ? 'Entry' : 'Entries'} (Net {Number(t.adjustments_net_delta || 0) > 0 ? '+' : ''}{formatMoney(t.adjustments_net_delta || 0)})
                    </p>
                  )}
                  {item.shift_notes && (
                    <p className="text-xs text-[#BDD0E2] mt-1 line-clamp-2">{item.shift_notes}</p>
                  )}
                </div>
                <div className="flex items-center gap-2 self-start sm:self-center">
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    onClick={() => openAdjustmentForm(item.close_date)}
                    className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
                  >
                    Adjust
                  </SatinButton>
                  <SatinButton
                    variant="secondary"
                    size="sm"
                    onClick={() => printZReport(item)}
                    className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
                  >
                    <Printer className="w-3.5 h-3.5" /> Print
                  </SatinButton>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
