/**
 * Record High Hand Modal (extracted from pages/commander/promotions.js).
 * Supports felt photo proof upload/URL and request-level idempotency.
 */
import { useState } from 'react';
import { DollarSign, Loader2, Trophy, X } from 'lucide-react';
import { commanderFetch } from '../../../lib/commander/commanderFetch';
import { apiData, readJson } from '../../../lib/commander/apiShape';
import { makeIdempotencyKey } from '../../../lib/commander/promoPayoutSlip';
import { SatinButton, SatinDialog } from '../shared/Satin';
import FeltPhotoPickerField from './FeltPhotoPickerField';
import { HAND_RANKS, extractError } from './tabs/promotionsShared';

export default function RecordHighHandModal({ isOpen, onClose, onSubmit, onError, venueId, staff }) {
  const [formData, setFormData] = useState({
    player_name: '',
    hand_description: '',
    hand_rank: 8,
    table_number: '',
    prize_amount: 500,
    auto_verify: true,
    photo_data_url: '',
  });
  const [submitting, setSubmitting] = useState(false);
  const [errorText, setErrorText] = useState('');

  async function handleSubmit() {
    if (!formData.player_name.trim() || !formData.hand_description.trim()) return;
    setSubmitting(true);
    setErrorText('');
    try {
      const res = await commanderFetch('/api/commander/high-hands', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': makeIdempotencyKey(),
        },
        body: JSON.stringify({
          venue_id: venueId,
          player_name: formData.player_name.trim(),
          hand_description: formData.hand_description.trim(),
          hand_rank: Number(formData.hand_rank) || 8,
          table_number: formData.table_number ? parseInt(formData.table_number, 10) : null,
          prize_amount: Number(formData.prize_amount) || 0,
          auto_verify: Boolean(formData.auto_verify),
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
          hand_description: '',
          hand_rank: 8,
          table_number: '',
          prize_amount: 500,
          auto_verify: true,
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

        <div>
          <label className="block text-sm font-medium text-white mb-2">Player Name</label>
          <input
            type="text"
            value={formData.player_name}
            onChange={(e) => setFormData((prev) => ({ ...prev, player_name: e.target.value }))}
            placeholder="E.g., John Smith"
            className="cmd-input w-full min-h-[44px]"
          />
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

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-medium text-white mb-2">Table Number</label>
            <input
              type="text"
              value={formData.table_number}
              onChange={(e) => setFormData((prev) => ({ ...prev, table_number: e.target.value }))}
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
                value={formData.prize_amount}
                onChange={(e) => setFormData((prev) => ({ ...prev, prize_amount: parseInt(e.target.value, 10) || 0 }))}
                className="cmd-input w-full min-h-[44px] pl-10"
              />
            </div>
          </div>
        </div>

        <FeltPhotoPickerField
          value={formData.photo_data_url}
          onChange={(url) => setFormData((prev) => ({ ...prev, photo_data_url: url }))}
          disabled={submitting}
        />

        <label className="flex items-center gap-3 p-3 bg-[#132A42] rounded-lg cursor-pointer">
          <input
            type="checkbox"
            checked={formData.auto_verify}
            onChange={(e) => setFormData((prev) => ({ ...prev, auto_verify: e.target.checked }))}
            className="w-5 h-5 text-[#F2F7FF] border-[#445E77] rounded focus:ring-[#1054AE]"
          />
          <div>
            <p className="font-medium text-white">Auto-Verify This Hand</p>
            <p className="text-sm text-[#BDD0E2]">Mark As Verified By {staff?.display_name || 'You'}</p>
          </div>
        </label>
      </div>

      <div className="p-4 border-t border-[#445E77]">
        <SatinButton
          variant="primary"
          onClick={handleSubmit}
          disabled={!formData.player_name.trim() || !formData.hand_description.trim() || submitting}
          className="w-full min-h-[48px] font-bold flex items-center justify-center gap-2"
        >
          {submitting ? <Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" /> : <Trophy className="w-5 h-5" aria-hidden="true" />}
          Record High Hand
        </SatinButton>
      </div>
    </SatinDialog>
  );
}
