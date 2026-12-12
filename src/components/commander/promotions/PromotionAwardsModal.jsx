/**
 * Interactive Promotion Awards Modal (extracted from pages/commander/promotions.js).
 * Create, approve, pay (with dual-custody PIN support), void, preview felt photo
 * proof, and print thermal payout slips.
 */
import {
  AlertTriangle, Award, Ban, Camera, DollarSign, Loader2, Plus, Printer, ShieldCheck, User, X,
} from 'lucide-react';
import LoadError from '../shared/LoadError';
import { SatinButton, SatinDialog, SatinPanel } from '../shared/Satin';
import { minimumReportingAmount } from '../../../lib/commander/w2gRules';
import { printPromoPayoutSlip } from '../../../lib/commander/promoPayoutSlip';
import FeltPhotoPickerField from './FeltPhotoPickerField';
import { PAYOUT_ROLE_REASON } from './tabs/promotionsShared';

export default function PromotionAwardsModal({
  open,
  selectedPromoForAwards,
  promoAwards,
  awardsLoading,
  awardsError,
  showNewAwardForm,
  setShowNewAwardForm,
  newAwardForm,
  setNewAwardForm,
  awardBusyId,
  canPayPromotions,
  venueName,
  onClose,
  onRetry,
  onCreateAward,
  onAwardAction,
  onPreviewPhoto,
}) {
  if (!open || !selectedPromoForAwards) return null;

  return (
    <SatinDialog
      id="promo-awards-modal"
      open={open}
      onDismiss={onClose}
      labelledBy="promo-awards-modal-title"
      sheetClassName="w-full max-w-xl max-h-[90vh] flex flex-col"
    >
      <div className="flex items-center justify-between p-4 border-b border-[#445E77]">
        <div>
          <h3 id="promo-awards-modal-title" className="text-lg font-semibold text-white">
            Promotion Awards
          </h3>
          <p className="text-sm text-[#BDD0E2]">{selectedPromoForAwards.name}</p>
        </div>
        <div className="flex items-center gap-2">
          <SatinButton
            variant="primary"
            size="sm"
            onClick={() => setShowNewAwardForm((v) => !v)}
            disabled={!canPayPromotions}
            title={canPayPromotions ? undefined : PAYOUT_ROLE_REASON}
            className="min-h-[44px] px-3 text-xs font-bold flex items-center gap-1"
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            Record Award
          </SatinButton>
          <SatinButton
            variant="ghost"
            size="sm"
            onClick={onClose}
            aria-label="Close Promotion Awards Modal"
            className="min-w-[44px] min-h-[44px] flex items-center justify-center"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </SatinButton>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {!canPayPromotions && (
          <p role="note" className="text-xs text-[#BDD0E2] mb-3">
            {PAYOUT_ROLE_REASON}. You Can Review Awards Here.
          </p>
        )}
        {showNewAwardForm && canPayPromotions && (
          <SatinPanel depth="inset" className="p-4 space-y-3">
            <h4 className="text-sm font-bold text-white">New Award Entry</h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-[#BDD0E2] mb-1">Player Name *</label>
                <input
                  type="text"
                  value={newAwardForm.player_name}
                  onChange={(e) => setNewAwardForm((f) => ({ ...f, player_name: e.target.value }))}
                  placeholder="Player Name"
                  className="cmd-input w-full text-sm min-h-[44px]"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#BDD0E2] mb-1">Prize Value ($) *</label>
                <input
                  type="number"
                  value={newAwardForm.prize_value}
                  onChange={(e) => setNewAwardForm((f) => ({ ...f, prize_value: e.target.value }))}
                  placeholder="500"
                  className="cmd-input w-full text-sm min-h-[44px]"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#BDD0E2] mb-1">Description / Table</label>
              <input
                type="text"
                value={newAwardForm.prize_description}
                onChange={(e) => setNewAwardForm((f) => ({ ...f, prize_description: e.target.value }))}
                placeholder="E.g., Table 3 Winner"
                className="cmd-input w-full text-sm min-h-[44px]"
              />
            </div>
            <FeltPhotoPickerField
              value={newAwardForm.photo_data_url || ''}
              onChange={(url) => setNewAwardForm((f) => ({ ...f, photo_data_url: url }))}
              disabled={awardBusyId === 'new'}
            />
            <label className="flex items-center gap-2 text-xs text-[#BDD0E2] cursor-pointer min-h-[44px]">
              <input
                type="checkbox"
                checked={newAwardForm.auto_approve}
                onChange={(e) => setNewAwardForm((f) => ({ ...f, auto_approve: e.target.checked }))}
                className="w-4 h-4 rounded"
              />
              Auto-Approve Immediately
            </label>
            <div className="flex justify-end gap-2">
              <SatinButton
                variant="secondary"
                size="sm"
                onClick={() => setShowNewAwardForm(false)}
                className="min-h-[44px] px-4 text-xs font-semibold"
              >
                Cancel
              </SatinButton>
              <SatinButton
                variant="primary"
                size="sm"
                disabled={awardBusyId === 'new' || !newAwardForm.player_name.trim() || !newAwardForm.prize_value}
                onClick={onCreateAward}
                className="min-h-[44px] px-4 text-xs font-bold"
              >
                Save Award
              </SatinButton>
            </div>
          </SatinPanel>
        )}

        {awardsLoading ? (
          <div className="flex justify-center py-8">
            <Loader2 className="w-6 h-6 animate-spin text-[#86DAFF]" />
          </div>
        ) : awardsError ? (
          <LoadError message={`Awards Did Not Load: ${awardsError}`} onRetry={onRetry} />
        ) : promoAwards.length === 0 ? (
          <div className="text-center py-8">
            <Award className="w-12 h-12 text-[#7F97B0] mx-auto mb-3" aria-hidden="true" />
            <p className="text-[#BDD0E2]">No Awards Recorded Yet</p>
          </div>
        ) : (
          <div className="space-y-3">
            {promoAwards.map((award) => {
              const isBusy = awardBusyId === award.id;
              const w2gThreshold = minimumReportingAmount(award.paid_at || award.created_at || new Date()).amount;
              const needsW2G = Number(award.prize_value || 0) >= w2gThreshold;
              const statusLabel = award.status
                ? award.status.charAt(0).toUpperCase() + award.status.slice(1)
                : 'Pending';
              const proofPhoto = award.metadata?.proof_photo_url || award.game_details?.proof_photo_url || '';
              const approverName = award.metadata?.dual_custody?.display_name || award.metadata?.dual_custody?.approver_name || '';
              const playerLabel = award.profiles?.display_name || award.player_name || 'Unknown';
              return (
                <SatinPanel key={award.id} depth="row" className="p-3.5 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <div className="w-8 h-8 rounded-full bg-[#0C55C0]/20 flex items-center justify-center shrink-0">
                        {award.profiles?.avatar_url ? (
                          <img src={award.profiles.avatar_url} alt="" className="w-8 h-8 rounded-full object-cover" />
                        ) : (
                          <User className="w-4 h-4 text-[#86DAFF]" aria-hidden="true" />
                        )}
                      </div>
                      <span className="font-semibold text-white text-sm truncate">
                        {playerLabel}
                      </span>
                      {needsW2G && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#EF4444]/15 text-[#EF4444] text-xs font-bold">
                          <AlertTriangle className="w-3 h-3" aria-hidden="true" />
                          W-2G
                        </span>
                      )}
                    </div>
                    <span className={`text-xs px-2.5 py-0.5 rounded-full font-semibold ${
                      award.status === 'paid'
                        ? 'bg-[#5AA9FF]/15 text-[#5AA9FF]'
                        : award.status === 'approved'
                          ? 'bg-[#38BDF8]/15 text-[#38BDF8]'
                          : award.status === 'void'
                            ? 'bg-[#EF4444]/15 text-[#EF4444]'
                            : 'bg-[#22D3EE]/15 text-[#22D3EE]'
                    }`}>
                      {statusLabel}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-3 text-xs text-[#BDD0E2]">
                    <span className="flex items-center gap-1 font-bold text-white">
                      <DollarSign className="w-3.5 h-3.5 text-[#5AA9FF]" aria-hidden="true" />
                      ${Number(award.prize_value || 0).toLocaleString()}
                    </span>
                    {award.prize_description && <span>{award.prize_description}</span>}
                    {approverName && (
                      <span className="text-[#86DAFF]">
                        {`Dual-Custody: ${approverName}`}
                      </span>
                    )}
                    {proofPhoto && (
                      <SatinButton
                        variant="ghost"
                        size="sm"
                        onClick={() => onPreviewPhoto?.({
                          url: proofPhoto,
                          title: `Felt Proof - ${playerLabel}`,
                          subtitle: award.prize_description || selectedPromoForAwards.name,
                        })}
                        className="min-h-[36px] px-2 text-xs flex items-center gap-1"
                      >
                        <Camera className="w-3.5 h-3.5 text-[#22D3EE]" aria-hidden="true" />
                        View Photo
                      </SatinButton>
                    )}
                    <span className="ml-auto text-[#9FB3C8]">
                      {award.created_at ? new Date(award.created_at).toLocaleDateString() : ''}
                    </span>
                  </div>

                  {award.status === 'paid' && (
                    <div className="flex items-center justify-between gap-2 pt-2 border-t border-[#2A4560] flex-wrap">
                      <SatinButton
                        variant="secondary"
                        size="sm"
                        onClick={() => printPromoPayoutSlip({
                          title: 'Promotion Payout Slip',
                          playerName: playerLabel,
                          amount: award.prize_value,
                          prizeDescription: award.prize_description || selectedPromoForAwards.name,
                          approverName,
                          venueName,
                        })}
                        className="min-h-[44px] px-3 text-xs font-semibold flex items-center gap-1.5"
                      >
                        <Printer className="w-3.5 h-3.5" aria-hidden="true" />
                        Print Slip
                      </SatinButton>
                      <SatinButton
                        variant="danger"
                        size="sm"
                        disabled={isBusy || !canPayPromotions}
                        title={canPayPromotions ? undefined : PAYOUT_ROLE_REASON}
                        onClick={() => onAwardAction(award, 'void')}
                        className="min-h-[44px] px-3 text-xs font-bold flex items-center gap-1"
                      >
                        <Ban className="w-3.5 h-3.5" aria-hidden="true" />
                        Void Paid Award
                      </SatinButton>
                    </div>
                  )}

                  {award.status !== 'void' && award.status !== 'paid' && (
                    <div className="flex items-center gap-2 pt-2 border-t border-[#2A4560] flex-wrap">
                      {award.status === 'pending' && (
                        <SatinButton
                          variant="secondary"
                          size="sm"
                          disabled={isBusy || !canPayPromotions}
                          title={canPayPromotions ? undefined : PAYOUT_ROLE_REASON}
                          onClick={() => onAwardAction(award, 'approve')}
                          className="min-h-[44px] px-3 text-xs font-bold flex items-center gap-1"
                        >
                          <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
                          Approve
                        </SatinButton>
                      )}
                      <SatinButton
                        variant="primary"
                        size="sm"
                        disabled={isBusy || !canPayPromotions}
                        title={canPayPromotions ? undefined : PAYOUT_ROLE_REASON}
                        onClick={() => onAwardAction(award, 'pay')}
                        data-testid={`pay-award-btn-${award.id}`}
                        className="min-h-[44px] px-3 text-xs font-bold flex items-center gap-1"
                      >
                        <DollarSign className="w-3.5 h-3.5" aria-hidden="true" />
                        Mark Paid
                      </SatinButton>
                      <SatinButton
                        variant="danger"
                        size="sm"
                        disabled={isBusy || !canPayPromotions}
                        title={canPayPromotions ? undefined : PAYOUT_ROLE_REASON}
                        onClick={() => onAwardAction(award, 'void')}
                        className="min-h-[44px] px-3 text-xs font-bold flex items-center gap-1 ml-auto"
                      >
                        <Ban className="w-3.5 h-3.5" aria-hidden="true" />
                        Void
                      </SatinButton>
                    </div>
                  )}
                </SatinPanel>
              );
            })}
          </div>
        )}
      </div>
    </SatinDialog>
  );
}
