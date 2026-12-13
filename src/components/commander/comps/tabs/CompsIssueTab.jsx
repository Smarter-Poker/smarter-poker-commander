/**
 * Comp System Issue Comp Tab (lazy-loaded via next/dynamic from pages/commander/comps.js).
 */
import dynamic from 'next/dynamic';
import { Check, Printer, X, Loader2, Shield } from 'lucide-react';
import { SatinButton, SatinChip } from '../../shared/Satin';
import {
  COMP_CATEGORIES,
  MEMBERSHIP_DURATIONS,
  QUICK_AMOUNTS,
  TIME_QUICKPICKS,
  formatDurationMinutes,
} from './compsShared';
import { MemberSearchPanel, SelectedMemberBanner } from './CompsSharedWidgets';

const CompQuickRedeemBar = dynamic(() => import('../CompQuickRedeemBar'), { ssr: false });

export default function CompsIssueTab({ ctx }) {
  const {
    awardError,
    setAwardError,
    awarded,
    lastAwardData,
    printCompReceipt,
    resetIssueFlow,
    selectedMember,
    searchQuery,
    setSearchQuery,
    searching,
    searchResults,
    searchedQuery,
    setSelectedMember,
    setSearchResults,
    clearSelectedMember,
    selectedCategory,
    setSelectedCategory,
    compAmount,
    setCompAmount,
    membershipCost,
    setMembershipCost,
    timeMinutes,
    setTimeMinutes,
    membershipPlans,
    timeBillingRate,
    compLocation,
    setCompLocation,
    compNotes,
    setCompNotes,
    openPinModal,
    issueDisabled,
    awarding,
    syncVenueId,
    printRedemptionVoucher,
    setRedeemedVoucher,
    fetchData,
    setToast,
  } = ctx;

  return (
    <div className="space-y-4">
      {awardError && (
        <div className="bg-[#EF4444]/10 border border-[#EF4444]/30 rounded-xl p-3 flex items-center gap-2">
          <X className="w-5 h-5 text-[#EF4444] shrink-0" />
          <p className="text-sm text-[#EF4444] flex-1">{awardError}</p>
          <button onClick={() => setAwardError('')} className="text-[#EF4444] text-xs underline">Dismiss</button>
        </div>
      )}

      {awarded && lastAwardData ? (
        <div className="py-10 text-center bg-[#0A1829] border border-[#445E77] rounded-2xl p-6">
          <div className="w-16 h-16 rounded-full bg-[#1054AE]/20 flex items-center justify-center mx-auto mb-4">
            <Check className="w-9 h-9 text-[#F2F7FF]" />
          </div>
          <h2 className="text-2xl font-bold text-white">Comp Issued</h2>
          <p className="text-[#BDD0E2] mt-2">
            {lastAwardData.isMembership
              ? `${lastAwardData.durationLabel} Free Membership ($${lastAwardData.amount.toFixed(2)}) To ${lastAwardData.memberName}`
              : `$${lastAwardData.amount.toFixed(2)} ${lastAwardData.category} To ${lastAwardData.memberName}`}
          </p>
          {lastAwardData.newExpires && (
            <p className="text-xs text-[#F2F7FF] mt-1">
              Membership Active Through {new Date(lastAwardData.newExpires).toLocaleDateString()}
            </p>
          )}
          <p className="text-xs text-[#F2F7FF] mt-1">PIN Verified And Documented · Authorized By: {lastAwardData.authorizedBy}</p>
          <div className="flex justify-center gap-3 mt-5">
            <SatinButton
              variant="secondary"
              onClick={() => printCompReceipt(lastAwardData)}
              className="px-4 py-2.5 text-sm font-medium flex items-center gap-1.5"
            >
              <Printer className="w-4 h-4" />
              Print Receipt Again
            </SatinButton>
            <SatinButton
              variant="primary"
              onClick={() => resetIssueFlow()}
              className="px-4 py-2.5 text-sm font-medium"
            >
              Issue Another Comp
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

          {!selectedCategory ? (
            <>
              <p className="text-xs text-[#BDD0E2] uppercase tracking-wider">Step 2: Comp Type</p>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {COMP_CATEGORIES.map(cat => {
                  const Icon = cat.icon;
                  return (
                    <SatinButton
                      key={cat.key}
                      variant="card"
                      onClick={() => setSelectedCategory(cat.key)}
                      className="p-4 text-left flex flex-col gap-2 items-start"
                    >
                      <div className="w-10 h-10 rounded-lg flex items-center justify-center" style={{ backgroundColor: cat.color + '20' }}>
                        <Icon className="w-5 h-5" style={{ color: cat.color }} />
                      </div>
                      <div>
                        <p className="text-sm font-medium text-white">{cat.label}</p>
                        <p className="text-[13px] text-[#93A9C0]">{cat.desc}</p>
                      </div>
                    </SatinButton>
                  );
                })}
              </div>
            </>
          ) : (
            <>
              <div className="flex items-center gap-2">
                <p className="text-xs text-[#BDD0E2] uppercase tracking-wider">
                  {selectedCategory === 'free_membership'
                    ? 'Step 3: Duration'
                    : selectedCategory === 'free_time'
                      ? 'Step 3: Free Time'
                      : 'Step 3: Amount'}
                </p>
                <SatinButton
                  variant="secondary"
                  size="sm"
                  onClick={() => { setSelectedCategory(null); setCompAmount(''); setMembershipCost(''); setTimeMinutes(''); }}
                  className="ml-auto text-xs px-2 py-1 flex items-center gap-1"
                  style={{ color: COMP_CATEGORIES.find(c => c.key === selectedCategory)?.color }}
                >
                  {COMP_CATEGORIES.find(c => c.key === selectedCategory)?.label}
                  <X className="w-3 h-3 ml-1 text-[#93A9C0]" />
                </SatinButton>
              </div>

              {selectedCategory === 'free_membership' ? (
                <>
                  <div className="grid grid-cols-3 gap-2">
                    {MEMBERSHIP_DURATIONS.map(dur => (
                      <SatinChip
                        key={dur.key}
                        selected={compAmount === dur.key}
                        onClick={() => {
                          setCompAmount(dur.key);
                          let cost = 0;
                          for (const plan of membershipPlans) {
                            const basePrice = parseFloat(plan[dur.priceField]) || 0;
                            if (basePrice > 0) {
                              cost = basePrice * dur.multiplier;
                              break;
                            }
                          }
                          setMembershipCost(cost > 0 ? cost.toFixed(2) : '0.00');
                        }}
                        className="py-3 text-sm font-semibold justify-center"
                      >
                        {dur.label}
                      </SatinChip>
                    ))}
                  </div>
                  {compAmount && (
                    <div className="w-full px-4 py-3 bg-[#0A1829] border border-[#5A7590] rounded-xl text-center">
                      <p className="text-xs text-[#BDD0E2] mb-1">Membership Value (Club Expense)</p>
                      <span className="text-2xl font-bold text-[#F2F7FF]">${membershipCost || '0.00'}</span>
                    </div>
                  )}
                </>
              ) : selectedCategory === 'free_time' ? (
                <>
                  <div className="grid grid-cols-3 gap-2">
                    {TIME_QUICKPICKS.map(tp => (
                      <SatinChip
                        key={tp.key}
                        selected={timeMinutes === String(tp.minutes)}
                        onClick={() => {
                          setTimeMinutes(String(tp.minutes));
                          const dollarVal = (tp.minutes / 60) * timeBillingRate;
                          setCompAmount(dollarVal.toFixed(2));
                        }}
                        className="py-3 text-sm font-semibold justify-center"
                      >
                        {tp.label}
                      </SatinChip>
                    ))}
                  </div>
                  {timeMinutes && (
                    <div className="w-full px-4 py-3 bg-[#0A1829] border border-[#5A7590] rounded-xl text-center">
                      <p className="text-xs text-[#BDD0E2] mb-1">Comp Value (Based On Time Billing Rate)</p>
                      <span className="text-2xl font-bold text-[#F2F7FF]">${compAmount || '0.00'}</span>
                      <span className="text-sm text-[#93A9C0] ml-2">
                        ({formatDurationMinutes(timeMinutes)} × ${timeBillingRate.toFixed(2)}/hr)
                      </span>
                    </div>
                  )}
                </>
              ) : (
                <>
                  <div className="grid grid-cols-4 gap-2">
                    {QUICK_AMOUNTS.map(amt => (
                      <SatinChip
                        key={amt}
                        selected={compAmount === String(amt)}
                        onClick={() => setCompAmount(String(amt))}
                        className="py-2.5 text-sm font-semibold justify-center"
                      >
                        ${amt}
                      </SatinChip>
                    ))}
                  </div>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={compAmount}
                    onChange={e => setCompAmount(e.target.value)}
                    placeholder="Custom Amount"
                    className="w-full px-4 py-3 bg-[#132A42] border border-[#5A7590] rounded-xl text-[#F2F7FF] placeholder-[#93A9C0] focus:outline-none focus:border-[#1054AE] text-center text-lg"
                  />
                </>
              )}

              {selectedCategory === 'free_food' && (
                <div>
                  <p className="text-xs text-[#EF4444] mb-1 font-semibold">Location (Required)</p>
                  <input
                    type="text"
                    value={compLocation}
                    onChange={e => setCompLocation(e.target.value)}
                    placeholder="E.g., The Bistro, Main Bar, VIP Lounge..."
                    className="w-full px-4 py-2.5 bg-[#132A42] border border-[#EF4444] rounded-xl text-[#F2F7FF] placeholder-[#93A9C0] text-sm focus:outline-none focus:border-[#1054AE]"
                  />
                </div>
              )}

              <div>
                <p className="text-xs text-[#BDD0E2] mb-1">Notes (Optional)</p>
                <input
                  type="text"
                  value={compNotes}
                  onChange={e => setCompNotes(e.target.value)}
                  placeholder="E.g., Birthday Bonus, Table Promotion..."
                  className="w-full px-4 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-[#F2F7FF] placeholder-[#93A9C0] text-sm focus:outline-none focus:border-[#1054AE]"
                />
              </div>

              <SatinButton
                variant="primary"
                size="lg"
                onClick={() => openPinModal('award')}
                disabled={issueDisabled}
                className="w-full py-4 text-base font-semibold flex items-center justify-center gap-2"
              >
                {awarding ? <Loader2 className="w-5 h-5 animate-spin" /> : <Shield className="w-5 h-5" />}
                {selectedCategory === 'free_membership'
                  ? `Issue ${MEMBERSHIP_DURATIONS.find(d => d.key === compAmount)?.label || 'Membership'} ($${membershipCost || '0'}) - Requires PIN`
                  : selectedCategory === 'free_time'
                    ? `Issue ${formatDurationMinutes(timeMinutes)} ($${compAmount || '0.00'}) - Requires PIN`
                    : `Issue $${compAmount || '0'} - Requires PIN`}
              </SatinButton>
            </>
          )}
        </>
      )}
    </div>
  );
}
