/** Cage Vault drawer, Player Markers: ageing, issue a marker, the ledger and repayments. */
import { Lock, Loader2, DollarSign, Clock, CheckCircle2 } from 'lucide-react';
import { DEFAULT_MARKER_DUAL_SIGNOFF_USD } from '../../../lib/commander/cageVault';
import { formatCurrency } from './cashierUtils';
import { UNCONFIRMED_SAME_NAME, isNameOnlyRecord } from './cageMemberIdentity';
import { getMarkerStatusMeta, PAYMENT_METHODS } from './cageVaultDisplay';

export default function CagePlayerMarkersTab({
  markerFilter, setMarkerFilter, markerPlayerName, setMarkerPlayerName, setMarkerMemberId, markerLimitUsd,
  setMarkerLimitUsd, markerRequestUsd, setMarkerRequestUsd, markerNote, setMarkerNote, markerManagerPin,
  setMarkerManagerPin, issuingMarker, repayMarkerId, setRepayMarkerId, repayAmount, setRepayAmount, repayMethod,
  setRepayMethod, repayNote, setRepayNote, repayingId, repayIdentityConfirmed, setRepayIdentityConfirmed,
  markerAgeing, playerExposure, selectedPlayerOutstandingUsd, liveMarkerEval, visibleMarkers, handleIssueMarker,
  handleRepayMarker,
}) {
  return (
    <div className="space-y-4">
      {/* Ageing Summary Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
        <div className="p-3 rounded-xl bg-[#0A1829] border border-[#1054AE]/40">
          <p className="text-xs font-semibold text-[#BDD0E2]">Current (0-7d)</p>
          <p className="text-sm font-extrabold text-[#F2F7FF] mt-0.5">
            {formatCurrency(markerAgeing.current_0_7d.amountUsd)}
          </p>
          <p className="text-xs text-[#7F97B0]">
            {markerAgeing.current_0_7d.count} Markers
          </p>
        </div>
        <div className="p-3 rounded-xl bg-[#0A1829] border border-[#1054AE]/40">
          <p className="text-xs font-semibold text-[#BDD0E2]">Watch (8-14d)</p>
          <p className="text-sm font-extrabold text-[#F2F7FF] mt-0.5">
            {formatCurrency(markerAgeing.watch_8_14d.amountUsd)}
          </p>
          <p className="text-xs text-[#7F97B0]">
            {markerAgeing.watch_8_14d.count} Markers
          </p>
        </div>
        <div className="p-3 rounded-xl bg-[#0A1829] border border-[#1054AE]/40">
          <p className="text-xs font-semibold text-[#BDD0E2]">Overdue (15-30d)</p>
          <p className="text-sm font-extrabold text-[#F2F7FF] mt-0.5">
            {formatCurrency(markerAgeing.overdue_15_30d.amountUsd)}
          </p>
          <p className="text-xs text-[#7F97B0]">
            {markerAgeing.overdue_15_30d.count} Markers
          </p>
        </div>
        <div className="p-3 rounded-xl bg-[#0A1829] border border-[#DC2626]/50">
          <p className="text-xs font-semibold text-[#BDD0E2]">Delinquent (30d+)</p>
          <p className="text-sm font-extrabold text-[#F87171] mt-0.5">
            {formatCurrency(markerAgeing.delinquent_30d_plus.amountUsd)}
          </p>
          <p className="text-xs text-[#7F97B0]">
            {markerAgeing.delinquent_30d_plus.count} Markers
          </p>
        </div>
      </div>

      {/* Issue New VIP Marker Form */}
      <form
        onSubmit={handleIssueMarker}
        className="bg-[#0A1829] border border-[#445E77] rounded-xl p-4 space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
            Issue VIP Player Marker
          </h3>
          <span className="text-xs text-[#BDD0E2]">
            Total Outstanding:{' '}
            <strong className="text-[#F2F7FF]">
              {formatCurrency(markerAgeing.totalOutstandingUsd)}
            </strong>
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label
              htmlFor="marker-player-name"
              className="block text-xs font-semibold text-[#BDD0E2] mb-1"
            >
              Player Name
            </label>
            <input
              id="marker-player-name"
              type="text"
              value={markerPlayerName}
              onChange={(e) => { setMarkerPlayerName(e.target.value); setMarkerMemberId(''); }}
              placeholder="VIP Player Name"
              className="w-full px-3 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-sm text-[#FFFFFF] placeholder-[#7F97B0] focus:outline-none focus:border-[#1054AE]"
            />
          </div>
          <div>
            <label
              htmlFor="marker-credit-limit"
              className="block text-xs font-semibold text-[#BDD0E2] mb-1"
            >
              Credit Limit ($)
            </label>
            <input
              id="marker-credit-limit"
              type="number"
              min="0"
              step="100"
              value={markerLimitUsd}
              onChange={(e) => setMarkerLimitUsd(e.target.value)}
              placeholder="5000"
              className="w-full px-3 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-sm font-bold text-[#FFFFFF] focus:outline-none focus:border-[#1054AE]"
            />
          </div>
          <div>
            <label
              htmlFor="marker-amount"
              className="block text-xs font-semibold text-[#BDD0E2] mb-1"
            >
              Marker Amount ($)
            </label>
            <input
              id="marker-amount"
              type="number"
              min="0"
              step="50"
              value={markerRequestUsd}
              onChange={(e) => setMarkerRequestUsd(e.target.value)}
              placeholder="1000"
              className="w-full px-3 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-sm font-bold text-[#F2F7FF] focus:outline-none focus:border-[#1054AE]"
            />
          </div>
        </div>

        <div className="p-2.5 rounded-lg bg-[#040D18] border border-[#445E77] flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="text-[#BDD0E2]">
            Current Balance:{' '}
            <strong className="text-[#F2F7FF]">
              {formatCurrency(selectedPlayerOutstandingUsd)}
            </strong>
            {playerExposure.unconfirmedUsd > 0 && (
              <span data-testid="marker-unconfirmed-exposure" className="ml-2 font-semibold text-[#F87171]">
                {UNCONFIRMED_SAME_NAME} {formatCurrency(playerExposure.unconfirmedUsd)}
              </span>
            )}
          </span>
          <span className="text-[#BDD0E2]">
            Available Credit:{' '}
            <strong
              className={
                liveMarkerEval.code === 'CREDIT_LIMIT_EXCEEDED'
                  ? 'text-[#F87171]'
                  : 'text-[#F2F7FF]'
              }
            >
              {formatCurrency(liveMarkerEval.availableCreditUsd)}
            </strong>
          </span>
          {liveMarkerEval.code === 'CREDIT_LIMIT_EXCEEDED' && (
            <span className="font-bold text-[#F87171]">Credit Limit Exceeded</span>
          )}
        </div>

        <div>
          <label
            htmlFor="marker-note"
            className="block text-xs font-semibold text-[#BDD0E2] mb-1"
          >
            Marker Note (Optional)
          </label>
          <input
            id="marker-note"
            type="text"
            value={markerNote}
            onChange={(e) => setMarkerNote(e.target.value)}
            placeholder="Game Stakes Or Approval Reference"
            className="w-full px-3 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-sm text-[#F2F7FF] placeholder-[#7F97B0] focus:outline-none focus:border-[#1054AE]"
          />
        </div>

        {liveMarkerEval.allowed && liveMarkerEval.requiresManagerPin && (
          <div className="p-3 rounded-xl bg-[#2A0A0A] border border-[#DC2626]/60 space-y-2">
            <div className="flex items-center gap-2 text-xs font-bold text-[#F87171]">
              <Lock className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>
                Manager PIN Required For Markers{' '}
                {formatCurrency(DEFAULT_MARKER_DUAL_SIGNOFF_USD)} Or More
              </span>
            </div>
            <input
              type="password"
              inputMode="numeric"
              maxLength={8}
              aria-label="Manager PIN For VIP Marker Issuance"
              value={markerManagerPin}
              onChange={(e) => setMarkerManagerPin(e.target.value.replace(/\D/g, ''))}
              placeholder="Enter Manager PIN"
              className="w-full px-3 py-2 rounded-lg bg-[#040D18] border border-[#DC2626]/60 text-sm font-bold text-[#FFFFFF] tracking-widest focus:outline-none focus:border-[#1054AE]"
            />
          </div>
        )}

        <button
          type="submit"
          disabled={issuingMarker || !liveMarkerEval.allowed}
          className="w-full py-3 rounded-xl bg-[#0C55C0] hover:bg-[#1054AE] text-[#FFFFFF] text-sm font-bold flex items-center justify-center gap-2 disabled:opacity-45"
        >
          {issuingMarker ? (
            <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
          ) : (
            <DollarSign className="w-4 h-4" aria-hidden="true" />
          )}
          {issuingMarker ? 'Issuing Marker...' : 'Issue VIP Marker'}
        </button>
      </form>

      {/* Marker Ledger List */}
      <div className="bg-[#0A1829] border border-[#445E77] rounded-xl p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-bold uppercase tracking-wider text-[#F2F7FF]">
            Player Marker Ledger ({visibleMarkers.length})
          </h3>
          <div className="flex items-center gap-1.5">
            {[
              { key: 'active', label: 'Active' },
              { key: 'paid', label: 'Paid' },
              { key: 'all', label: 'All' },
            ].map((tab) => (
              <button
                key={tab.key}
                type="button"
                onClick={() => setMarkerFilter(tab.key)}
                className={`px-2.5 py-1 rounded-lg text-xs font-bold border ${
                  markerFilter === tab.key
                    ? 'bg-[#0C55C0] border-[#1054AE] text-[#FFFFFF]'
                    : 'bg-[#132A42] border-[#445E77] text-[#BDD0E2]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        {visibleMarkers.length === 0 ? (
          <p className="text-xs text-[#7F97B0] py-4 text-center">
            No Player Markers Match This Filter
          </p>
        ) : (
          <div className="space-y-2.5">
            {visibleMarkers.map((m) => {
              const badge = getMarkerStatusMeta(m.status);
              const isActive = String(m.status || 'active').toLowerCase() !== 'paid';
              const isRepayOpen = repayMarkerId === m.id;
              return (
                <div
                  key={m.id}
                  className="p-3 rounded-xl bg-[#040D18] border border-[#445E77]/75 space-y-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-sm font-bold text-[#F2F7FF] truncate">
                        {m.player_name}
                      </span>
                      {isNameOnlyRecord(m) && (
                        <span data-testid="marker-name-only" className="text-xs font-semibold text-[#F87171]">
                          {UNCONFIRMED_SAME_NAME}
                        </span>
                      )}
                      <span className="text-xs font-mono px-1.5 py-0.5 rounded bg-[#132A42] text-[#F2F7FF]">
                        {m.marker_number || 'MRK'}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-xs font-bold ${badge.classes}`}
                      >
                        {badge.label}
                      </span>
                    </div>
                    <span className="text-xs text-[#7F97B0] inline-flex items-center gap-1">
                      <Clock className="w-3 h-3" aria-hidden="true" />
                      {m.business_date || ''}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#BDD0E2]">
                    <div className="flex flex-wrap items-center gap-3">
                      <span>
                        Issued:{' '}
                        <strong className="text-[#F2F7FF]">
                          {formatCurrency(m.amount_usd)}
                        </strong>
                      </span>
                      <span>
                        Repaid:{' '}
                        <strong className="text-[#F2F7FF]">
                          {formatCurrency(m.repaid_usd || 0)}
                        </strong>
                      </span>
                      <span>
                        Remaining:{' '}
                        <strong className="text-[#F2F7FF]">
                          {formatCurrency(m.remaining_usd || 0)}
                        </strong>
                      </span>
                    </div>

                    {isActive && (
                      <button
                        type="button"
                        onClick={() => {
                          if (isRepayOpen) {
                            setRepayMarkerId('');
                          } else {
                            setRepayMarkerId(m.id);
                            setRepayAmount(String(m.remaining_usd || ''));
                            setRepayMethod('cash');
                            setRepayNote('');
                          }
                        }}
                        className="px-2.5 py-1 rounded-lg bg-[#0C55C0] hover:bg-[#1054AE] text-[#FFFFFF] text-xs font-bold"
                      >
                        {isRepayOpen ? 'Close Repayment' : 'Record Repayment'}
                      </button>
                    )}
                  </div>

                  {m.manager_pin_verified && (
                    <p className="text-xs text-[#F2F7FF] font-semibold">
                      Manager Co-Sign: {m.manager_pin_actor || 'Verified'}
                    </p>
                  )}

                  {isRepayOpen && isActive && (
                    <div className="pt-2 mt-2 border-t border-[#445E77]/60 space-y-2.5">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <input
                          type="number"
                          min="0.01"
                          step="0.01"
                          max={Number(m.remaining_usd || 0)}
                          aria-label="Marker Repayment Amount"
                          value={repayAmount}
                          onChange={(e) => setRepayAmount(e.target.value)}
                          placeholder="Repayment Amount ($)"
                          className="px-3 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-sm font-bold text-[#FFFFFF] focus:outline-none focus:border-[#1054AE]"
                        />
                        <div className="grid grid-cols-4 gap-1">
                          {PAYMENT_METHODS.map((pm) => (
                            <button
                              key={pm.key}
                              type="button"
                              onClick={() => setRepayMethod(pm.key)}
                              className={`py-2 rounded-lg text-xs font-bold border ${
                                repayMethod === pm.key
                                  ? 'bg-[#0C55C0] border-[#1054AE] text-[#FFFFFF]'
                                  : 'bg-[#132A42] border-[#445E77] text-[#BDD0E2]'
                              }`}
                            >
                              {pm.label}
                            </button>
                          ))}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          type="text"
                          aria-label="Repayment Note"
                          value={repayNote}
                          onChange={(e) => setRepayNote(e.target.value)}
                          placeholder="Repayment Note (Optional)"
                          className="flex-1 min-w-[160px] px-3 py-2 rounded-lg bg-[#132A42] border border-[#445E77] text-xs text-[#F2F7FF] placeholder-[#7F97B0] focus:outline-none focus:border-[#1054AE]"
                        />
                        {isNameOnlyRecord(m) && (
                          <label className="flex items-center gap-2 min-h-[44px] text-xs font-semibold text-[#F87171]">
                            <input
                              type="checkbox"
                              checked={repayIdentityConfirmed}
                              onChange={(e) => setRepayIdentityConfirmed(e.target.checked)}
                            />
                            I Confirmed This Player&apos;s Identity
                          </label>
                        )}
                        <button
                          type="button"
                          disabled={repayingId === m.id || (isNameOnlyRecord(m) && !repayIdentityConfirmed)}
                          onClick={() => handleRepayMarker(m)}
                          className="px-3.5 py-2 rounded-lg bg-[#0C55C0] text-[#FFFFFF] text-xs font-bold flex items-center gap-1.5 disabled:opacity-50"
                        >
                          {repayingId === m.id ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                          ) : (
                            <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                          )}
                          Confirm Payment
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
