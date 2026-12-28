/**
 * High Hands Live Interval Countdown & Current Leader Hero Board (lazy-loaded).
 */
import { Clock, Trophy, RotateCcw, Crown, AlertTriangle, Loader2, Tv, ShieldCheck } from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import { reasonFor } from '../../../lib/commander/promotionRoles';
import { PAYOUT_ROLE_REASON, formatRankBadge, w2gThresholdFor } from './highHandsShared';
import CardPill from './HighHandsCardPill';

export default function HighHandsLiveBoard({ ctx }) {
  const {
    activePromo,
    countdown,
    activePrizePool,
    currentRollover,
    currentHigh,
    periodWinner,
    handleClosePeriodAward,
    periodBusy,
    canPayOut,
    handleRolloverPeriod,
    periodState,
    currentHole,
    currentBoard,
    fourColorDeck,
    handleBlastCurrentHighToTvs,
    handleDualVerifyJackpot,
    publishingTv,
    canPublishTv,
    canSupervise,
    busyId,
  } = ctx;

  return (
    <>
      {activePromo && (
        <div className="bg-[#0A1829] border border-[#2A4560] rounded-2xl p-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className={`w-12 h-12 rounded-xl flex items-center justify-center border ${
                countdown?.urgent
                  ? 'bg-[#EF4444]/15 border-[#EF4444]/40 text-[#EF4444]'
                  : 'bg-[#1054AE]/15 border-[#1054AE]/40 text-[#F2F7FF]'
              }`}>
                <Clock className="w-6 h-6" />
              </div>
              <div>
                <p className="text-xs text-[#9FB3C8] uppercase tracking-wider font-semibold">
                  {activePromo.name || 'Active High-Hand Interval'}
                </p>
                <div className="flex items-center gap-3 flex-wrap mt-0.5">
                  <span className={`text-2xl font-extrabold font-mono ${
                    countdown?.urgent ? 'text-[#EF4444]' : 'text-[#F2F7FF]'
                  }`}>
                    {countdown ? countdown.display : '--:--'}
                  </span>
                  <span className="text-xs px-2.5 py-1 rounded-full bg-[#1054AE]/15 border border-[#1054AE]/30 text-[#F2F7FF] font-bold">
                    Pool: ${activePrizePool.toLocaleString()}
                    {currentRollover > 0 ? ` (+$${currentRollover.toLocaleString()} Rollover)` : ''}
                  </span>
                  {activePromo.qualifying_hands && (
                    <span className="text-xs px-2.5 py-1 rounded-full bg-[#132A42] border border-[#445E77] text-[#BDD0E2] font-semibold">
                      Min: {Array.isArray(activePromo.qualifying_hands) ? activePromo.qualifying_hands.join(', ') : activePromo.qualifying_hands}
                    </span>
                  )}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              {(currentHigh || periodWinner) && (
                <SatinButton
                  variant="primary"
                  size="sm"
                  onClick={handleClosePeriodAward}
                  disabled={periodBusy || !canPayOut}
                  title={canPayOut ? undefined : PAYOUT_ROLE_REASON}
                  className="min-h-[44px] px-3.5 text-xs font-bold flex items-center gap-1.5"
                >
                  <Trophy className="w-4 h-4" />
                  {periodWinner ? 'Close Period (Winner Already Paid)' : 'Close Period And Award Winner'}
                </SatinButton>
              )}
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={handleRolloverPeriod}
                disabled={periodBusy || !canPayOut}
                title={canPayOut ? undefined : PAYOUT_ROLE_REASON}
                className="min-h-[44px] px-3.5 text-[#F2F7FF] text-xs font-bold flex items-center gap-1.5"
              >
                <RotateCcw className="w-4 h-4" />
                No Qualifier - Rollover Prize
              </SatinButton>
            </div>
          </div>
          {!canPayOut && (
            <p className="mt-3 text-xs text-[#BDD0E2]">
              Paying A Winner, Closing The Period And Rolling The Prize Over Need An Owner Or Manager.
            </p>
          )}
          {periodState && periodState.state !== 'running' && (
            <p role="status" data-testid="hh-period-ended" className="mt-3 text-sm font-semibold text-[#FCA5A5]">
              {periodState.state === 'ready_to_award'
                ? `Period Ended: Ready To Award. ${periodState.winner?.player_name || 'The Leader'} Leads. Nothing Is Paid Until Someone Awards The Winner.`
                : periodState.state === 'ready_to_close'
                  ? 'Period Ended. The Winner Was Already Paid; Close The Period To Start The Next One.'
                  : 'Period Ended With No Verified Hand. Roll The Prize Over Or Verify A Hand.'}
            </p>
          )}
        </div>
      )}

      {/* Current Leader Hero Card */}
      <div className="bg-gradient-to-br from-[#1054AE]/20 to-[#0C55C0]/10 border border-[#1054AE]/40 rounded-2xl p-5 text-center">
        <Crown className="w-8 h-8 text-[#F2F7FF] mx-auto mb-2" />
        <p className="text-xs text-[#BDD0E2] uppercase tracking-wider font-semibold mb-1">
          Current High Hand
        </p>
        {currentHigh ? (
          <>
            <p className="text-2xl font-bold text-white">
              {currentHigh.hand_description || currentHigh.notes || formatRankBadge(currentHigh.hand_rank)}
            </p>
            <p className="text-sm text-[#F2F7FF] font-semibold mt-1">
              {currentHigh.player_name || currentHigh.profiles?.display_name || 'Unknown'}
              {currentHigh.table_number ? ` · Table ${currentHigh.table_number}` : ''}
              {Number(currentHigh.prize_amount || 0) > 0 ? ` · $${Number(currentHigh.prize_amount).toLocaleString()}` : ''}
            </p>
            {(currentHole.length > 0 || currentBoard.length > 0) && (
              <div className="flex items-center justify-center gap-1.5 flex-wrap mt-3">
                {currentHole.map(c => <CardPill key={`ch-${c}`} code={c} fourColor={fourColorDeck} />)}
                {currentHole.length > 0 && currentBoard.length > 0 && (
                  <span className="text-xs text-[#9FB3C8] mx-1">|</span>
                )}
                {currentBoard.map(c => <CardPill key={`cb-${c}`} code={c} fourColor={fourColorDeck} />)}
              </div>
            )}
            {Number(currentHigh.prize_amount || 0) >= w2gThresholdFor() && (
              <div className="mt-2 inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#EF4444]/15 border border-[#EF4444]/40 text-[#EF4444] text-xs font-bold">
                <AlertTriangle className="w-3.5 h-3.5" />
                W-2G Tax Reporting Required (${w2gThresholdFor().toLocaleString()}+)
              </div>
            )}
            <div className="mt-3 flex justify-center gap-2 flex-wrap">
              <SatinButton
                variant="primary"
                size="sm"
                onClick={handleBlastCurrentHighToTvs}
                disabled={publishingTv || !canPublishTv}
                title={canPublishTv ? undefined : reasonFor('highhand.tv_publish')}
                className="min-h-[44px] sm:min-h-[40px] px-4 py-2 text-xs font-bold inline-flex items-center gap-1.5"
              >
                {publishingTv ? <Loader2 className="w-4 h-4 animate-spin" /> : <Tv className="w-4 h-4 text-[#F2F7FF]" />}
                1-Tap Publish To All TVs
              </SatinButton>
              {handleDualVerifyJackpot && (
                <SatinButton
                  variant="secondary"
                  size="sm"
                  data-testid="live-board-dual-verify-btn"
                  onClick={() => handleDualVerifyJackpot(currentHigh)}
                  disabled={busyId === currentHigh.id || !canSupervise}
                  title={canSupervise ? undefined : reasonFor('highhand.edit')}
                  className="min-h-[44px] sm:min-h-[40px] px-4 py-2 text-xs font-bold inline-flex items-center gap-1.5"
                >
                  {busyId === currentHigh.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4 text-[#F2F7FF]" aria-hidden="true" />}
                  {currentHigh.dual_verified_at ? 'Dual-Verified On TVs' : 'Dual-Verify & Celebrate On TVs'}
                </SatinButton>
              )}
            </div>
          </>
        ) : (
          <p className="text-lg text-[#93A9C0]">No Qualifying Hands Today</p>
        )}
      </div>
    </>
  );
}
