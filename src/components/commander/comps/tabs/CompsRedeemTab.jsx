/**
 * Comp System Redeem Tab (lazy-loaded via next/dynamic from pages/commander/comps.js).
 */
import dynamic from 'next/dynamic';
import { Check, Printer, X, Loader2, Receipt } from 'lucide-react';
import { SatinButton, SatinChip } from '../../shared/Satin';
import { asNumber } from '../../../../lib/commander/apiShape';
import { cashTimeMinutes } from '../../../../lib/commander/compRules';
import { QUICK_AMOUNTS, REDEMPTION_CATEGORIES, formatDurationMinutes } from './compsShared';
import { MemberSearchPanel, SelectedMemberBanner } from './CompsSharedWidgets';

const CompQuickRedeemBar = dynamic(() => import('../CompQuickRedeemBar'), { ssr: false });

export default function CompsRedeemTab({ ctx }) {
  const {
    redeemError,
    setRedeemError,
    redeemedVoucher,
    printRedemptionVoucher,
    resetRedeemFlow,
    selectedMember,
    searchQuery,
    setSearchQuery,
    searching,
    searchResults,
    searchedQuery,
    setSelectedMember,
    setSearchResults,
    clearSelectedMember,
    memberCompBalance,
    redeemCategory,
    setRedeemCategory,
    redeemAmount,
    setRedeemAmount,
    parsedRedeemAmt,
    redeemExceedsBalance,
    timeBillingRate,
    cashTimeUnavailable,
    redeemLocation,
    setRedeemLocation,
    redeemNotes,
    setRedeemNotes,
    openPinModal,
    redeemDisabled,
    redeeming,
    syncVenueId,
    setRedeemedVoucher,
    fetchData,
    setToast,
  } = ctx;

  return (
    <div className="space-y-4">
      {redeemError && (
        <div className="bg-[#EF4444]/10 border border-[#EF4444]/30 rounded-xl p-3 flex items-center gap-2">
          <X className="w-5 h-5 text-[#EF4444] shrink-0" />
          <p className="text-sm text-[#EF4444] flex-1">{redeemError}</p>
          <button onClick={() => setRedeemError('')} className="text-[#EF4444] text-xs underline">Dismiss</button>
        </div>
      )}

      {redeemedVoucher ? (
        <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl p-6 text-center space-y-3">
          <div className="w-16 h-16 rounded-full bg-[#1054AE]/20 flex items-center justify-center mx-auto">
            <Check className="w-9 h-9 text-[#F2F7FF]" />
          </div>
          <h2 className="text-xl font-bold text-white">Voucher Issued</h2>
          <p className="text-sm font-mono px-3 py-1 rounded-lg bg-[#132A42] text-[#F2F7FF] inline-block">
            {redeemedVoucher.voucher_code}
          </p>
          <p className="text-3xl font-black text-[#F2F7FF]">
            ${asNumber(redeemedVoucher.amount, 0).toFixed(2)}
          </p>
          <p className="text-sm text-[#BDD0E2]">
            {redeemedVoucher.redemption_label} · {redeemedVoucher.member_name}
          </p>
          {asNumber(redeemedVoucher.time_minutes_added, 0) > 0 && (
            <p className="text-xs text-[#F2F7FF]">
              Added {formatDurationMinutes(redeemedVoucher.time_minutes_added)} To Prepaid Time Balance
            </p>
          )}
          <p className="text-xs text-[#93A9C0]">
            Remaining Comp Balance: ${asNumber(redeemedVoucher.new_balance, 0).toFixed(2)}
          </p>
          <div className="flex justify-center gap-3 pt-2">
            <SatinButton
              variant="secondary"
              onClick={() => printRedemptionVoucher(redeemedVoucher)}
              className="px-4 py-2.5 text-sm font-medium flex items-center gap-1.5"
            >
              <Printer className="w-4 h-4" />
              Print Voucher Again
            </SatinButton>
            <SatinButton
              variant="primary"
              onClick={() => resetRedeemFlow()}
              className="px-4 py-2.5 text-sm font-medium"
            >
              New Redemption
            </SatinButton>
          </div>
        </div>
      ) : !selectedMember ? (
        <MemberSearchPanel
          searchQuery={searchQuery}
          setSearchQuery={setSearchQuery}
          searching={searching}
          searchResults={searchResults}
          noMatches={!searching && searchResults.length === 0 && searchedQuery !== '' && searchedQuery === searchQuery.trim()}
          onSelect={m => { setSelectedMember(m); setSearchResults([]); }}
        />
      ) : (
        <>
          <SelectedMemberBanner member={selectedMember} onClear={clearSelectedMember} />

          <CompQuickRedeemBar
            venueId={syncVenueId}
            member={selectedMember}
            onPrintVoucher={(voucher) => printRedemptionVoucher(voucher)}
            onRedeemed={(voucher) => {
              setRedeemedVoucher?.(voucher);
              setSelectedMember((prev) => prev ? { ...prev, comp_balance: voucher.new_balance ?? prev.comp_balance } : prev);
              fetchData?.();
            }}
            onNotify={setToast}
          />

          {memberCompBalance <= 0 && (
            <div className="bg-[#EF4444]/10 border border-[#EF4444]/40 rounded-xl p-3 text-xs text-[#EF4444] font-medium">
              This Member Has $0.00 Available Comp Balance To Redeem.
            </div>
          )}

          <p className="text-xs text-[#BDD0E2] uppercase tracking-wider">Select Redemption Category</p>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {REDEMPTION_CATEGORIES.map(cat => {
              const Icon = cat.icon;
              const selected = redeemCategory === cat.key;
              return (
                <SatinButton
                  key={cat.key}
                  variant="card"
                  pressed={selected}
                  onClick={() => setRedeemCategory(cat.key)}
                  className="p-3.5 text-left flex flex-col items-start"
                >
                  <div className="w-9 h-9 rounded-lg flex items-center justify-center mb-2" style={{ backgroundColor: cat.color + '20' }}>
                    <Icon className="w-5 h-5" style={{ color: cat.color }} />
                  </div>
                  <p className="text-sm font-medium text-white">{cat.label}</p>
                  <p className="text-xs text-[#93A9C0] mt-0.5">{cat.desc}</p>
                </SatinButton>
              );
            })}
          </div>

          {redeemCategory && (
            <div className="space-y-3 bg-[#0A1829] border border-[#445E77] rounded-xl p-4">
              <div className="flex items-center justify-between">
                <label className="text-xs text-[#BDD0E2] uppercase tracking-wider">Redemption Amount</label>
                <button
                  type="button"
                  disabled={memberCompBalance <= 0}
                  onClick={() => setRedeemAmount(memberCompBalance.toFixed(2))}
                  className="text-xs text-[#F2F7FF] hover:underline disabled:opacity-40"
                >
                  Use Full Balance (${memberCompBalance.toFixed(2)})
                </button>
              </div>

              <div className="grid grid-cols-4 gap-2">
                {QUICK_AMOUNTS.map(amt => (
                  <SatinChip
                    key={amt}
                    selected={redeemAmount === String(amt)}
                    disabled={amt > memberCompBalance}
                    onClick={() => setRedeemAmount(String(amt))}
                    className="px-1.5 py-2 text-sm font-semibold justify-center"
                  >
                    ${amt}
                  </SatinChip>
                ))}
              </div>

              <input
                type="number"
                min="0"
                step="0.01"
                value={redeemAmount}
                onChange={e => setRedeemAmount(e.target.value)}
                placeholder="Custom Redemption Amount ($)"
                className="w-full px-4 py-3 bg-[#132A42] border border-[#5A7590] rounded-xl text-white text-center text-lg font-mono"
              />

              {redeemExceedsBalance && (
                <p className="text-xs text-[#EF4444] text-center">
                  Exceeds Available Comp Balance (${memberCompBalance.toFixed(2)})
                </p>
              )}

              {redeemCategory === 'cash_time' && Number.isFinite(parsedRedeemAmt) && parsedRedeemAmt > 0 && timeBillingRate > 0 && (
                <p className="text-xs text-[#F2F7FF] text-center">
                  Credits {formatDurationMinutes(cashTimeMinutes(parsedRedeemAmt, timeBillingRate))} To Prepaid Time At ${timeBillingRate.toFixed(2)}/hr
                </p>
              )}

              {cashTimeUnavailable && (
                <p className="text-xs text-[#EF4444] text-center">
                  Cash Time Needs A Time Billing Rate. Set One In Venue Settings First.
                </p>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  type="text"
                  value={redeemLocation}
                  onChange={e => setRedeemLocation(e.target.value)}
                  placeholder="Location / Counter (Optional)"
                  className="px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-white text-sm placeholder-[#93A9C0]"
                />
                <input
                  type="text"
                  value={redeemNotes}
                  onChange={e => setRedeemNotes(e.target.value)}
                  placeholder="Voucher Notes (Optional)"
                  className="px-3 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-white text-sm placeholder-[#93A9C0]"
                />
              </div>

              <SatinButton
                variant="primary"
                size="lg"
                onClick={() => openPinModal('redeem')}
                disabled={redeemDisabled}
                className="w-full py-3.5 text-base font-semibold flex items-center justify-center gap-2"
              >
                {redeeming ? <Loader2 className="w-5 h-5 animate-spin" /> : <Receipt className="w-5 h-5" />}
                Redeem ${Number.isFinite(parsedRedeemAmt) && parsedRedeemAmt > 0 ? parsedRedeemAmt.toFixed(2) : '0.00'} &amp; Print Voucher
              </SatinButton>
            </div>
          )}
        </>
      )}
    </div>
  );
}
