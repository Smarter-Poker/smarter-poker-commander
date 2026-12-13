/**
 * Comp System Dashboard Tab (lazy-loaded via next/dynamic from pages/commander/comps.js).
 * Preserves KPIs, Auto Rake-Back summary, Comp Liability & Aging card
 * (including data-testid="comp-liability-restricted" and data-testid="comp-liability-error"),
 * and Top Balances.
 */
import {
  Clock,
  TrendingUp,
  Award,
  Receipt,
  DollarSign,
  AlertTriangle,
  Loader2,
  Bell,
} from 'lucide-react';
import { SatinButton, SatinChip, SatinPanel } from '../../shared/Satin';
import { asNumber } from '../../../../lib/commander/apiShape';
import { EXPIRY_DAY_PRESETS } from './compsShared';
import { StatCard } from './CompsSharedWidgets';

export default function CompsDashboardTab({ ctx }) {
  const {
    stats,
    timeBillingRate,
    autoCompRate,
    expiryReport,
    expiryLoading,
    canManageExpiry,
    expiryError,
    loadExpiryReport,
    expiryPolicyDays,
    setExpiryPolicyDays,
    expiryWarningDays,
    setExpiryWarningDays,
    expiryBusy,
    handleSaveExpiryPolicy,
    handleSendExpiryWarnings,
    handleExpireInactiveComps,
    loading,
    topEarners,
    setSelectedMember,
    setTab,
    resetRedeemFlow,
  } = ctx;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <StatCard label="Awarded Today" value={`$${stats.today.toFixed(2)}`} icon={Clock} color="#1054AE" />
        <StatCard label="This Week" value={`$${stats.week.toFixed(2)}`} icon={TrendingUp} color="#1054AE" />
        <StatCard label="All-Time Awarded" value={`$${stats.allTime.toFixed(2)}`} icon={Award} color="#1054AE" />
        <StatCard label="Total Redeemed" value={`$${stats.totalRedeemed.toFixed(2)}`} icon={Receipt} color="#1054AE" />
      </div>

      <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-lg bg-[#1054AE]/10 flex items-center justify-center shrink-0">
            <DollarSign className="w-5 h-5 text-[#F2F7FF]" />
          </div>
          <div>
            <p className="text-sm font-medium text-white">Auto Rake-Back Rate</p>
            <p className="text-xs text-[#BDD0E2]">
              {stats.count} Active Awards Logged · Time Billing Rate: ${timeBillingRate.toFixed(2)}/hr
            </p>
          </div>
        </div>
        <div className="text-2xl font-bold text-[#F2F7FF] font-mono">
          ${autoCompRate.toFixed(2)}<span className="text-sm text-[#BDD0E2] font-normal">/hr</span>
        </div>
      </div>

      {/* Comp Liability & Aging Card */}
      <SatinPanel className="rounded-xl p-4 space-y-4" data-testid="comp-liability-aging-card">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-lg bg-[#1054AE]/10 flex items-center justify-center shrink-0">
              <AlertTriangle className="w-5 h-5 text-[#F2F7FF]" aria-hidden="true" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-white">Comp Liability &amp; Aging</h3>
              <p className="text-xs text-[#BDD0E2]">
                {expiryReport?.policy?.comp_expiry_days > 0
                  ? `Inactivity Expiry: ${expiryReport.policy.comp_expiry_days} Days · Warning Window: ${expiryReport.policy.comp_expiry_warning_days || 14} Days`
                  : 'Inactivity Expiry Disabled (Comp Balances Never Expire)'}
              </p>
            </div>
          </div>
          {expiryLoading && <Loader2 className="w-4 h-4 text-[#F2F7FF] animate-spin" aria-hidden="true" />}
        </div>

        {!canManageExpiry ? (
          <div
            data-testid="comp-liability-restricted"
            className="rounded-lg bg-[#132A42]/60 border border-[#445E77] p-3 text-xs text-[#BDD0E2]"
          >
            Manager Access Required For Comp Liability &amp; Aging Report
          </div>
        ) : expiryError ? (
          <div
            role="alert"
            data-testid="comp-liability-error"
            className="rounded-lg bg-[#EF4444]/10 border border-[#EF4444]/40 p-3 flex flex-wrap items-center justify-between gap-2"
          >
            <p className="text-xs text-[#FCA5A5] font-medium flex-1">{expiryError}</p>
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={loadExpiryReport}
              className="min-h-[44px] px-3 text-xs font-semibold"
            >
              Retry
            </SatinButton>
          </div>
        ) : !expiryReport && expiryLoading ? (
          <div className="py-4 text-center text-xs text-[#BDD0E2]">
            Loading Comp Liability Aging Report...
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <SatinPanel depth="inset" className="rounded-lg p-3">
              <p className="text-xs text-[#BDD0E2]">Total Unredeemed Liability</p>
              <p className="text-xl font-bold text-[#F2F7FF] font-mono mt-0.5" data-testid="liability-total-amount">
                ${asNumber(expiryReport?.total_liability, 0).toFixed(2)}
              </p>
              <p className="text-xs text-[#93A9C0]">
                {asNumber(expiryReport?.active_member_count, 0)} Active Balance{asNumber(expiryReport?.active_member_count, 0) === 1 ? '' : 's'}
              </p>
            </SatinPanel>
            <SatinPanel depth="inset" className="rounded-lg p-3">
              <p className="text-xs text-[#BDD0E2]">
                Expiring Within {asNumber(expiryReport?.policy?.comp_expiry_warning_days, 14)} Days
              </p>
              <p className="text-xl font-bold text-[#F2F7FF] font-mono mt-0.5" data-testid="liability-expiring-soon">
                ${asNumber(expiryReport?.expiring_soon_amount, 0).toFixed(2)}
              </p>
              <p className="text-xs text-[#93A9C0]">
                {asNumber(expiryReport?.expiring_soon_count, 0)} Member{asNumber(expiryReport?.expiring_soon_count, 0) === 1 ? '' : 's'}
              </p>
            </SatinPanel>
            <SatinPanel depth="inset" className="rounded-lg p-3">
              <p className="text-xs text-[#BDD0E2]">Eligible For Expiry</p>
              <p className="text-xl font-bold text-[#EF4444] font-mono mt-0.5" data-testid="liability-eligible-expiry">
                ${asNumber(expiryReport?.eligible_expiry_amount, 0).toFixed(2)}
              </p>
              <p className="text-xs text-[#93A9C0]">
                {asNumber(expiryReport?.eligible_expiry_count, 0)} Member{asNumber(expiryReport?.eligible_expiry_count, 0) === 1 ? '' : 's'}
              </p>
            </SatinPanel>
          </div>
        )}

        {canManageExpiry && (
          <div className="pt-2 border-t border-[#445E77]/60 space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-[#BDD0E2] font-semibold">Expiry Policy:</span>
              {EXPIRY_DAY_PRESETS.map(p => (
                <SatinChip
                  key={p.days}
                  selected={String(expiryPolicyDays) === String(p.days)}
                  onClick={() => setExpiryPolicyDays(String(p.days))}
                  className="min-h-[44px] px-3 text-xs font-semibold"
                >
                  {p.label}
                </SatinChip>
              ))}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 items-end">
              <div>
                <label htmlFor="comp-expiry-days-input" className="text-xs text-[#BDD0E2] block mb-1">
                  Inactivity Expiry Days (0 = Never)
                </label>
                <input
                  id="comp-expiry-days-input"
                  type="number"
                  min="0"
                  max="3650"
                  value={expiryPolicyDays}
                  onChange={e => setExpiryPolicyDays(e.target.value)}
                  className="w-full min-h-[44px] px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm font-mono"
                />
              </div>
              <div>
                <label htmlFor="comp-expiry-warning-input" className="text-xs text-[#BDD0E2] block mb-1">
                  Warning Window Days
                </label>
                <input
                  id="comp-expiry-warning-input"
                  type="number"
                  min="1"
                  max="90"
                  value={expiryWarningDays}
                  onChange={e => setExpiryWarningDays(e.target.value)}
                  className="w-full min-h-[44px] px-3 py-2 bg-[#132A42] border border-[#5A7590] rounded-lg text-white text-sm font-mono"
                />
              </div>
              <SatinButton
                variant="secondary"
                size="md"
                disabled={expiryBusy !== ''}
                onClick={handleSaveExpiryPolicy}
                className="min-h-[44px] w-full justify-center"
              >
                {expiryBusy === 'policy' ? 'Saving...' : 'Save Expiry Policy'}
              </SatinButton>
            </div>

            <div className="flex flex-wrap gap-2.5 pt-1">
              <SatinButton
                variant="secondary"
                size="md"
                disabled={
                  expiryBusy !== ''
                  || !(asNumber(expiryReport?.policy?.comp_expiry_days, 0) > 0)
                  || asNumber(expiryReport?.expiring_soon_count, 0) === 0
                }
                onClick={handleSendExpiryWarnings}
                className="min-h-[44px] flex-1 justify-center gap-1.5"
              >
                <Bell className="w-4 h-4" aria-hidden="true" />
                {expiryBusy === 'warnings' ? 'Sending...' : 'Send Expiry Warnings'}
              </SatinButton>
              <SatinButton
                variant="danger"
                size="md"
                disabled={
                  expiryBusy !== ''
                  || !(asNumber(expiryReport?.policy?.comp_expiry_days, 0) > 0)
                  || asNumber(expiryReport?.eligible_expiry_count, 0) === 0
                }
                onClick={handleExpireInactiveComps}
                className="min-h-[44px] flex-1 justify-center gap-1.5"
              >
                <Clock className="w-4 h-4" aria-hidden="true" />
                {expiryBusy === 'expire' ? 'Expiring...' : 'Expire Inactive Comps'}
              </SatinButton>
            </div>
          </div>
        )}
      </SatinPanel>

      <div>
        <p className="text-xs text-[#BDD0E2] uppercase tracking-wider mb-2">Top Comp Balances</p>
        {loading ? (
          <div className="py-6 flex justify-center"><Loader2 className="w-5 h-5 text-[#F2F7FF] animate-spin" /></div>
        ) : topEarners.length === 0 ? (
          <p className="py-6 text-center text-sm text-[#BDD0E2]">No Comp Balances Yet</p>
        ) : (
          <div className="space-y-1.5">
            {topEarners.map((m, i) => (
              <div key={m.id} className="flex items-center gap-3 px-4 py-2.5 bg-[#0A1829] border border-[#445E77] rounded-xl">
                <span className="text-xs text-[#93A9C0] w-6 font-bold">#{i + 1}</span>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-medium text-white truncate">{m.first_name} {m.last_name}</p>
                  {m.member_number && <p className="text-xs text-[#93A9C0]">{m.member_number}</p>}
                </div>
                <span className="text-base font-bold text-[#F2F7FF] font-mono">${asNumber(m.comp_balance, 0).toFixed(2)}</span>
                <SatinButton
                  variant="primary"
                  size="sm"
                  onClick={() => { setSelectedMember(m); setTab('redeem'); resetRedeemFlow(); }}
                  className="px-2.5 py-1 text-xs font-medium"
                >
                  Redeem
                </SatinButton>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
