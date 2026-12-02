/**
 * Lazy-Loaded Secondary Modals for /commander/cashier
 *
 * Extracted via next/dynamic({ ssr: false }) to drop First-Load JS on
 * /commander/cashier comfortably below its performance budget while
 * preserving exact keyboard, focus, PIN, and #SMARTERDESIGN contracts.
 */
import {
  Lock, Loader2, Delete, QrCode, Search, ChevronDown, Users,
  DollarSign, Banknote, CreditCard, CheckCircle2, AlertTriangle, Printer,
} from 'lucide-react';
import { CASH_TX_PAYMENT_METHOD_OPTIONS } from '../../../lib/commander/paymentMethods';

export function CashierPinKeypad({ pinDigits, pinError, pinVerifying, onDigit, onDelete, onClose }) {
  return (
    <div className="fixed inset-0 bg-black/70 z-[60] flex items-center justify-center" onClick={onClose}>
      <div className="bg-[#0A1829] border border-[#445E77] w-full max-w-xs rounded-2xl p-5" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-2 justify-center mb-3">
          <Lock className="w-4 h-4 text-[#22D3EE]" aria-hidden="true" />
          <span className="text-sm font-bold text-[#F2F7FF]">Enter Employee PIN</span>
        </div>
        <div className="flex justify-center gap-3 mb-3">
          {[0, 1, 2, 3].map((i) => (
            <div
              key={i}
              className={`w-4 h-4 rounded-full border-2 ${i < pinDigits.length ? 'bg-[#0C55C0] border-[#1981EC]' : 'border-[#5A7590]'}`}
            />
          ))}
        </div>
        {pinError && <p className="text-xs text-[#EF4444] text-center mb-2">{pinError}</p>}
        {pinVerifying ? (
          <div className="flex justify-center py-4">
            <Loader2 className="w-5 h-5 text-[#86DAFF] animate-spin" aria-hidden="true" />
          </div>
        ) : (
          <div className="grid grid-cols-3 gap-2">
            {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => onDigit(String(d))}
                className="py-3 rounded-xl bg-[#132A42] text-[#F2F7FF] text-lg font-bold active:bg-[#1B3753]"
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
              onClick={() => onDigit('0')}
              className="py-3 rounded-xl bg-[#132A42] text-[#F2F7FF] text-lg font-bold active:bg-[#1B3753]"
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
        )}
      </div>
    </div>
  );
}

