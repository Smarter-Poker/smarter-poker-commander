/**
 * Record High Hand Modal with 1-Tap Seated-Player Picker, Visual 52-Card Picker,
 * Felt Photo Proof, and 1-Tap Publish To All TVs (lazy-loaded SatinDialog).
 */
import { AlertTriangle, Info, Loader2, Trophy, Tv, X } from 'lucide-react';
import { SatinButton, SatinChip, SatinDialog } from '../shared/Satin';
import { reasonFor } from '../../../lib/commander/promotionRoles';
import VisualFiveCardPicker from '../promotions/VisualFiveCardPicker';
import FeltPhotoPickerField from '../promotions/FeltPhotoPickerField';
import SeatedPlayersPicker from './SeatedPlayersPicker';
import CardPill, { CARD_SUITS } from './HighHandsCardPill';
import { CARD_RANKS, HAND_RANKS, displayHandRank, getSuitColor } from './highHandsShared';

export default function HighHandsPayoutModal({ ctx }) {
  const {
    showForm,
    closeForm,
    venueId,
    form,
    setForm,
    canSupervise,
    pickerMode,
    setPickerMode,
    fiveCards,
    setFiveCards,
    fourColorDeck,
    setFourColorDeck,
    submitting,
    pickTarget,
    setPickTarget,
    holeCards,
    setHoleCards,
    boardCards,
    setBoardCards,
    requireBothHole,
    setRequireBothHole,
    evaluatedHand,
    pickedSet,
    handlePickCard,
    message,
    handleSubmit,
    publishingTv,
    handlePublishToAllTvs,
    canPublishTv,
    handleSelectSeatedPlayer,
  } = ctx;

  return (
    <SatinDialog
      id="high-hands-record-modal"
      open={Boolean(showForm)}
      onDismiss={submitting ? undefined : closeForm}
      disableEscape={submitting}
      labelledBy="high-hands-record-modal-title"
      sheetClassName="w-full sm:max-w-2xl max-h-[92vh] overflow-y-auto"
    >
      <div className="px-5 py-4 border-b border-[#445E77] flex items-center justify-between sticky top-0 bg-[#0A1829] z-10">
        <h2 id="high-hands-record-modal-title" className="text-lg font-bold text-white">Record High Hand</h2>
        <SatinButton
          variant="ghost"
          size="sm"
          onClick={closeForm}
          disabled={submitting}
          className="min-w-[44px] min-h-[44px] flex items-center justify-center"
          aria-label="Close Modal"
        >
          <X className="w-5 h-5 text-[#BDD0E2]" />
        </SatinButton>
      </div>

      <div className="p-5 space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="sm:col-span-1">
            <label className="text-xs font-semibold text-[#BDD0E2] mb-1.5 block">Player Name *</label>
            <input
              type="text"
              value={form.player_name}
              onChange={e => setForm({
                ...form,
                player_name: e.target.value,
                member_id: null,
                player_id: null,
                selected_seat_number: null,
                selected_excluded: false,
                selected_unlinked: false,
              })}
              className="w-full min-h-[44px] px-3.5 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-sm text-white focus:border-[#1054AE] focus:outline-none"
              placeholder="Player Name"
            />
          </div>
          <div>
            <label className="text-xs font-semibold text-[#BDD0E2] mb-1.5 block">Table #</label>
            <input
              type="number"
              value={form.table_number}
              onChange={e => setForm((prev) => ({
                ...prev,
                table_number: e.target.value,
                ...(prev.selected_seat_number !== null
                  ? { player_name: '', member_id: null, player_id: null }
                  : {}),
                selected_seat_number: null,
                selected_excluded: false,
                selected_unlinked: false,
              }))}
              className="w-full min-h-[44px] px-3.5 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-sm text-white focus:border-[#1054AE] focus:outline-none"
              placeholder="Table"
            />
          </div>
          <div>
            <label className="text-xs font-semibold text-[#BDD0E2] mb-1.5 block">Prize $</label>
            <input
              type="number"
              step="0.01"
              value={form.prize_amount}
              onChange={e => setForm({ ...form, prize_amount: e.target.value })}
              disabled={!canSupervise}
              title={canSupervise ? undefined : 'The Floor Sets The Prize'}
              className="w-full min-h-[44px] px-3.5 py-2.5 bg-[#132A42] border border-[#5A7590] rounded-xl text-sm text-white focus:border-[#1054AE] focus:outline-none disabled:opacity-50"
              placeholder="0.00"
            />
          </div>
        </div>

        <SeatedPlayersPicker
          venueId={venueId}
          tableNumber={form.table_number}
          selectedSeatNumber={form.selected_seat_number}
          onSelectPlayer={handleSelectSeatedPlayer}
          disabled={submitting}
        />

        {form.selected_excluded && (
          <div
            role="alert"
            data-testid="seated-player-excluded-badge"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#EF4444]/15 border border-[#EF4444]/45 text-xs font-bold text-[#FCA5A5]"
          >
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            Self-Excluded - Ineligible
          </div>
        )}
        {!form.selected_excluded && form.selected_unlinked && (
          <div
            data-testid="seated-player-unlinked-badge"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-semibold text-[#BDD0E2]"
          >
            <Info className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            Unlinked Member
          </div>
        )}

        <div className="flex items-center gap-2">
          <SatinChip
            selected={pickerMode === 'five_card'}
            onClick={() => setPickerMode('five_card')}
            className="flex-1 min-h-[44px] sm:min-h-[40px] px-3 py-2 text-xs font-bold justify-center"
          >
            5-Card Quick Verification
          </SatinChip>
          <SatinChip
            selected={pickerMode === 'holdem_7'}
            onClick={() => setPickerMode('holdem_7')}
            className="flex-1 min-h-[44px] sm:min-h-[40px] px-3 py-2 text-xs font-bold justify-center"
          >
            Hold&apos;em Hole + Board (7 Cards)
          </SatinChip>
        </div>

        {pickerMode === 'five_card' ? (
          <VisualFiveCardPicker
            value={fiveCards}
            onChange={(nextCards) => setFiveCards(nextCards)}
            fourColor={fourColorDeck}
            onToggleFourColor={setFourColorDeck}
            disabled={submitting}
          />
        ) : (
          <div className="bg-[#040D18] border border-[#2A4560] rounded-xl p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <SatinChip
                  selected={pickTarget === 'hole'}
                  onClick={() => setPickTarget('hole')}
                  className="min-h-[44px] sm:min-h-[38px] px-3 text-xs font-bold"
                >
                  Hole Cards ({holeCards.length}/2)
                </SatinChip>
                <SatinChip
                  selected={pickTarget === 'board'}
                  onClick={() => setPickTarget('board')}
                  className="min-h-[44px] sm:min-h-[38px] px-3 text-xs font-bold"
                >
                  Board Cards ({boardCards.length}/5)
                </SatinChip>
              </div>
              <div className="flex items-center gap-3 text-xs text-[#BDD0E2]">
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={requireBothHole}
                    onChange={e => setRequireBothHole(e.target.checked)}
                    className="w-4 h-4 rounded"
                  />
                  Both Hole Play
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={fourColorDeck}
                    onChange={e => setFourColorDeck(e.target.checked)}
                    className="w-4 h-4 rounded"
                  />
                  4-Color
                </label>
                {(holeCards.length > 0 || boardCards.length > 0) && (
                  <button
                    type="button"
                    onClick={() => { setHoleCards([]); setBoardCards([]); setPickTarget('hole'); }}
                    className="text-xs text-[#EF4444] font-semibold"
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 min-h-[32px] p-2 rounded-lg bg-[#0A1829] border border-[#2A4560]">
              <span className="text-xs text-[#9FB3C8] font-semibold">Hole:</span>
              {holeCards.length > 0 ? holeCards.map(c => (
                <CardPill key={c} code={c} fourColor={fourColorDeck} onRemove={() => setHoleCards(prev => prev.filter(x => x !== c))} />
              )) : <span className="text-xs text-[#93A9C0]">Pick 2</span>}
              <span className="text-xs text-[#445E77] mx-1">|</span>
              <span className="text-xs text-[#9FB3C8] font-semibold">Board:</span>
              {boardCards.length > 0 ? boardCards.map(c => (
                <CardPill key={c} code={c} fourColor={fourColorDeck} onRemove={() => setBoardCards(prev => prev.filter(x => x !== c))} />
              )) : <span className="text-xs text-[#93A9C0]">Pick 3-5</span>}
            </div>

            {evaluatedHand && (
              <div className="px-3 py-2 rounded-lg bg-[#1054AE]/15 border border-[#1054AE]/40 flex items-center justify-between gap-2">
                <div>
                  <p className="text-xs text-[#F2F7FF] font-bold uppercase tracking-wider">Auto-Evaluated Hand</p>
                  <p className="text-sm font-bold text-white">
                    {displayHandRank(evaluatedHand.rankName)} - {evaluatedHand.description}
                  </p>
                </div>
                <span className="text-xs font-mono text-[#F2F7FF] font-bold">Score {evaluatedHand.exactScore}</span>
              </div>
            )}

            <div className="space-y-1.5 overflow-x-auto">
              {CARD_SUITS.map(({ code: suitCode, label: suitLabel, Icon: SuitIcon }) => {
                const suitColor = getSuitColor(suitCode, fourColorDeck);
                return (
                  <div key={suitCode} className="min-w-[460px]" style={{ display: 'grid', gridTemplateColumns: 'repeat(13, minmax(0, 1fr))', gap: 4 }}>
                    {CARD_RANKS.map(rankObj => {
                      const cardCode = `${rankObj.code}${suitCode}`;
                      const isPicked = pickedSet.has(cardCode);
                      const displayRank = rankObj.code === 'T' ? '10' : rankObj.code;
                      return (
                        <SatinButton
                          key={cardCode}
                          variant={isPicked ? 'ghost' : 'secondary'}
                          size="sm"
                          disabled={isPicked}
                          onClick={() => handlePickCard(cardCode)}
                          aria-label={`${rankObj.name} Of ${suitLabel}`}
                          className={`h-11 sm:h-9 px-0 py-0 text-xs font-bold font-mono flex flex-col items-center justify-center leading-none ${isPicked ? 'opacity-25 cursor-not-allowed' : ''}`}
                          style={{ color: suitColor }}
                        >
                          <span>{displayRank}</span>
                          <SuitIcon className="w-2.5 h-2.5 mt-0.5" style={{ color: suitColor }} />
                        </SatinButton>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        <div>
          <label className="text-xs font-semibold text-[#BDD0E2] mb-1.5 block">
            Hand Rank *{evaluatedHand ? ' (Set From The Cards Picked)' : ''}
          </label>
          <div className="grid grid-cols-3 gap-2">
            {HAND_RANKS.map(rank => (
              <SatinChip
                key={rank}
                selected={form.hand_rank === rank}
                onClick={() => setForm({ ...form, hand_rank: rank })}
                disabled={Boolean(evaluatedHand)}
                className="min-h-[44px] px-1.5 py-2 text-xs font-semibold justify-center disabled:cursor-not-allowed"
              >
                {displayHandRank(rank)}
              </SatinChip>
            ))}
          </div>
        </div>

        <div>
          <label className="text-xs font-semibold text-[#BDD0E2] mb-1.5 block">Description (Cards)</label>
          <input
            type="text"
            value={form.hand_description}
            onChange={e => setForm({ ...form, hand_description: e.target.value })}
            className="w-full min-h-[44px] px-4 py-3 bg-[#132A42] border border-[#5A7590] rounded-xl text-sm text-white focus:border-[#1054AE] focus:outline-none"
            placeholder="E.g., Aces Full Of Kings, Quad Jacks"
          />
        </div>

        <FeltPhotoPickerField
          value={form.photo_data_url}
          onChange={(url) => setForm((prev) => ({ ...prev, photo_data_url: url }))}
          disabled={submitting}
        />

        {!canSupervise && (
          <p className="text-xs text-[#BDD0E2] p-3 rounded-xl bg-[#132A42] border border-[#445E77]">
            This Hand Is Sent To The Floor To Verify And Set The Prize.
          </p>
        )}
        <label className={`flex items-center gap-3 p-3 rounded-xl bg-[#132A42] border border-[#445E77] cursor-pointer ${canSupervise ? '' : 'hidden'}`}>
          <input
            type="checkbox"
            checked={form.auto_verify}
            onChange={e => setForm({ ...form, auto_verify: e.target.checked })}
            className="w-5 h-5 rounded"
          />
          <div>
            <p className="text-sm font-semibold text-white">Auto-Verify This Hand</p>
            <p className="text-xs text-[#BDD0E2]">
              Immediately Qualify For Current Leader Board And TV Display
            </p>
          </div>
        </label>

        {message?.type === 'error' && (
          <p role="alert" className="px-4 py-2.5 rounded-xl text-sm font-medium border bg-[#EF4444]/15 border-[#EF4444]/40 text-[#EF4444]">
            {message.text}
          </p>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <SatinButton
            variant="secondary"
            size="lg"
            onClick={handleSubmit}
            disabled={submitting || form.selected_excluded || !form.player_name.trim() || (!form.hand_rank && !evaluatedHand)}
            className="w-full min-h-[48px] py-3.5 px-4 font-bold text-sm flex items-center justify-center gap-2"
          >
            {submitting && !publishingTv ? <Loader2 className="w-5 h-5 animate-spin" /> : <Trophy className="w-5 h-5 text-[#F2F7FF]" />}
            Record High Hand
          </SatinButton>
          <SatinButton
            variant="primary"
            size="lg"
            onClick={handlePublishToAllTvs}
            disabled={!canPublishTv || submitting || form.selected_excluded || !form.player_name.trim() || (!form.hand_rank && !evaluatedHand)}
            title={canPublishTv ? undefined : reasonFor('highhand.tv_publish')}
            className="w-full min-h-[48px] py-3.5 px-4 font-bold text-sm flex items-center justify-center gap-2"
          >
            {publishingTv ? <Loader2 className="w-5 h-5 animate-spin" /> : <Tv className="w-5 h-5" />}
            1-Tap Publish To All TVs
          </SatinButton>
        </div>
      </div>
    </SatinDialog>
  );
}
