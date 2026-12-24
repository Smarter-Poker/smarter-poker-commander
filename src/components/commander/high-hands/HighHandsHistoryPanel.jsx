/**
 * High Hands Search/Date Filter Bar & Today's / Previous Hands History Panel (lazy-loaded).
 */
import {
  Search,
  Calendar,
  Star,
  AlertTriangle,
  Camera,
  CheckCircle2,
  DollarSign,
  ShieldCheck,
  Printer,
  Ban,
  Trash2,
} from 'lucide-react';
import { SatinButton } from '../shared/Satin';
import { businessDateKey } from '../../../lib/commander/businessDate';
import { printPromoPayoutSlip } from '../../../lib/commander/promoPayoutSlip';
import {
  PAYOUT_ROLE_REASON,
  formatRankBadge,
  normalizeCardsList,
  w2gThresholdFor,
} from './highHandsShared';
import CardPill from './HighHandsCardPill';

export default function HighHandsHistoryPanel({ ctx }) {
  const {
    searchQuery,
    setSearchQuery,
    selectedDate,
    setSelectedDate,
    todayHands,
    previousHands,
    venueTimeZone,
    fourColorDeck,
    busyId,
    setLightboxPhoto,
    canSupervise,
    handleVerify,
    handlePay,
    canPayOut,
    venueName,
    handleVoid,
    handleDelete,
  } = ctx;

  const renderHandRow = (h, showDate = false) => {
    const hole = normalizeCardsList(h.hand_cards || h.cards);
    const board = normalizeCardsList(h.board_cards);
    const prize = Number(h.prize_amount || 0);
    const needsW2G = prize >= w2gThresholdFor(h.paid_at || h.created_at);
    const isBusy = busyId === h.id;
    const isVoided = String(h.status || '') === 'rejected';

    return (
      <div key={h.id} className="px-4 py-3 flex flex-wrap sm:flex-nowrap items-center gap-3">
        <div className="w-10 h-10 rounded-full bg-[#1054AE]/15 flex items-center justify-center shrink-0">
          <Star className="w-5 h-5 text-[#F2F7FF]" />
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <p className="text-sm font-semibold text-white truncate">
              {h.hand_description || h.notes || formatRankBadge(h.hand_rank) || 'High Hand'}
            </p>
            {needsW2G && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#EF4444]/15 border border-[#EF4444]/40 text-[#EF4444] text-xs font-bold">
                <AlertTriangle className="w-3 h-3" />
                W-2G
              </span>
            )}
            {h.is_paid && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#1054AE]/15 border border-[#1054AE]/40 text-[#F2F7FF] text-xs font-bold">
                Paid
              </span>
            )}
            {isVoided && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#132A42] border border-[#445E77] text-[#9FB3C8] text-xs font-bold">
                Voided
              </span>
            )}
          </div>
          <p className="text-xs text-[#BDD0E2] mt-0.5">
            {h.player_name || h.profiles?.display_name || 'Unknown'}
            {h.table_number ? ` · Table ${h.table_number}` : ''}
            {prize > 0 ? ` · $${prize.toLocaleString()}` : ''}
            {showDate && h.created_at ? ` · ${businessDateKey(new Date(h.created_at), venueTimeZone)}` : ''}
          </p>
          {(hole.length > 0 || board.length > 0) && (
            <div className="flex items-center gap-1.5 flex-wrap mt-1.5">
              {hole.map(c => <CardPill key={`h-${c}`} code={c} fourColor={fourColorDeck} />)}
              {hole.length > 0 && board.length > 0 && (
                <span className="text-xs text-[#93A9C0] mx-0.5">|</span>
              )}
              {board.map(c => <CardPill key={`b-${c}`} code={c} fourColor={fourColorDeck} />)}
            </div>
          )}
          {h.proof_photo_url && (
            <div className="mt-1.5">
              <SatinButton
                variant="ghost"
                size="sm"
                data-testid="hh-row-photo-thumb"
                onClick={() => setLightboxPhoto({
                  url: h.proof_photo_url,
                  title: `Felt Photo Proof - ${h.player_name || 'Player'}`,
                  subtitle: h.hand_description || h.notes || formatRankBadge(h.hand_rank) || 'High Hand',
                })}
                className="min-h-[44px] sm:min-h-[36px] px-2 text-xs inline-flex items-center gap-1.5"
              >
                <img src={h.proof_photo_url} alt="Felt Proof" className="w-7 h-5 object-cover rounded" />
                <Camera className="w-3.5 h-3.5 text-[#F2F7FF]" aria-hidden="true" />
                View Felt Photo
              </SatinButton>
            </div>
          )}
        </div>
        <div className="flex items-center gap-2 shrink-0 flex-wrap">
          {!h.verified_at && !isVoided && canSupervise && (
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={() => handleVerify(h.id)}
              disabled={isBusy}
              className="min-w-[44px] min-h-[44px] px-3 text-[#F2F7FF] text-xs font-semibold flex items-center justify-center gap-1"
              aria-label="Verify High Hand"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span className="hidden sm:inline">Verify</span>
            </SatinButton>
          )}
          {h.verified_at && !h.is_paid && (
            <SatinButton
              variant="primary"
              size="sm"
              onClick={() => handlePay(h)}
              disabled={isBusy || !canPayOut}
              title={canPayOut ? undefined : PAYOUT_ROLE_REASON}
              className="min-w-[44px] min-h-[44px] px-3 text-xs font-semibold flex items-center justify-center gap-1"
              aria-label="Mark Paid"
            >
              <DollarSign className="w-4 h-4" />
              <span>{canPayOut ? 'Mark Paid' : 'Awaiting Payout'}</span>
            </SatinButton>
          )}
          {h.verified_at && h.is_paid && (
            <>
              <span className="inline-flex items-center gap-1 text-xs text-[#F2F7FF] font-semibold px-2.5 py-1 bg-[#1054AE]/10 rounded-full">
                <ShieldCheck className="w-3.5 h-3.5" />
                Verified
              </span>
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={() => printPromoPayoutSlip({
                  venueId: h.venue_id,
                  title: 'High Hand Payout Slip',
                  playerName: h.player_name || h.profiles?.display_name || 'Player',
                  amount: prize,
                  tableNumber: h.table_number,
                  prizeDescription: h.hand_description || h.notes || formatRankBadge(h.hand_rank) || 'High Hand',
                  venueName,
                  referenceId: h.id ? `HH-${h.id}` : '',
                  paidAt: h.paid_at,
                  paidBy: h.metadata?.receipt_paid_by_name,
                  approverMethod: h.metadata?.dual_custody?.authorization_method,
                  verificationToken: h.verification_token || h.metadata?.verification_token || '',
                  verificationUrl: h.verification_url || h.metadata?.verification_url || '',
                  verificationQrDataUrl: h.verification_qr_data_url || '',
                })}
                className="min-h-[44px] px-3 text-xs font-semibold inline-flex items-center gap-1"
              >
                <Printer className="w-3.5 h-3.5" aria-hidden="true" />
                Print Slip
              </SatinButton>
            </>
          )}
          {h.verified_at && !h.is_paid && (
            <SatinButton
              variant="danger"
              size="sm"
              onClick={() => handleVoid(h)}
              disabled={isBusy || !canPayOut}
              title={canPayOut ? undefined : PAYOUT_ROLE_REASON}
              className="min-w-[44px] min-h-[44px] px-3 text-xs font-semibold flex items-center justify-center gap-1"
              aria-label="Void Hand"
            >
              <Ban className="w-4 h-4" />
              <span className="hidden sm:inline">Void Hand</span>
            </SatinButton>
          )}
          {!h.verified_at && !isVoided && !canSupervise && (
            <span className="text-xs text-[#BDD0E2] font-semibold px-2.5 py-1 bg-[#132A42] rounded-full">
              Awaiting Floor Verification
            </span>
          )}
          {!h.verified_at && canPayOut && (
            <SatinButton
              variant="danger"
              size="sm"
              onClick={() => handleDelete(h.id)}
              disabled={isBusy}
              className="min-w-[44px] min-h-[44px] flex items-center justify-center"
              aria-label="Delete High Hand"
            >
              <Trash2 className="w-4 h-4" />
            </SatinButton>
          )}
        </div>
      </div>
    );
  };

  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-4 h-4 text-[#9FB3C8] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            placeholder="Search Player, Hand, Or Table..."
            className="w-full min-h-[44px] pl-9 pr-3 rounded-xl bg-[#0A1829] border border-[#445E77] text-sm text-white placeholder-[#93A9C0] focus:border-[#1054AE] focus:outline-none"
          />
        </div>
        <div className="flex items-center gap-2">
          <Calendar className="w-4 h-4 text-[#9FB3C8]" />
          <input
            type="date"
            value={selectedDate}
            onChange={e => setSelectedDate(e.target.value)}
            aria-label="Filter By Date"
            className="min-h-[44px] px-3 rounded-xl bg-[#0A1829] border border-[#445E77] text-sm text-white focus:border-[#1054AE] focus:outline-none"
          />
          {selectedDate && (
            <SatinButton
              variant="secondary"
              size="sm"
              onClick={() => setSelectedDate('')}
              className="min-h-[44px] px-3 text-xs font-semibold"
            >
              Today
            </SatinButton>
          )}
        </div>
      </div>

      <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl overflow-hidden">
        <div className="px-4 py-3 border-b border-[#445E77] flex items-center justify-between">
          <h3 className="text-sm font-bold text-white">
            {selectedDate ? `Hands On ${selectedDate}` : "Today's Hands"}
          </h3>
          <span className="text-xs text-[#BDD0E2]">{todayHands.length} Recorded</span>
        </div>
        {todayHands.length > 0 ? (
          <div className="divide-y divide-[#445E77]">
            {todayHands.map(h => renderHandRow(h, false))}
          </div>
        ) : (
          <div className="py-8 text-center text-[#93A9C0] text-sm">
            {selectedDate ? 'No Hands Recorded On Selected Date' : 'No Hands Recorded Today'}
          </div>
        )}
      </div>

      {previousHands.length > 0 && (
        <div className="bg-[#0A1829] border border-[#445E77] rounded-2xl overflow-hidden">
          <div className="px-4 py-3 border-b border-[#445E77] flex items-center justify-between">
            <h3 className="text-sm font-bold text-white">Previous Hands</h3>
            <span className="text-xs text-[#BDD0E2]">{previousHands.length} Total</span>
          </div>
          <div className="divide-y divide-[#445E77]">
            {previousHands.slice(0, 30).map(h => renderHandRow(h, true))}
          </div>
        </div>
      )}
    </>
  );
}