export function CashierPlayerSearchModal({
  searchQuery,
  setSearchQuery,
  searchResults,
  searchLoading,
  searchLoadedOnce,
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
              const trimmed = searchQuery.trim();
              if (e.key === 'Enter' && (trimmed.toUpperCase().startsWith('CMD-') || trimmed.includes('/check-in/'))) {
                e.preventDefault();
                onScanResult(trimmed);
              }
            }}
            placeholder="Search By Name, Phone, Or Scan QR..."
            aria-label="Search By Name Or Phone"
            autoFocus
            className="w-full bg-[#132A42] border border-[#5A7590] rounded-xl pl-10 pr-4 py-3 text-[#F2F7FF] text-base font-medium outline-none focus:border-[#1981EC] placeholder:text-[#7F97B0]"
          />
          {searchLoading && (
            <Loader2 className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#86DAFF] animate-spin" aria-hidden="true" />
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
                  <div className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 ${m._is_staff ? 'bg-[#22D3EE]/20' : 'bg-[#0C55C0]/20'}`}>
                    <span className={`text-sm font-bold ${m._is_staff ? 'text-[#22D3EE]' : 'text-[#86DAFF]'}`}>
                      {(name[0] || '?').toUpperCase()}
                    </span>
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-bold text-[#F2F7FF] truncate">{name || 'Unknown'}</p>
                    <p className="text-xs text-[#BDD0E2]">
                      {m._is_staff && (
                        <span className="text-[#22D3EE] font-semibold">
                          {(m._staff_role || 'Staff').toUpperCase()} •{' '}
                        </span>
                      )}
                      {m.phone || 'No Phone'}
                      {m.membership_tier && ` • ${m.membership_tier.charAt(0).toUpperCase() + m.membership_tier.slice(1)} Member`}
                    </p>
                  </div>
                  <ChevronDown className="w-4 h-4 text-[#BDD0E2] -rotate-90 shrink-0" aria-hidden="true" />
                </button>
              );
            })}
          </div>
        )}

        {searchQuery.length >= 2 && searchResults.length === 0 && !searchLoading && (
          <div className="text-center py-6">
            <p className="text-sm text-[#BDD0E2]">No Players Found For &quot;{searchQuery}&quot;</p>
          </div>
        )}

        {searchResults.length === 0 && !searchQuery && !searchLoading && searchLoadedOnce && (
          <div className="text-center py-6">
            <p className="text-sm text-[#BDD0E2]">No Recent Members Found</p>
          </div>
        )}

        {searchResults.length === 0 && !searchQuery && (searchLoading || !searchLoadedOnce) && (
          <div className="text-center py-6">
            <Loader2 className="w-5 h-5 text-[#86DAFF] animate-spin mx-auto mb-2" aria-hidden="true" />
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
}) {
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
            className="text-xs text-[#86DAFF] ml-auto font-semibold"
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
            className="w-full bg-[#132A42] border border-[#5A7590] rounded-xl pl-10 pr-4 py-3 text-[#F2F7FF] text-lg font-bold outline-none focus:border-[#1981EC] placeholder:text-[#7F97B0]"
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
        {pinSubmitNode}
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
}) {
  const activeTier = selectedTier ? membershipTiers.find((t) => t.tier === selectedTier) : null;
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
              <button type="button" onClick={onLoadHistory} className="text-xs text-[#86DAFF] font-semibold underline">
                History
              </button>
            </div>
            <span className="text-xs text-[#BDD0E2]">
              Current: {selectedPlayer.membership_tier ? selectedPlayer.membership_tier.charAt(0).toUpperCase() + selectedPlayer.membership_tier.slice(1) : 'None'}
            </span>
          </div>
        ) : (
          <div className="mb-4">
            <p className="text-xs text-[#86DAFF] font-semibold mb-2">Select A Player First</p>
            <button
              type="button"
              onClick={onFindPlayer}
              className="w-full bg-[#0C55C0]/15 border border-[#1981EC]/30 text-[#86DAFF] py-3 rounded-xl text-sm font-bold flex items-center justify-center gap-2"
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
                key={t.tier}
                type="button"
                onClick={() => setSelectedTier(t.tier)}
                className={`w-full rounded-xl p-3 flex items-center gap-3 text-left border-2 ${
                  selectedTier === t.tier ? 'border-[#1981EC] bg-[#0C55C0]/10' : 'border-[#445E77] bg-[#132A42]/30'
                }`}
              >
                <div className="w-3 h-3 rounded-full" style={{ backgroundColor: t.color }} />
                <div className="flex-1">
                  <div className="flex items-center justify-between">
                    <p className="text-sm font-bold text-[#F2F7FF]">{t.label}</p>
                    <span className={`text-sm font-bold ${selectedTier === t.tier ? 'text-[#86DAFF]' : 'text-[#BDD0E2]'}`}>
                      {membershipPricingUnavailable ? 'Unavailable' : (t.price > 0 ? formatCurrency(t.price) : 'Free')}
                    </span>
                  </div>
                  <p className="text-xs text-[#BDD0E2]">Expires {expires.toLocaleDateString()}</p>
                </div>
                {selectedTier === t.tier && <CheckCircle2 className="w-5 h-5 text-[#86DAFF]" aria-hidden="true" />}
              </button>
            );
          })}
        </div>

        {activeTier && !membershipPricingUnavailable && activeTier.price > 0 && (
          <div className="rounded-xl p-4 mb-4 flex items-center justify-between bg-[#0C55C0]/10 border border-[#1981EC]/30">
            <span className="text-sm font-semibold text-[#86DAFF]">Total Due</span>
            <span className="text-2xl font-black text-[#86DAFF]">{formatCurrency(activeTier.price)}</span>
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

        {pinSubmitNode}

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
                        {tx.notes} • {formatCurrency(parseFloat(tx.amount) || 0)} • {new Date(tx.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => onVoidTransaction(tx.id, 'membership', {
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
  return (
    <>
      {props.showPlayerSearch && (
        <CashierPlayerSearchModal
          searchQuery={props.searchQuery}
          setSearchQuery={props.setSearchQuery}
          searchResults={props.searchResults}
          searchLoading={props.searchLoading}
          searchLoadedOnce={props.searchLoadedOnce}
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
        />
      )}
      {props.showMembership && (
        <CashierMembershipModal
          selectedPlayer={props.selectedPlayer}
          membershipTiers={props.membershipTiers}
          selectedTier={props.selectedTier}
          setSelectedTier={props.setSelectedTier}
          memberPayMethod={props.memberPayMethod}
          setMemberPayMethod={props.setMemberPayMethod}
          membershipPricingUnavailable={props.membershipPricingUnavailable}
          pricingLoading={props.pricingLoading}
          recentMembershipTxs={props.recentMembershipTxs}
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
        />
      )}
      {props.pinStep && (
        <CashierPinKeypad
          pinDigits={props.pinDigits}
          pinError={props.pinError}
          pinVerifying={props.pinVerifying}
          onDigit={props.onPinDigit}
          onDelete={props.onPinDelete}
          onClose={props.onClosePin}
        />
      )}
    </>
  );
}
