/**
 * Record High Hand Modal (extracted from pages/commander/promotions.js).
 * Supports felt photo proof upload/URL, request-level idempotency, and
 * 1-tap Seated-Player Picker with live self-exclusion eligibility check (Phase 4 Item #21).
 */
import { useEffect, useState } from 'react';
import { AlertTriangle, DollarSign, Info, Loader2, Trophy, X } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, readJson } from '../../../lib/commander/apiShape';
import { makeIdempotencyKey } from '../../../lib/commander/promoPayoutSlip';
import { canDo, reasonFor } from '../../../lib/commander/promotionRoles';
import { SatinButton, SatinDialog } from '../shared/Satin';
import FeltPhotoPickerField from './FeltPhotoPickerField';
import SeatedPlayersPicker from '../high-hands/SeatedPlayersPicker';
import { HAND_RANKS, extractError } from './tabs/promotionsShared';

export default function RecordHighHandModal({ isOpen, onClose, onSubmit, onError, venueId, staff, promotionId = null }) {
  const canSetPrize = canDo(staff, 'highhand.prize');
  const canAutoVerify = canDo(staff, 'highhand.auto_verify');

  const [formData, setFormData] = useState({
    player_name: '',
    member_id: null,
    player_id: null,
    selected_seat_number: null,
    selected_excluded: false,
    selected_unlinked: false,
    hand_description: '',
    hand_rank: 8,
    table_number: '',
    prize_amount: canSetPrize ? '500' : '',
    auto_verify: canAutoVerify,
    photo_data_url: '',
  });
  const [submitting, setSubmitting] = useState(false);
  const [errorText, setErrorText] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    setFormData((prev) => ({
      ...prev,
      prize_amount: canSetPrize ? (prev.prize_amount === '' ? '500' : prev.prize_amount) : '',
      auto_verify: canAutoVerify ? prev.auto_verify : false,
    }));
  }, [isOpen, canSetPrize, canAutoVerify]);

  function handleSelectSeatedPlayer(player) {
    setErrorText('');
    setFormData((prev) => ({
      ...prev,
      player_name: player.display_name || '',
      member_id: player.member_id || player.id || null,
      player_id: player.user_id || null,
      selected_seat_number: player.seat_number ?? null,
      selected_excluded: Boolean(player.excluded),
      selected_unlinked: !player.linked,
    }));
  }

  async function handleSubmit() {
    if (!formData.player_name.trim() || !formData.hand_description.trim() || formData.selected_excluded) return;
    setSubmitting(true);
    setErrorText('');
    try {
      const parsedPrize = canSetPrize && formData.prize_amount !== '' && formData.prize_amount !== null
        ? Number(formData.prize_amount)
        : null;
      const res = await commanderFetch('/api/commander/high-hands', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': makeIdempotencyKey(),
        },
        body: JSON.stringify({
          venue_id: venueId,
          promotion_id: promotionId || null,
          player_name: formData.player_name.trim(),
          member_id: formData.member_id || null,
          player_id: formData.player_id || null,
          hand_description: formData.hand_description.trim(),
          hand_rank: Number(formData.hand_rank) || 8,
          table_number: formData.table_number ? parseInt(formData.table_number, 10) : null,
          prize_amount: canSetPrize && Number.isFinite(parsedPrize) ? parsedPrize : null,
          auto_verify: canAutoVerify ? Boolean(formData.auto_verify) : false,
          photo_data_url: formData.photo_data_url.trim() || undefined,
        }),
      });
      const json = await readJson(res);
      if (!res.ok) {
        const msg = extractError(json, `Request Failed (${res.status})`);
        setErrorText(msg);
        onError?.(msg);
        return;
      }
      const created = json?.high_hand || apiData(json).high_hand;
      if (created) {
        onSubmit?.(created);
        onClose();
        setFormData({
          player_name: '',
          member_id: null,
          player_id: null,
          selected_seat_number: null,
          selected_excluded: false,
          selected_unlinked: false,
          hand_description: '',
          hand_rank: 8,
          table_number: '',
          prize_amount: canSetPrize ? '500' : '',
          auto_verify: canAutoVerify,
          photo_data_url: '',
        });
      } else {
        const msg = extractError(json, 'Failed To Record High Hand');
        setErrorText(msg);
        onError?.(msg);
      }
    } catch (error) {
      const msg = error?.message || 'Network Error';
      setErrorText(msg);
      onError?.(msg);
    } finally {
      setSubmitting(false);
    }
  }

  if (!isOpen) return null;

  return (
    <SatinDialog
      id="promo-record-high-hand"
      open={isOpen}
      onDismiss={submitting ? undefined : onClose}
      labelledBy="record-high-hand-modal-title"
      sheetClassName="w-full max-w-lg max-h-[90vh] flex flex-col"
    >
      <div className="flex items-center justify-between p-4 border-b border-[#445E77]">
        <h3 id="record-high-hand-modal-title" className="text-lg font-semibold text-white">
          Record High Hand
        </h3>
        <SatinButton
          variant="ghost"
          size="sm"
          onClick={onClose}
          disabled={submitting}
          aria-label="Close Modal"
          className="min-w-[44px] min-h-[44px] flex items-center justify-center"
        >
          <X className="w-5 h-5" aria-hidden="true" />
        </SatinButton>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {errorText && (
          <div role="alert" className="p-3 rounded-lg bg-[#EF4444]/15 border border-[#EF4444]/40 text-sm text-[#EF4444] font-medium">
            {errorText}
          </div>
        )}

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-medium text-white mb-2">Table Number</label>
            <input
              type="text"
              value={formData.table_number}
              onChange={(e) => setFormData((prev) => ({
                ...prev,
                table_number: e.target.value,
                ...(prev.selected_seat_number !== null
                  ? { player_name: '', member_id: null, player_id: null }
                  : {}),
                selected_seat_number: null,
                selected_excluded: false,
                selected_unlinked: false,
              }))}
              placeholder="E.g., 5"
              className="cmd-input w-full min-h-[44px]"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-white mb-2">Prize Amount</label>
            <div className="relative">
              <DollarSign className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-[#BDD0E2]" aria-hidden="true" />
              <input
                type="number"
                disabled={!canSetPrize || submitting}
                title={canSetPrize ? undefined : reasonFor('highhand.prize')}
                value={canSetPrize ? formData.prize_amount : ''}
                placeholder={canSetPrize ? '500' : 'Floor Sets Prize'}
                onChange={(e) => setFormData((prev) => ({ ...prev, prize_amount: e.target.value }))}
                className="cmd-input w-full min-h-[44px] pl-10 disabled:opacity-50"
              />
            </div>
          </div>
        </div>

        <SeatedPlayersPicker
          venueId={venueId}
          tableNumber={formData.table_number}
          selectedSeatNumber={formData.selected_seat_number}
          onSelectPlayer={handleSelectSeatedPlayer}
          disabled={submitting}
        />

        <div>
          <label className="block text-sm font-medium text-white mb-2">Player Name</label>
          <input
            type="text"
            value={formData.player_name}
            onChange={(e) => setFormData((prev) => ({
              ...prev,
              player_name: e.target.value,
              member_id: null,
              player_id: null,
              selected_seat_number: null,
              selected_excluded: false,
              selected_unlinked: false,
            }))}
            placeholder="E.g., John Smith"
            className="cmd-input w-full min-h-[44px]"
          />
          {formData.selected_excluded && (
            <div
              role="alert"
              data-testid="seated-player-excluded-badge"
              className="mt-2 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#EF4444]/15 border border-[#EF4444]/45 text-xs font-bold text-[#FCA5A5]"
            >
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              Self-Excluded - Ineligible
            </div>
          )}
          {!formData.selected_excluded && formData.selected_unlinked && (
            <div
              data-testid="seated-player-unlinked-badge"
              className="mt-2 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#132A42] border border-[#445E77] text-xs font-semibold text-[#BDD0E2]"
            >
              <Info className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              Unlinked Member
            </div>
          )}
        </div>

        <div>
          <label className="block text-sm font-medium text-white mb-2">Hand Type</label>
          <select
            value={formData.hand_rank}
            onChange={(e) => setFormData((prev) => ({ ...prev, hand_rank: parseInt(e.target.value, 10) }))}
            className="cmd-input w-full min-h-[44px]"
          >
            {HAND_RANKS.map((rank) => (
              <option key={rank.value} value={rank.value}>{rank.label}</option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-sm font-medium text-white mb-2">Hand Description</label>
          <input
            type="text"
            value={formData.hand_description}
            onChange={(e) => setFormData((prev) => ({ ...prev, hand_description: e.target.value }))}
            placeholder="E.g., Aces Full Of Kings, Quad Jacks"
            className="cmd-input w-full min-h-[44px]"
          />
        </div>

        <FeltPhotoPickerField
          value={formData.photo_data_url}
          onChange={(url) => setFormData((prev) => ({ ...prev, photo_data_url: url }))}
          disabled={submitting}
        />

        <label
          title={canAutoVerify ? undefined : reasonFor('highhand.auto_verify')}
          className={`flex items-center gap-3 p-3 bg-[#132A42] rounded-lg ${canAutoVerify ? 'cursor-pointer' : 'opacity-60 cursor-not-allowed'}`}
        >
          <input
            type="checkbox"
            disabled={!canAutoVerify || submitting}
            checked={canAutoVerify && formData.auto_verify}
            onChange={(e) => setFormData((prev) => ({ ...prev, auto_verify: e.target.checked }))}
            className="w-5 h-5 text-[#F2F7FF] border-[#445E77] rounded focus:ring-[#1054AE]"
          />
          <div>
            <p className="font-medium text-white">Auto-Verify This Hand</p>
            <p className="text-sm text-[#BDD0E2]">
              {canAutoVerify
                ? `Mark As Verified By ${staff?.display_name || 'You'}`
                : reasonFor('highhand.auto_verify')}
            </p>
          </div>
        </label>
      </div>

      <div className="p-4 border-t border-[#445E77]">
        <SatinButton
          variant="primary"
          onClick={handleSubmit}
          disabled={!formData.player_name.trim() || !formData.hand_description.trim() || formData.selected_excluded || submitting}
          className="w-full min-h-[48px] font-bold flex items-center justify-center gap-2"
        >
          {submitting ? <Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" /> : <Trophy className="w-5 h-5" aria-hidden="true" />}
          Record High Hand
        </SatinButton>
      </div>
    </SatinDialog>
  );
}
